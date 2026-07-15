/**
 * Ingestion & normalization — Section 3.1
 *
 * Loads raw reviews from JSON, validates with Zod, cleans text,
 * and writes to the `reviews` table in SQLite.
 *
 * Usage: pnpm --filter @cvia/pipeline run ingest
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { RawReviewSchema, type RawReview } from "@cvia/data/src/types.js";
import { getDb, closeDb } from "../db/connection.js";
import { initializeSchema } from "../db/schema.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_PATH =
  process.env.DATA_PATH ||
  path.join(__dirname, "..", "..", "..", "data", "output", "reviews.json");

/**
 * Clean review text:
 * - Trim whitespace
 * - Remove null bytes
 * - Collapse multiple newlines
 */
function cleanText(text: string): string {
  return text
    .replace(/\0/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function ingest(): Promise<void> {
  console.log("╔════════════════════════════════════════════════════════════╗");
  console.log("║  Ingestion Pipeline — Section 3.1                        ║");
  console.log("╚════════════════════════════════════════════════════════════╝");
  console.log();

  // 1. Initialize database schema
  initializeSchema();

  // 2. Load raw reviews
  if (!fs.existsSync(DATA_PATH)) {
    console.error(`❌ Data file not found: ${DATA_PATH}`);
    console.error("   Run 'pnpm run generate-data' first to download the dataset.");
    process.exit(1);
  }

  const rawData = JSON.parse(fs.readFileSync(DATA_PATH, "utf-8"));
  console.log(`📄 Loaded ${rawData.length} raw reviews from ${DATA_PATH}`);

  // 3. Validate and clean
  const db = getDb();
  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO reviews
      (review_id, product_id, product_category, rating, review_text, review_date, verified_purchase, source)
    VALUES
      (@review_id, @product_id, @product_category, @rating, @review_text, @review_date, @verified_purchase, @source)
  `);

  let validCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;

  const insertMany = db.transaction((reviews: RawReview[]) => {
    for (const review of reviews) {
      const result = insertStmt.run({
        review_id: review.review_id,
        product_id: review.product_id,
        product_category: review.product_category,
        rating: review.rating,
        review_text: cleanText(review.review_text),
        review_date: review.review_date,
        verified_purchase: review.verified_purchase ? 1 : 0,
        source: review.source,
      });
      if (result.changes === 0) {
        duplicateCount++;
      }
    }
  });

  const validReviews: RawReview[] = [];

  for (const raw of rawData) {
    const result = RawReviewSchema.safeParse(raw);
    if (result.success) {
      validReviews.push(result.data);
      validCount++;
    } else {
      invalidCount++;
      if (invalidCount <= 5) {
        console.warn(
          `  ⚠  Validation failed for review:`,
          result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", ")
        );
      }
    }
  }

  // Insert in batches for performance
  const BATCH_SIZE = 100;
  for (let i = 0; i < validReviews.length; i += BATCH_SIZE) {
    const batch = validReviews.slice(i, i + BATCH_SIZE);
    insertMany(batch);
  }

  // 4. Report stats
  const totalInDb = db.prepare("SELECT COUNT(*) as count FROM reviews").get() as {
    count: number;
  };

  const categoryCounts = db
    .prepare(
      "SELECT product_category, COUNT(*) as count FROM reviews GROUP BY product_category ORDER BY count DESC"
    )
    .all() as { product_category: string; count: number }[];

  const productCount = db
    .prepare("SELECT COUNT(DISTINCT product_id) as count FROM reviews")
    .get() as { count: number };

  const dateRange = db
    .prepare("SELECT MIN(review_date) as earliest, MAX(review_date) as latest FROM reviews")
    .get() as { earliest: string; latest: string };

  console.log("\n" + "═".repeat(60));
  console.log("📊 Ingestion Results:");
  console.log("═".repeat(60));
  console.log(`  ✅ Valid reviews:    ${validCount}`);
  console.log(`  ❌ Invalid reviews:  ${invalidCount}`);
  console.log(`  🔁 Duplicates:      ${duplicateCount}`);
  console.log(`  📦 Total in DB:     ${totalInDb.count}`);
  console.log(`  🏷  Unique products: ${productCount.count}`);
  console.log(`  📅 Date range:      ${dateRange.earliest} → ${dateRange.latest}`);
  console.log("\n  Categories:");
  for (const { product_category, count } of categoryCounts) {
    console.log(`    ${product_category}: ${count} reviews`);
  }

  closeDb();
  console.log("\n✅ Ingestion complete!");
}

// Run if invoked directly
ingest().catch(console.error);
