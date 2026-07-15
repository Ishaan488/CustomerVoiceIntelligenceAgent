/**
 * CLI Chat Interface — Section 4
 *
 * Simple REPL where a PM types a question and gets:
 * - The answer text (with inline review_id citations)
 * - The underlying aggregate numbers used
 * - 2-3 example review quotes as evidence
 * - Verification status
 *
 * Usage: pnpm run chat
 */

import * as readline from "node:readline";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import * as dotenv from "dotenv";
import { QAAgent } from "@cvia/qa-agent/src/agent.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, "..", "..", ".env") });

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "..", "..", "data.sqlite");

// ─── Pretty formatting ─────────────────────────────────────────────────

const COLORS = {
  reset: "\x1b[0m",
  bright: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  magenta: "\x1b[35m",
  blue: "\x1b[34m",
};

function printBanner(): void {
  console.log(`
${COLORS.cyan}╔════════════════════════════════════════════════════════════════╗
║  ${COLORS.bright}Customer Voice Intelligence Agent${COLORS.reset}${COLORS.cyan}                           ║
║  PM Q&A Interface                                              ║
║  Type your question about customer reviews.                    ║
║  Type 'exit' or 'quit' to leave.                               ║
╚════════════════════════════════════════════════════════════════╝${COLORS.reset}

${COLORS.dim}Example questions:
  • What are the top complaints about Appliances this month?
  • Is build_quality getting better or worse over the last 3 months?
  • What's a new/emerging issue we haven't seen before?
  • Show me reviews about noise_level${COLORS.reset}
  `);
}

function printDivider(): void {
  console.log(`${COLORS.dim}${"─".repeat(64)}${COLORS.reset}`);
}

async function main(): Promise<void> {
  printBanner();

  // Connect to database
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");

  // Check data exists
  const reviewCount = (db.prepare("SELECT COUNT(*) as count FROM reviews").get() as any)?.count || 0;
  const extractionCount = (db.prepare("SELECT COUNT(*) as count FROM extractions").get() as any)?.count || 0;
  const aggregateCount = (db.prepare("SELECT COUNT(*) as count FROM aggregates").get() as any)?.count || 0;

  console.log(`${COLORS.green}📊 Database status:${COLORS.reset}`);
  console.log(`   Reviews:      ${reviewCount}`);
  console.log(`   Extractions:  ${extractionCount}`);
  console.log(`   Aggregates:   ${aggregateCount}`);
  console.log();

  if (reviewCount === 0) {
    console.log(`${COLORS.red}❌ No reviews in database. Run the pipeline first:${COLORS.reset}`);
    console.log("   pnpm run pipeline");
    db.close();
    process.exit(1);
  }

  // Initialize Q&A agent
  let agent: QAAgent;
  try {
    agent = new QAAgent(db);
  } catch (error: any) {
    console.error(`${COLORS.red}❌ ${error.message}${COLORS.reset}`);
    db.close();
    process.exit(1);
  }

  // REPL
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const askQuestion = (): void => {
    rl.question(`\n${COLORS.cyan}❓ Your question: ${COLORS.reset}`, async (question) => {
      const trimmed = question.trim();

      if (!trimmed || trimmed === "exit" || trimmed === "quit") {
        console.log(`\n${COLORS.dim}Goodbye! 👋${COLORS.reset}`);
        rl.close();
        db.close();
        return;
      }

      try {
        console.log(`\n${COLORS.dim}🔄 Analyzing...${COLORS.reset}\n`);
        const startTime = Date.now();

        const response = await agent.answer(trimmed);
        const duration = ((Date.now() - startTime) / 1000).toFixed(1);

        // Print answer
        printDivider();
        console.log(`${COLORS.bright}${COLORS.green}📋 Answer:${COLORS.reset}\n`);
        console.log(response.answer);

        // Print aggregate data summary
        if (response.aggregateData.length > 0) {
          printDivider();
          console.log(`${COLORS.bright}${COLORS.blue}📊 Underlying Data:${COLORS.reset}\n`);
          for (const agg of response.aggregateData.slice(0, 5)) {
            const sampleFlag = agg.sample_size_ok ? "" : ` ${COLORS.yellow}⚠ LOW SAMPLE${COLORS.reset}`;
            console.log(
              `  ${agg.theme} (${agg.time_window}): ${agg.mention_count} mentions | ` +
                `+${(agg.positive_pct !== null ? (agg.positive_pct * 100).toFixed(0) : "?")}% / ` +
                `-${(agg.negative_pct !== null ? (agg.negative_pct * 100).toFixed(0) : "?")}%` +
                `${sampleFlag}`
            );
          }
          if (response.aggregateData.length > 5) {
            console.log(`  ${COLORS.dim}... and ${response.aggregateData.length - 5} more${COLORS.reset}`);
          }
        }

        // Print example reviews
        if (response.exampleReviews.length > 0) {
          printDivider();
          console.log(`${COLORS.bright}${COLORS.magenta}💬 Example Reviews:${COLORS.reset}\n`);
          for (const review of response.exampleReviews.slice(0, 3)) {
            console.log(
              `  ${COLORS.dim}[${review.review_id}]${COLORS.reset} ⭐${review.rating} | ${review.review_date}`
            );
            console.log(
              `  "${review.review_text.substring(0, 200)}${review.review_text.length > 200 ? "..." : ""}"\n`
            );
          }
        }

        // Print verification status
        printDivider();
        const verColor = response.verification.passed ? COLORS.green : COLORS.yellow;
        console.log(
          `${verColor}🔍 Verification: ${response.verification.summary}${COLORS.reset}`
        );

        // Print tool calls
        console.log(
          `${COLORS.dim}⚡ Tool calls: ${response.toolCalls.map((t) => `${t.tool}(${t.resultCount} results)`).join(", ")} | ${duration}s${COLORS.reset}`
        );
        printDivider();
      } catch (error: any) {
        console.error(`${COLORS.red}❌ Error: ${error.message}${COLORS.reset}`);
        if (error.message.includes("API_KEY")) {
          console.log(`${COLORS.yellow}   Set GEMINI_API_KEY in your .env file${COLORS.reset}`);
        }
      }

      askQuestion();
    });
  };

  askQuestion();
}

main().catch(console.error);
