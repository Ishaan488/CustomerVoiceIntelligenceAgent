/**
 * Q&A Agent — Section 3.6
 *
 * Given a PM's natural-language question:
 * 1. Routes the question to tool calls (query_aggregates, search_reviews)
 *    via Gemini function calling
 * 2. Executes the tool calls against the database
 * 3. Feeds results back to the LLM for answer generation
 * 4. Runs the post-generation verifier to check all claims
 * 5. If verification fails, regenerates with caveats
 *
 * CRITICAL: The LLM must NOT answer using its own knowledge of numbers.
 * Numbers come ONLY from the aggregates query tool results.
 */

import { GoogleGenAI, Type } from "@google/genai";
import Database from "better-sqlite3";
import * as dotenv from "dotenv";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  queryAggregates,
  searchReviews,
  TOOL_DECLARATIONS,
  type AggregateResult,
  type ReviewSearchResult,
} from "./tools.js";
import { verifyAnswer } from "./verifier.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, "..", "..", ".env") });

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const PRO_MODEL = process.env.GEMINI_PRO_MODEL || "gemini-2.5-pro";
const MIN_SAMPLE_SIZE = parseInt(process.env.MIN_SAMPLE_SIZE || "10", 10);

export interface QAResponse {
  answer: string;
  aggregateData: AggregateResult[];
  exampleReviews: ReviewSearchResult[];
  verification: {
    passed: boolean;
    summary: string;
    claims: { claim: string; verified: boolean; issue?: string }[];
  };
  toolCalls: { tool: string; params: any; resultCount: number }[];
}

/**
 * The Q&A agent class — stateless, takes a DB connection and answers questions.
 */
export class QAAgent {
  private genai: GoogleGenAI;
  private db: Database.Database;

  constructor(db: Database.Database) {
    if (!GEMINI_API_KEY || GEMINI_API_KEY === "your-gemini-api-key-here") {
      throw new Error("GEMINI_API_KEY not set. Please set it in .env file.");
    }
    this.genai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
    this.db = db;
  }

  /**
   * Answer a PM's question using tool calls and verified responses.
   */
  async answer(question: string): Promise<QAResponse> {
    const allAggregateResults: AggregateResult[] = [];
    const allSearchResults: ReviewSearchResult[] = [];
    const toolCallLog: { tool: string; params: any; resultCount: number }[] = [];

    // ─── Step 1: Initial call with function declarations ────────────

    const systemPrompt = `You are an AI analyst helping a Product Manager understand customer review data for appliances.

CRITICAL RULES:
1. You must ONLY use numbers and statistics from the query_aggregates tool. NEVER generate numbers from your own knowledge.
2. You must cite specific review_ids when quoting reviews, which come from the search_reviews tool.
3. If the data has fewer than ${MIN_SAMPLE_SIZE} mentions for a query, you MUST say "not enough data to assess this reliably" instead of reporting statistics.
4. Always check sample_size_ok field in aggregate results — if it's 0, state that the data is insufficient.
5. When discussing trends, reference the mom_delta (month-over-month) or wow_delta (week-over-week) values from aggregates.
6. Call query_aggregates for ANY statistical question. Call search_reviews to find example quotes.

Available themes: build_quality, performance, noise_level, ease_of_use, price_value, energy_efficiency, size_fit, installation, after_sales_service, packaging_delivery, safety, design_aesthetics, durability_longevity, cleaning_maintenance

The product category is "Appliances".`;

    const response = await this.genai.models.generateContent({
      model: PRO_MODEL,
      contents: question,
      config: {
        systemInstruction: systemPrompt,
        tools: [{ functionDeclarations: TOOL_DECLARATIONS as any }],
      },
    });

    // ─── Step 2: Process function calls ─────────────────────────────

    const parts = response.candidates?.[0]?.content?.parts || [];

    for (const part of parts) {
      if (part.functionCall) {
        const { name, args } = part.functionCall;

        if (name === "query_aggregates" && args) {
          const result = queryAggregates(this.db, args as any);
          allAggregateResults.push(...result.results);
          toolCallLog.push({
            tool: "query_aggregates",
            params: args,
            resultCount: result.results.length,
          });
        } else if (name === "search_reviews" && args) {
          const result = searchReviews(this.db, args as any);
          allSearchResults.push(...result.results);
          toolCallLog.push({
            tool: "search_reviews",
            params: args,
            resultCount: result.results.length,
          });
        }
      }
    }

    // ─── Step 3: Generate answer with tool results ──────────────────

    // Build tool results summary for the LLM
    const toolResultsSummary = this.formatToolResults(
      allAggregateResults,
      allSearchResults
    );

    const answerPrompt = `${systemPrompt}

The PM asked: "${question}"

Here are the results from your tool queries:

${toolResultsSummary}

Based ONLY on the data above, provide a clear, concise answer to the PM's question.
Include:
1. The key statistics with specific numbers from the aggregates
2. 2-3 example review quotes with their review_ids
3. Any relevant trend information (improving/worsening)
4. If sample_size_ok is 0 for any query, explicitly state that data is insufficient

Format your response with clear headings and bullet points.`;

    const answerResponse = await this.genai.models.generateContent({
      model: PRO_MODEL,
      contents: answerPrompt,
    });

    let answer = answerResponse.text || "I was unable to generate an answer.";

    // ─── Step 4: Verify the answer ──────────────────────────────────

    const verification = verifyAnswer(
      answer,
      allAggregateResults,
      allSearchResults,
      MIN_SAMPLE_SIZE
    );

    // If verification fails, regenerate with caveats
    if (!verification.passed && verification.unverifiedClaims.length > 0) {
      const caveats = verification.unverifiedClaims
        .map((c) => `- ${c.claim}: ${c.issue}`)
        .join("\n");

      const retryPrompt = `${answerPrompt}

IMPORTANT CORRECTION: Your previous answer contained unverified claims:
${caveats}

Please regenerate your answer, ensuring:
1. Only use numbers that appear in the tool results above
2. Add caveats for any claims you cannot verify from the data
3. If you're unsure about a number, say so explicitly`;

      const retryResponse = await this.genai.models.generateContent({
        model: PRO_MODEL,
        contents: retryPrompt,
      });

      answer = retryResponse.text || answer;

      // Re-verify
      const reVerification = verifyAnswer(
        answer,
        allAggregateResults,
        allSearchResults,
        MIN_SAMPLE_SIZE
      );

      return {
        answer,
        aggregateData: allAggregateResults,
        exampleReviews: allSearchResults,
        verification: {
          passed: reVerification.passed,
          summary: reVerification.summary,
          claims: reVerification.claims.map((c) => ({
            claim: c.claim,
            verified: c.verified,
            issue: c.issue,
          })),
        },
        toolCalls: toolCallLog,
      };
    }

    return {
      answer,
      aggregateData: allAggregateResults,
      exampleReviews: allSearchResults,
      verification: {
        passed: verification.passed,
        summary: verification.summary,
        claims: verification.claims.map((c) => ({
          claim: c.claim,
          verified: c.verified,
          issue: c.issue,
        })),
      },
      toolCalls: toolCallLog,
    };
  }

  /**
   * Format tool results into a readable summary for the LLM.
   */
  private formatToolResults(
    aggregates: AggregateResult[],
    reviews: ReviewSearchResult[]
  ): string {
    let output = "";

    if (aggregates.length > 0) {
      output += "=== AGGREGATE DATA ===\n";
      for (const agg of aggregates) {
        output += `\nTheme: ${agg.theme} | Window: ${agg.time_window} (${agg.window_type})`;
        if (agg.product_id) output += ` | Product: ${agg.product_id}`;
        output += `\n  Mentions: ${agg.mention_count}`;
        output += ` | Positive: ${agg.positive_count} (${agg.positive_pct !== null ? (agg.positive_pct * 100).toFixed(1) + "%" : "N/A"})`;
        output += ` | Negative: ${agg.negative_count} (${agg.negative_pct !== null ? (agg.negative_pct * 100).toFixed(1) + "%" : "N/A"})`;
        output += ` | Neutral: ${agg.neutral_count} | Mixed: ${agg.mixed_count}`;
        if (agg.mom_delta !== null) output += ` | MoM delta: ${agg.mom_delta > 0 ? "+" : ""}${agg.mom_delta}`;
        if (agg.wow_delta !== null) output += ` | WoW delta: ${agg.wow_delta > 0 ? "+" : ""}${agg.wow_delta}`;
        output += ` | Sample OK: ${agg.sample_size_ok ? "YES" : "NO (below minimum)"}`;
        output += ` | Emerging: ${agg.is_emerging ? "YES" : "NO"}`;
        output += "\n";
      }
    } else {
      output += "=== NO AGGREGATE DATA FOUND ===\n";
      output += "No matching statistics in the database. State that data is insufficient.\n";
    }

    if (reviews.length > 0) {
      output += "\n=== EXAMPLE REVIEWS ===\n";
      for (const review of reviews) {
        output += `\n[${review.review_id}] Rating: ${review.rating}/5 | Product: ${review.product_id} | Date: ${review.review_date}`;
        output += `\n"${review.review_text.substring(0, 300)}${review.review_text.length > 300 ? "..." : ""}"`;
        output += "\n";
      }
    }

    return output;
  }
}
