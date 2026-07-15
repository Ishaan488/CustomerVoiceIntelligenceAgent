/**
 * Download Amazon Reviews 2023 — Appliances subset
 *
 * Downloads reviews from the McAuley Lab Amazon Reviews 2023 dataset
 * hosted on HuggingFace. We use the HuggingFace datasets API to
 * stream rows without downloading the entire file.
 *
 * Source: https://huggingface.co/datasets/McAuley-Lab/Amazon-Reviews-2023
 * Citation: Hou et al., "Bridging Language and Items for Retrieval and
 *           Recommendation", arXiv:2403.03952, 2024.
 *
 * Usage: pnpm --filter @cvia/data run download
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as https from "node:https";
import * as zlib from "node:zlib";
import * as readline from "node:readline";
import { AmazonReviewSchema, type RawReview } from "./types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_DIR = path.join(__dirname, "..", "output");

// ─── Configuration ────────────────────────────────────────────────────────
// How many reviews to keep per category (you said start smaller)
const MAX_REVIEWS_PER_CATEGORY = 500;
// Only keep reviews with non-empty text (many Amazon reviews are rating-only)
const MIN_TEXT_LENGTH = 30;

/**
 * Download URLs for JSONL.gz files from the McAuley Lab data repo.
 * Pattern: https://datarepo.eng.ucsd.edu/mcauley_group/data/amazon_2023/raw/review_categories/<Category>.jsonl.gz
 */
const CATEGORY_URLS: Record<string, string> = {
  Appliances:
    "https://huggingface.co/datasets/McAuley-Lab/Amazon-Reviews-2023/resolve/main/raw/review_categories/Appliances.jsonl.gz",
};

/**
 * Download a gzipped JSONL file and stream-parse it line by line.
 * Returns up to `maxReviews` reviews with text longer than `minTextLen`.
 */
function downloadAndParse(
  url: string,
  category: string,
  maxReviews: number,
  minTextLen: number
): Promise<RawReview[]> {
  return new Promise((resolve, reject) => {
    const reviews: RawReview[] = [];
    let lineCount = 0;
    let skippedShort = 0;
    let skippedParseFail = 0;

    console.log(`  ⬇  Downloading ${category} from: ${url}`);

    const makeRequest = (requestUrl: string) => {
      https
        .get(requestUrl, (response) => {
          // Handle redirects
          if (
            response.statusCode &&
            response.statusCode >= 300 &&
            response.statusCode < 400 &&
            response.headers.location
          ) {
            console.log(`  ↪  Following redirect to: ${response.headers.location}`);
            makeRequest(response.headers.location);
            return;
          }

          if (response.statusCode !== 200) {
            reject(
              new Error(
                `HTTP ${response.statusCode} downloading ${category}: ${response.statusMessage}`
              )
            );
            return;
          }

          const gunzip = zlib.createGunzip();
          const rl = readline.createInterface({
            input: response.pipe(gunzip),
            crlfDelay: Infinity,
          });

          rl.on("line", (line) => {
            if (reviews.length >= maxReviews) {
              rl.close();
              response.destroy();
              return;
            }

            lineCount++;
            try {
              const raw = JSON.parse(line);
              const parsed = AmazonReviewSchema.safeParse(raw);

              if (!parsed.success) {
                skippedParseFail++;
                return;
              }

              const review = parsed.data;
              const text = review.text.trim();

              if (text.length < minTextLen) {
                skippedShort++;
                return;
              }

              // Convert timestamp (milliseconds) to ISO date
              const date = new Date(review.timestamp);
              const dateStr = date.toISOString().split("T")[0];

              const normalized: RawReview = {
                review_id: `amz-${category.toLowerCase()}-${reviews.length + 1}`,
                product_id: review.parent_asin || review.asin,
                product_category: category,
                rating: Math.round(review.rating), // Ensure integer
                review_text: text,
                review_date: dateStr,
                verified_purchase: review.verified_purchase,
                source: "amazon_reviews_2023",
              };

              reviews.push(normalized);

              if (reviews.length % 100 === 0) {
                console.log(
                  `  📊 ${category}: ${reviews.length}/${maxReviews} reviews collected (${lineCount} lines processed)`
                );
              }
            } catch {
              skippedParseFail++;
            }
          });

          rl.on("close", () => {
            console.log(
              `  ✅ ${category}: ${reviews.length} reviews collected from ${lineCount} lines`
            );
            console.log(
              `     Skipped: ${skippedShort} too short, ${skippedParseFail} parse failures`
            );
            resolve(reviews);
          });

          rl.on("error", (err) => {
            reject(err);
          });

          gunzip.on("error", (err) => {
            reject(err);
          });
        })
        .on("error", (err) => {
          reject(err);
        });
    };

    makeRequest(url);
  });
}

async function main() {
  console.log("╔════════════════════════════════════════════════════════════╗");
  console.log("║  Amazon Reviews 2023 — Appliances Dataset Downloader     ║");
  console.log("║  Source: McAuley Lab, UCSD (HuggingFace)                 ║");
  console.log("╚════════════════════════════════════════════════════════════╝");
  console.log();

  // Create output directory
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const allReviews: RawReview[] = [];

  for (const [category, url] of Object.entries(CATEGORY_URLS)) {
    console.log(`\n📦 Processing category: ${category}`);
    try {
      const reviews = await downloadAndParse(
        url,
        category,
        MAX_REVIEWS_PER_CATEGORY,
        MIN_TEXT_LENGTH
      );
      allReviews.push(...reviews);
    } catch (err) {
      console.error(`  ❌ Error downloading ${category}:`, err);
    }
  }

  // Write output
  const outputPath = path.join(OUTPUT_DIR, "reviews.json");
  fs.writeFileSync(outputPath, JSON.stringify(allReviews, null, 2));
  console.log(`\n✅ Total reviews: ${allReviews.length}`);
  console.log(`📁 Saved to: ${outputPath}`);

  // Write stats
  const categories = [...new Set(allReviews.map((r) => r.product_category))];
  const products = [...new Set(allReviews.map((r) => r.product_id))];

  const stats = {
    total_reviews: allReviews.length,
    categories: categories.length,
    unique_products: products.length,
    reviews_per_category: Object.fromEntries(
      categories.map((c) => [
        c,
        allReviews.filter((r) => r.product_category === c).length,
      ])
    ),
    date_range: {
      earliest: allReviews
        .map((r) => r.review_date)
        .sort()[0],
      latest: allReviews
        .map((r) => r.review_date)
        .sort()
        .pop(),
    },
    rating_distribution: Object.fromEntries(
      [1, 2, 3, 4, 5].map((r) => [
        r,
        allReviews.filter((rev) => rev.rating === r).length,
      ])
    ),
    source: "Amazon Reviews 2023 (McAuley Lab, UCSD)",
    source_url:
      "https://huggingface.co/datasets/McAuley-Lab/Amazon-Reviews-2023",
    citation:
      'Hou et al., "Bridging Language and Items for Retrieval and Recommendation", arXiv:2403.03952, 2024',
    download_date: new Date().toISOString(),
    note: "This is REAL data from the Amazon Reviews 2023 dataset, NOT synthetic data.",
  };

  const statsPath = path.join(OUTPUT_DIR, "dataset-stats.json");
  fs.writeFileSync(statsPath, JSON.stringify(stats, null, 2));
  console.log(`📊 Stats saved to: ${statsPath}`);
}

main().catch(console.error);
