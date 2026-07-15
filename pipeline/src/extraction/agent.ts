/**
 * Extraction agent — Section 3.3
 *
 * For each review, calls Gemini with strict JSON schema to extract:
 * - themes (matching taxonomy or candidate_new_theme)
 * - aspect_sentiment (positive/negative/neutral/mixed)
 * - supporting_quote (verbatim substring — validated programmatically)
 * - confidence (0-1)
 *
 * Uses Gemini Flash for cost efficiency on high-volume extraction.
 * Batched with retry/backoff. All calls logged to llm_logs table.
 *
 * Usage: pnpm --filter @cvia/pipeline run extract
 */

import { GoogleGenAI } from "@google/genai";
import * as dotenv from "dotenv";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { getDb, closeDb } from "../db/connection.js";
import { initializeSchema } from "../db/schema.js";
import {
  ReviewExtractionSchema,
  GEMINI_EXTRACTION_SCHEMA,
} from "./schemas.js";
import { validateExtraction } from "./validator.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, "..", "..", "..", ".env") });

// ─── Config ───────────────────────────────────────────────────────────────
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const FLASH_MODEL = process.env.GEMINI_FLASH_MODEL || "gemini-2.5-flash";
const BATCH_SIZE = parseInt(process.env.EXTRACTION_BATCH_SIZE || "5", 10);
const MAX_RETRIES = 2;
const INITIAL_BACKOFF_MS = 1000;

if (!GEMINI_API_KEY || GEMINI_API_KEY === "your-gemini-api-key-here") {
  console.error("❌ GEMINI_API_KEY not set. Please set it in .env file.");
  process.exit(1);
}

const genai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

/**
 * Build the extraction prompt for a single review.
 */
function buildPrompt(
  reviewText: string,
  category: string,
  canonicalThemes: string[]
): string {
  return `You are analyzing a customer review for a product in the "${category}" category.

CANONICAL THEMES for this category:
${canonicalThemes.map((t) => `- ${t}`).join("\n")}

REVIEW TEXT:
"""
${reviewText}
"""

TASK: Extract all themes/aspects mentioned in this review. For each:
1. "theme": Use a canonical theme name from the list above if it matches. If the review discusses something NOT in the list, use a descriptive snake_case name and set is_canonical to false.
2. "is_canonical": true if the theme matches a canonical theme above, false if it's a new candidate.
3. "aspect_sentiment": The sentiment toward this specific theme (positive, negative, neutral, or mixed).
4. "supporting_quote": Copy-paste an EXACT verbatim substring from the review text that supports this extraction. It must be found exactly in the original text.
5. "confidence": Your confidence in this extraction (0.0 to 1.0).

CRITICAL RULES:
- The supporting_quote MUST be an exact substring copied from the review text. Do NOT paraphrase or summarize.
- If a review mentions multiple themes, extract all of them.
- If a review is too vague to extract any theme, return an empty themes array.
- Use snake_case for all theme names.`;
}

/**
 * Extract themes from a single review with retry logic.
 */
async function extractReview(
  reviewId: string,
  reviewText: string,
  category: string,
  canonicalThemes: string[],
  db: ReturnType<typeof getDb>
): Promise<{ success: boolean; themesExtracted: number }> {
  const prompt = buildPrompt(reviewText, category, canonicalThemes);

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const startTime = Date.now();
    let rawOutput = "";
    let parsedOutput: any = null;
    let validationOk = false;
    let validationError = "";

    try {
      const response = await genai.models.generateContent({
        model: FLASH_MODEL,
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: GEMINI_EXTRACTION_SCHEMA as any,
          temperature: 0.1, // Low temperature for deterministic extraction
        },
      });

      rawOutput = response.text || "";
      const duration = Date.now() - startTime;

      // Parse JSON
      let parsed: any;
      try {
        parsed = JSON.parse(rawOutput);
      } catch {
        validationError = "Failed to parse JSON from LLM output";
        logLlmCall(db, {
          agent: "extraction",
          model: FLASH_MODEL,
          input: prompt,
          output: rawOutput,
          parsedOutput: null,
          validationOk: false,
          validationError,
          retryCount: attempt,
          durationMs: duration,
        });
        continue; // Retry
      }

      // Validate against Zod schema
      const zodResult = ReviewExtractionSchema.safeParse(parsed);
      if (!zodResult.success) {
        validationError = `Zod validation: ${zodResult.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
        logLlmCall(db, {
          agent: "extraction",
          model: FLASH_MODEL,
          input: prompt,
          output: rawOutput,
          parsedOutput: JSON.stringify(parsed),
          validationOk: false,
          validationError,
          retryCount: attempt,
          durationMs: duration,
        });
        continue; // Retry
      }

      // Validate supporting quotes against review text
      const validation = validateExtraction(zodResult.data, reviewText, canonicalThemes);

      if (validation.invalidThemes.length > 0) {
        const invalidReasons = validation.invalidThemes
          .map((t) => `${t.theme.theme}: ${t.reason}`)
          .join("; ");
        validationError = `Quote validation: ${invalidReasons}`;
      }

      // Log the LLM call
      parsedOutput = zodResult.data;
      validationOk = validation.validThemes.length > 0;

      logLlmCall(db, {
        agent: "extraction",
        model: FLASH_MODEL,
        input: prompt,
        output: rawOutput,
        parsedOutput: JSON.stringify(parsedOutput),
        validationOk,
        validationError: validationError || null,
        retryCount: attempt,
        durationMs: duration,
      });

      // Store valid extractions
      if (validation.validThemes.length > 0) {
        const insertExtraction = db.prepare(`
          INSERT INTO extractions (review_id, theme, is_canonical, aspect_sentiment, supporting_quote, confidence)
          VALUES (@review_id, @theme, @is_canonical, @aspect_sentiment, @supporting_quote, @confidence)
        `);

        const insertMany = db.transaction(() => {
          for (const theme of validation.validThemes) {
            insertExtraction.run({
              review_id: reviewId,
              theme: theme.theme,
              is_canonical: theme.is_canonical ? 1 : 0,
              aspect_sentiment: theme.aspect_sentiment,
              supporting_quote: theme.supporting_quote,
              confidence: theme.confidence,
            });
          }
        });

        insertMany();

        if (validation.invalidThemes.length > 0) {
          console.warn(
            `  ⚠  ${reviewId}: ${validation.validThemes.length} valid, ${validation.invalidThemes.length} rejected themes`
          );
        }

        return { success: true, themesExtracted: validation.validThemes.length };
      }

      // All themes invalid — retry
      if (attempt < MAX_RETRIES) {
        console.warn(
          `  🔄 ${reviewId}: All themes invalid, retrying (${attempt + 1}/${MAX_RETRIES})...`
        );
        await sleep(INITIAL_BACKOFF_MS * Math.pow(2, attempt));
      }
    } catch (error: any) {
      const duration = Date.now() - startTime;
      validationError = `API error: ${error.message || error}`;

      logLlmCall(db, {
        agent: "extraction",
        model: FLASH_MODEL,
        input: prompt,
        output: rawOutput,
        parsedOutput: null,
        validationOk: false,
        validationError,
        retryCount: attempt,
        durationMs: duration,
      });

      if (attempt < MAX_RETRIES) {
        console.warn(
          `  🔄 ${reviewId}: API error, retrying (${attempt + 1}/${MAX_RETRIES})...`
        );
        await sleep(INITIAL_BACKOFF_MS * Math.pow(2, attempt));
      }
    }
  }

  console.error(`  ❌ ${reviewId}: Failed after ${MAX_RETRIES + 1} attempts`);
  return { success: false, themesExtracted: 0 };
}

/**
 * Log an LLM call to the llm_logs table (Section 0.4).
 */
function logLlmCall(
  db: ReturnType<typeof getDb>,
  log: {
    agent: string;
    model: string;
    input: string;
    output: string;
    parsedOutput: string | null;
    validationOk: boolean;
    validationError: string | null;
    retryCount: number;
    durationMs: number;
  }
): void {
  db.prepare(`
    INSERT INTO llm_logs (agent, model, input_prompt, output_raw, output_parsed, validation_ok, validation_error, retry_count, duration_ms)
    VALUES (@agent, @model, @input, @output, @parsedOutput, @validationOk, @validationError, @retryCount, @durationMs)
  `).run({
    agent: log.agent,
    model: log.model,
    input: log.input,
    output: log.output,
    parsedOutput: log.parsedOutput,
    validationOk: log.validationOk ? 1 : 0,
    validationError: log.validationError,
    retryCount: log.retryCount,
    durationMs: log.durationMs,
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run extraction on all unprocessed reviews.
 */
async function runExtraction(): Promise<void> {
  console.log("╔════════════════════════════════════════════════════════════╗");
  console.log("║  Extraction Agent — Section 3.3                          ║");
  console.log("║  Model: Gemini Flash (structured output)                 ║");
  console.log("╚════════════════════════════════════════════════════════════╝");
  console.log();

  initializeSchema();
  const db = getDb();

  // Get canonical themes from taxonomy
  const taxonomyRows = db
    .prepare("SELECT DISTINCT theme FROM taxonomy WHERE is_active = 1")
    .all() as { theme: string }[];
  const canonicalThemes = taxonomyRows.map((r) => r.theme);
  console.log(`📋 Canonical themes: ${canonicalThemes.join(", ")}`);

  // Get all reviews that haven't been extracted yet
  const reviews = db
    .prepare(`
      SELECT r.review_id, r.review_text, r.product_category
      FROM reviews r
      WHERE r.review_id NOT IN (SELECT DISTINCT review_id FROM extractions)
      ORDER BY r.review_date ASC
    `)
    .all() as { review_id: string; review_text: string; product_category: string }[];

  console.log(`\n📝 ${reviews.length} reviews to extract\n`);

  if (reviews.length === 0) {
    console.log("✅ All reviews already extracted!");
    closeDb();
    return;
  }

  let successCount = 0;
  let failCount = 0;
  let totalThemes = 0;

  // Process in batches with concurrency limit
  for (let i = 0; i < reviews.length; i += BATCH_SIZE) {
    const batch = reviews.slice(i, i + BATCH_SIZE);
    const batchNum = Math.floor(i / BATCH_SIZE) + 1;
    const totalBatches = Math.ceil(reviews.length / BATCH_SIZE);

    console.log(`\n── Batch ${batchNum}/${totalBatches} ──`);

    const results = await Promise.all(
      batch.map((review) =>
        extractReview(
          review.review_id,
          review.review_text,
          review.product_category,
          canonicalThemes,
          db
        )
      )
    );

    for (const result of results) {
      if (result.success) {
        successCount++;
        totalThemes += result.themesExtracted;
      } else {
        failCount++;
      }
    }

    console.log(
      `  📊 Progress: ${successCount + failCount}/${reviews.length} | ✅ ${successCount} | ❌ ${failCount} | 🏷 ${totalThemes} themes`
    );

    // Brief pause between batches to respect rate limits
    if (i + BATCH_SIZE < reviews.length) {
      await sleep(500);
    }
  }

  console.log("\n" + "═".repeat(60));
  console.log("📊 Extraction Results:");
  console.log("═".repeat(60));
  console.log(`  ✅ Successful: ${successCount}`);
  console.log(`  ❌ Failed:     ${failCount}`);
  console.log(`  🏷  Total themes extracted: ${totalThemes}`);
  console.log(`  📊 Avg themes/review: ${(totalThemes / Math.max(successCount, 1)).toFixed(1)}`);

  // Log summary stats
  const logStats = db
    .prepare(`
      SELECT
        COUNT(*) as total_calls,
        SUM(CASE WHEN validation_ok = 1 THEN 1 ELSE 0 END) as valid_calls,
        SUM(CASE WHEN validation_ok = 0 THEN 1 ELSE 0 END) as invalid_calls,
        AVG(duration_ms) as avg_duration
      FROM llm_logs
      WHERE agent = 'extraction'
    `)
    .get() as { total_calls: number; valid_calls: number; invalid_calls: number; avg_duration: number };

  console.log(`\n📋 LLM Call Stats:`);
  console.log(`  Total calls:   ${logStats.total_calls}`);
  console.log(`  Valid:          ${logStats.valid_calls}`);
  console.log(`  Invalid:        ${logStats.invalid_calls}`);
  console.log(`  Avg latency:    ${Math.round(logStats.avg_duration)}ms`);

  closeDb();
  console.log("\n✅ Extraction complete!");
}

export { runExtraction };
