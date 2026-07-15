/**
 * Taxonomy clustering agent — Section 3.4
 *
 * Runs periodically to process candidate new themes extracted by the LLM.
 * 1. Collects all extractions where is_canonical = 0 (candidate themes).
 * 2. Groups them by theme name.
 * 3. Filters out themes with fewer than MIN_MENTIONS.
 * 4. Embeds the remaining candidate themes and existing canonical themes.
 * 5. Clusters them using cosine similarity.
 * 6. Merges near-duplicates into existing canonical themes, or proposes
 *    new canonical themes (creating a new taxonomy version).
 *
 * Usage: pnpm --filter @cvia/pipeline run cluster-taxonomy
 */

import { GoogleGenAI } from "@google/genai";
import * as dotenv from "dotenv";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { getDb, closeDb } from "../db/connection.js";
import { initializeSchema } from "../db/schema.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, "..", "..", "..", ".env") });

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const MIN_MENTIONS = 3; // Minimum occurrences for a candidate theme to be considered
const SIMILARITY_THRESHOLD = 0.85; // Cosine similarity threshold for merging

const genai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

/**
 * Compute cosine similarity between two vectors.
 */
function cosineSimilarity(vecA: number[], vecB: number[]): number {
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dotProduct += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Get embeddings for a list of texts using Gemini embedding model.
 */
async function getEmbeddings(texts: string[]): Promise<number[][]> {
  const embeddings: number[][] = [];
  for (const text of texts) {
    const response = await genai.models.embedContent({
      model: "text-embedding-004",
      contents: text,
    });
    embeddings.push(response.embeddings?.[0]?.values || []);
  }
  return embeddings;
}

export async function clusterTaxonomy(): Promise<void> {
  console.log("╔════════════════════════════════════════════════════════════╗");
  console.log("║  Taxonomy Clustering Agent — Section 3.4                 ║");
  console.log("╚════════════════════════════════════════════════════════════╝");
  console.log();

  if (!GEMINI_API_KEY || GEMINI_API_KEY === "your-gemini-api-key-here") {
    console.error("❌ GEMINI_API_KEY not set. Cannot compute embeddings.");
    process.exit(1);
  }

  initializeSchema();
  const db = getDb();

  // 1. Get canonical themes
  const canonicalRows = db
    .prepare("SELECT category, theme FROM taxonomy WHERE is_active = 1")
    .all() as { category: string; theme: string }[];
  
  const canonicalThemes = canonicalRows.map((r) => r.theme);
  
  if (canonicalThemes.length === 0) {
    console.error("❌ No canonical themes found. Did you run the seed script?");
    closeDb();
    process.exit(1);
  }

  // 2. Get candidate themes with enough mentions
  const candidateRows = db
    .prepare(`
      SELECT e.theme, r.product_category as category, COUNT(*) as count
      FROM extractions e
      JOIN reviews r ON e.review_id = r.review_id
      WHERE e.is_canonical = 0
      GROUP BY r.product_category, e.theme
      HAVING count >= ?
    `)
    .all(MIN_MENTIONS) as { theme: string; category: string; count: number }[];

  console.log(`🔍 Found ${candidateRows.length} candidate themes with >= ${MIN_MENTIONS} mentions.`);

  if (candidateRows.length === 0) {
    console.log("✅ No new themes to cluster.");
    closeDb();
    return;
  }

  // 3. Embed canonical themes
  console.log(`\n🧠 Embedding ${canonicalThemes.length} canonical themes...`);
  const canonicalEmbeddings = await getEmbeddings(canonicalThemes);

  // 4. Process candidates
  let mergedCount = 0;
  let promotedCount = 0;

  db.transaction(() => {
    for (const candidate of candidateRows) {
      console.log(`\n🔹 Candidate: "${candidate.theme}" (${candidate.count} mentions)`);
    }
  })(); // Empty transaction just to keep logic clear, will wrap actual DB ops later

  // Getting embeddings for candidates
  console.log(`🧠 Embedding ${candidateRows.length} candidate themes...`);
  const candidateEmbeddings = await getEmbeddings(candidateRows.map(r => r.theme));

  // 5. Cluster and merge/promote
  const promoteStmt = db.prepare(`
    INSERT INTO taxonomy (category, theme, description, version, is_active)
    SELECT @category, @theme, @description, MAX(version) + 1, 1
    FROM taxonomy WHERE category = @category
  `);

  const updateExtractionStmt = db.prepare(`
    UPDATE extractions SET theme = @canonical_theme, is_canonical = 1
    WHERE theme = @candidate_theme AND is_canonical = 0
  `);

  const runUpdates = db.transaction(() => {
    for (let i = 0; i < candidateRows.length; i++) {
      const candidate = candidateRows[i];
      const candEmb = candidateEmbeddings[i];
      
      let bestMatchIdx = -1;
      let highestSim = -1;

      for (let j = 0; j < canonicalThemes.length; j++) {
        const sim = cosineSimilarity(candEmb, canonicalEmbeddings[j]);
        if (sim > highestSim) {
          highestSim = sim;
          bestMatchIdx = j;
        }
      }

      if (highestSim >= SIMILARITY_THRESHOLD) {
        // Merge into existing canonical theme
        const matchedTheme = canonicalThemes[bestMatchIdx];
        console.log(`   🔗 Merging into "${matchedTheme}" (similarity: ${highestSim.toFixed(2)})`);
        
        updateExtractionStmt.run({
          canonical_theme: matchedTheme,
          candidate_theme: candidate.theme
        });
        mergedCount++;
      } else {
        // Promote to new canonical theme
        console.log(`   🌟 Promoting to NEW canonical theme (highest similarity: ${highestSim.toFixed(2)})`);
        
        promoteStmt.run({
          category: candidate.category,
          theme: candidate.theme,
          description: `Auto-promoted theme from user reviews (was ${candidate.theme})`
        });

        updateExtractionStmt.run({
          canonical_theme: candidate.theme,
          candidate_theme: candidate.theme
        });
        
        // Add to our canonical list for the rest of the loop
        canonicalThemes.push(candidate.theme);
        canonicalEmbeddings.push(candEmb);
        promotedCount++;
      }
    }
  });

  runUpdates();

  console.log("\n" + "═".repeat(60));
  console.log("📊 Clustering Results:");
  console.log("═".repeat(60));
  console.log(`  🔗 Merged into existing: ${mergedCount}`);
  console.log(`  🌟 Promoted to new:      ${promotedCount}`);

  closeDb();
  console.log("\n✅ Taxonomy clustering complete!");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  clusterTaxonomy().catch(console.error);
}
