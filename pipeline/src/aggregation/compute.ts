/**
 * Aggregation layer — Section 3.5
 *
 * PURE DETERMINISTIC TYPESCRIPT — no LLM calls.
 *
 * Computes per product/category/theme/time-window:
 * - Mention counts and sentiment distribution %
 * - Week-over-week (WoW) and month-over-month (MoM) trend deltas
 * - Wilson interval confidence for sentiment percentages
 * - Statistical confidence flag based on MIN_SAMPLE_SIZE
 * - Emerging-issue flag for candidate_new_themes crossing thresholds
 *
 * This table is the SINGLE SOURCE OF TRUTH for any number in a final answer.
 * The Q&A agent queries this table — it never computes stats itself.
 *
 * Usage: pnpm --filter @cvia/pipeline run aggregate
 */

import * as dotenv from "dotenv";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { getDb, closeDb } from "../db/connection.js";
import { initializeSchema } from "../db/schema.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, "..", "..", "..", ".env") });

const MIN_SAMPLE_SIZE = parseInt(process.env.MIN_SAMPLE_SIZE || "10", 10);

/**
 * Wilson score interval lower bound.
 *
 * Used for confidence intervals on sentiment percentages.
 * This is a well-understood, standard method for computing
 * confidence intervals on proportions with small sample sizes.
 *
 * Design choice: Wilson interval was chosen over simple percentage
 * because it handles small samples gracefully (unlike raw p̂ which
 * can be misleading at n<30).
 *
 * Reference: Wilson, E.B. (1927). "Probable inference, the law of
 * succession, and statistical inference"
 *
 * @param successes - number of "successes" (e.g., negative reviews)
 * @param total - total sample size
 * @param z - z-score for confidence level (default 1.96 for 95%)
 */
function wilsonInterval(
  successes: number,
  total: number,
  z: number = 1.96
): { lower: number; upper: number } {
  if (total === 0) return { lower: 0, upper: 0 };

  const p = successes / total;
  const denominator = 1 + (z * z) / total;
  const center = p + (z * z) / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total);

  return {
    lower: Math.max(0, (center - spread) / denominator),
    upper: Math.min(1, (center + spread) / denominator),
  };
}

/**
 * Get ISO week string for a date (YYYY-Www format).
 */
function getISOWeek(dateStr: string): string {
  const date = new Date(dateStr);
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${weekNo.toString().padStart(2, "0")}`;
}

/**
 * Get month string for a date (YYYY-MM format).
 */
function getMonth(dateStr: string): string {
  return dateStr.substring(0, 7);
}

interface AggregateRow {
  product_category: string;
  product_id: string | null;
  theme: string;
  time_window: string;
  window_type: "month" | "week" | "all";
  mention_count: number;
  positive_count: number;
  negative_count: number;
  neutral_count: number;
  mixed_count: number;
  avg_confidence: number;
  is_emerging: boolean;
}

export async function runAggregation(): Promise<void> {
  console.log("╔════════════════════════════════════════════════════════════╗");
  console.log("║  Aggregation Layer — Section 3.5                         ║");
  console.log("║  Pure deterministic TypeScript — NO LLM calls            ║");
  console.log("╚════════════════════════════════════════════════════════════╝");
  console.log();

  initializeSchema();
  const db = getDb();

  // Clear existing aggregates (recompute from scratch)
  db.prepare("DELETE FROM aggregates").run();

  // ─── Step 1: Compute raw aggregates per category/theme/time-window ────

  // Get all extraction data joined with review dates
  const rawData = db
    .prepare(`
      SELECT
        e.theme,
        e.is_canonical,
        e.aspect_sentiment,
        e.confidence,
        r.product_category,
        r.product_id,
        r.review_date,
        r.review_id
      FROM extractions e
      JOIN reviews r ON e.review_id = r.review_id
      ORDER BY r.review_date ASC
    `)
    .all() as {
      theme: string;
      is_canonical: number;
      aspect_sentiment: string;
      confidence: number;
      product_category: string;
      product_id: string;
      review_date: string;
      review_id: string;
    }[];

  console.log(`📊 Processing ${rawData.length} extraction records...\n`);

  if (rawData.length === 0) {
    console.log("⚠  No extraction data found. Run the extraction agent first.");
    closeDb();
    return;
  }

  // Build aggregates in memory, then write to DB
  const aggregates: Map<string, AggregateRow> = new Map();

  function getOrCreate(
    category: string,
    productId: string | null,
    theme: string,
    timeWindow: string,
    windowType: "month" | "week" | "all",
    isCanonical: number
  ): AggregateRow {
    const key = `${category}|${productId || "ALL"}|${theme}|${timeWindow}|${windowType}`;
    let agg = aggregates.get(key);
    if (!agg) {
      agg = {
        product_category: category,
        product_id: productId,
        theme,
        time_window: timeWindow,
        window_type: windowType,
        mention_count: 0,
        positive_count: 0,
        negative_count: 0,
        neutral_count: 0,
        mixed_count: 0,
        avg_confidence: 0,
        is_emerging: isCanonical === 0,
      };
      aggregates.set(key, agg);
    }
    return agg;
  }

  // Accumulate counts
  const confidenceSums: Map<string, { sum: number; count: number }> = new Map();

  for (const row of rawData) {
    const month = getMonth(row.review_date);
    const week = getISOWeek(row.review_date);

    // Aggregate at 3 levels: category-level, product-level, and time-windowed
    const targets = [
      // Category + theme + month
      getOrCreate(row.product_category, null, row.theme, month, "month", row.is_canonical),
      // Category + theme + week
      getOrCreate(row.product_category, null, row.theme, week, "week", row.is_canonical),
      // Category + theme + all time
      getOrCreate(row.product_category, null, row.theme, "all", "all", row.is_canonical),
      // Product + theme + month
      getOrCreate(row.product_category, row.product_id, row.theme, month, "month", row.is_canonical),
      // Product + theme + all time
      getOrCreate(row.product_category, row.product_id, row.theme, "all", "all", row.is_canonical),
    ];

    for (const agg of targets) {
      agg.mention_count++;

      switch (row.aspect_sentiment) {
        case "positive":
          agg.positive_count++;
          break;
        case "negative":
          agg.negative_count++;
          break;
        case "neutral":
          agg.neutral_count++;
          break;
        case "mixed":
          agg.mixed_count++;
          break;
      }

      const key = `${agg.product_category}|${agg.product_id || "ALL"}|${agg.theme}|${agg.time_window}|${agg.window_type}`;
      const confEntry = confidenceSums.get(key) || { sum: 0, count: 0 };
      confEntry.sum += row.confidence;
      confEntry.count++;
      confidenceSums.set(key, confEntry);
    }
  }

  // ─── Step 2: Compute percentages, Wilson intervals, trend deltas ──────

  const insertStmt = db.prepare(`
    INSERT INTO aggregates (
      product_category, product_id, theme, time_window, window_type,
      mention_count, positive_count, negative_count, neutral_count, mixed_count,
      positive_pct, negative_pct, neutral_pct, mixed_pct,
      avg_confidence, wow_delta, mom_delta, sample_size_ok,
      wilson_lower, wilson_upper, is_emerging
    ) VALUES (
      @product_category, @product_id, @theme, @time_window, @window_type,
      @mention_count, @positive_count, @negative_count, @neutral_count, @mixed_count,
      @positive_pct, @negative_pct, @neutral_pct, @mixed_pct,
      @avg_confidence, @wow_delta, @mom_delta, @sample_size_ok,
      @wilson_lower, @wilson_upper, @is_emerging
    )
  `);

  // Compute trend deltas — need to sort time windows and compare
  const monthlyAggs: Map<string, Map<string, AggregateRow>> = new Map();
  const weeklyAggs: Map<string, Map<string, AggregateRow>> = new Map();

  for (const [key, agg] of aggregates) {
    const themeKey = `${agg.product_category}|${agg.product_id || "ALL"}|${agg.theme}`;

    if (agg.window_type === "month") {
      if (!monthlyAggs.has(themeKey)) monthlyAggs.set(themeKey, new Map());
      monthlyAggs.get(themeKey)!.set(agg.time_window, agg);
    } else if (agg.window_type === "week") {
      if (!weeklyAggs.has(themeKey)) weeklyAggs.set(themeKey, new Map());
      weeklyAggs.get(themeKey)!.set(agg.time_window, agg);
    }
  }

  const insertAll = db.transaction(() => {
    let rowCount = 0;

    for (const [key, agg] of aggregates) {
      const total = agg.mention_count;
      const sampleOk = total >= MIN_SAMPLE_SIZE ? 1 : 0;

      // Percentages
      const positivePct = total > 0 ? agg.positive_count / total : null;
      const negativePct = total > 0 ? agg.negative_count / total : null;
      const neutralPct = total > 0 ? agg.neutral_count / total : null;
      const mixedPct = total > 0 ? agg.mixed_count / total : null;

      // Wilson interval on negative sentiment %
      const wilson =
        total > 0
          ? wilsonInterval(agg.negative_count, total)
          : { lower: 0, upper: 0 };

      // Average confidence
      const confEntry = confidenceSums.get(key);
      const avgConfidence =
        confEntry && confEntry.count > 0 ? confEntry.sum / confEntry.count : 0;

      // Trend deltas
      let momDelta: number | null = null;
      let wowDelta: number | null = null;

      const themeKey = `${agg.product_category}|${agg.product_id || "ALL"}|${agg.theme}`;

      if (agg.window_type === "month") {
        const monthly = monthlyAggs.get(themeKey);
        if (monthly) {
          const months = [...monthly.keys()].sort();
          const idx = months.indexOf(agg.time_window);
          if (idx > 0) {
            const prevMonth = monthly.get(months[idx - 1]);
            if (prevMonth) {
              momDelta = agg.mention_count - prevMonth.mention_count;
            }
          }
        }
      }

      if (agg.window_type === "week") {
        const weekly = weeklyAggs.get(themeKey);
        if (weekly) {
          const weeks = [...weekly.keys()].sort();
          const idx = weeks.indexOf(agg.time_window);
          if (idx > 0) {
            const prevWeek = weekly.get(weeks[idx - 1]);
            if (prevWeek) {
              wowDelta = agg.mention_count - prevWeek.mention_count;
            }
          }
        }
      }

      insertStmt.run({
        product_category: agg.product_category,
        product_id: agg.product_id,
        theme: agg.theme,
        time_window: agg.time_window,
        window_type: agg.window_type,
        mention_count: agg.mention_count,
        positive_count: agg.positive_count,
        negative_count: agg.negative_count,
        neutral_count: agg.neutral_count,
        mixed_count: agg.mixed_count,
        positive_pct: positivePct,
        negative_pct: negativePct,
        neutral_pct: neutralPct,
        mixed_pct: mixedPct,
        avg_confidence: avgConfidence,
        wow_delta: wowDelta,
        mom_delta: momDelta,
        sample_size_ok: sampleOk,
        wilson_lower: wilson.lower,
        wilson_upper: wilson.upper,
        is_emerging: agg.is_emerging ? 1 : 0,
      });

      rowCount++;
    }

    return rowCount;
  });

  const rowCount = insertAll();

  // ─── Step 3: Report results ───────────────────────────────────────────

  console.log("═".repeat(60));
  console.log("📊 Aggregation Results:");
  console.log("═".repeat(60));
  console.log(`  📝 Total aggregate rows: ${rowCount}`);
  console.log(`  🎯 MIN_SAMPLE_SIZE threshold: ${MIN_SAMPLE_SIZE}`);

  const belowThreshold = db
    .prepare(
      "SELECT COUNT(*) as count FROM aggregates WHERE sample_size_ok = 0 AND window_type = 'all'"
    )
    .get() as { count: number };

  const emergingThemes = db
    .prepare(
      "SELECT DISTINCT theme FROM aggregates WHERE is_emerging = 1 AND window_type = 'all'"
    )
    .all() as { theme: string }[];

  console.log(`  ⚠  Below threshold (all-time): ${belowThreshold.count}`);
  console.log(
    `  🆕 Emerging themes: ${emergingThemes.length > 0 ? emergingThemes.map((t) => t.theme).join(", ") : "none"}`
  );

  // Top themes by mention count
  const topThemes = db
    .prepare(`
      SELECT theme, SUM(mention_count) as total, window_type
      FROM aggregates
      WHERE product_id IS NULL AND window_type = 'all'
      GROUP BY theme
      ORDER BY total DESC
      LIMIT 10
    `)
    .all() as { theme: string; total: number; window_type: string }[];

  console.log("\n  📈 Top themes (all-time, category-level):");
  for (const { theme, total } of topThemes) {
    console.log(`    ${theme}: ${total} mentions`);
  }

  closeDb();
  console.log("\n✅ Aggregation complete!");
}
