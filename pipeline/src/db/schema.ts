/**
 * Database schema — all table definitions.
 *
 * Tables:
 * - reviews: raw review data (Section 3.1)
 * - taxonomy: versioned theme taxonomy per category (Section 3.2)
 * - extractions: per-review theme/sentiment extractions (Section 3.3)
 * - aggregates: computed statistics (Section 3.5)
 * - llm_logs: every LLM call logged with input/output (Section 0.4)
 */

import { getDb } from "./connection.js";

export function initializeSchema(): void {
  const db = getDb();

  db.exec(`
    -- ═══════════════════════════════════════════════════════════════
    -- Section 3.1: Reviews table
    -- ═══════════════════════════════════════════════════════════════
    CREATE TABLE IF NOT EXISTS reviews (
      review_id       TEXT PRIMARY KEY,
      product_id      TEXT NOT NULL,
      product_category TEXT NOT NULL,
      rating          INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
      review_text     TEXT NOT NULL,
      review_date     TEXT NOT NULL,  -- ISO date: YYYY-MM-DD
      verified_purchase INTEGER NOT NULL DEFAULT 0,  -- 0/1 boolean
      source          TEXT NOT NULL DEFAULT 'amazon_reviews_2023',
      ingested_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_reviews_category ON reviews(product_category);
    CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_date ON reviews(review_date);
    CREATE INDEX IF NOT EXISTS idx_reviews_rating ON reviews(rating);

    -- ═══════════════════════════════════════════════════════════════
    -- Section 3.2: Taxonomy table (versioned)
    -- ═══════════════════════════════════════════════════════════════
    CREATE TABLE IF NOT EXISTS taxonomy (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      category        TEXT NOT NULL,         -- product category
      theme           TEXT NOT NULL,         -- canonical theme name
      description     TEXT,                  -- human-readable description
      version         INTEGER NOT NULL DEFAULT 1,
      is_active       INTEGER NOT NULL DEFAULT 1,  -- 0/1
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(category, theme, version)
    );

    CREATE INDEX IF NOT EXISTS idx_taxonomy_category ON taxonomy(category);
    CREATE INDEX IF NOT EXISTS idx_taxonomy_active ON taxonomy(is_active);

    -- ═══════════════════════════════════════════════════════════════
    -- Section 3.3: Extractions table
    -- ═══════════════════════════════════════════════════════════════
    CREATE TABLE IF NOT EXISTS extractions (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id       TEXT NOT NULL REFERENCES reviews(review_id),
      theme           TEXT NOT NULL,
      is_canonical    INTEGER NOT NULL DEFAULT 1,    -- 1 = matches taxonomy, 0 = candidate_new_theme
      aspect_sentiment TEXT NOT NULL CHECK (aspect_sentiment IN ('positive', 'negative', 'neutral', 'mixed')),
      supporting_quote TEXT NOT NULL,                -- verbatim substring from review_text
      confidence      REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
      extracted_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_extractions_review ON extractions(review_id);
    CREATE INDEX IF NOT EXISTS idx_extractions_theme ON extractions(theme);
    CREATE INDEX IF NOT EXISTS idx_extractions_sentiment ON extractions(aspect_sentiment);

    -- ═══════════════════════════════════════════════════════════════
    -- Section 3.5: Aggregates table
    -- ═══════════════════════════════════════════════════════════════
    CREATE TABLE IF NOT EXISTS aggregates (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      product_category TEXT NOT NULL,
      product_id      TEXT,            -- NULL = category-level aggregate
      theme           TEXT NOT NULL,
      time_window     TEXT NOT NULL,   -- e.g., "2023-01", "2023-W04", "all"
      window_type     TEXT NOT NULL CHECK (window_type IN ('month', 'week', 'all')),
      mention_count   INTEGER NOT NULL DEFAULT 0,
      positive_count  INTEGER NOT NULL DEFAULT 0,
      negative_count  INTEGER NOT NULL DEFAULT 0,
      neutral_count   INTEGER NOT NULL DEFAULT 0,
      mixed_count     INTEGER NOT NULL DEFAULT 0,
      positive_pct    REAL,
      negative_pct    REAL,
      neutral_pct     REAL,
      mixed_pct       REAL,
      avg_confidence  REAL,
      -- Trend deltas (computed vs. previous window)
      wow_delta       REAL,  -- week-over-week change in mention count
      mom_delta       REAL,  -- month-over-month change in mention count
      -- Confidence
      sample_size_ok  INTEGER NOT NULL DEFAULT 1,  -- 0 if below MIN_SAMPLE_SIZE
      wilson_lower    REAL,  -- Wilson interval lower bound (for negative sentiment %)
      wilson_upper    REAL,  -- Wilson interval upper bound
      -- Flags
      is_emerging     INTEGER NOT NULL DEFAULT 0,  -- candidate_new_theme crossing threshold
      computed_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_aggregates_category ON aggregates(product_category);
    CREATE INDEX IF NOT EXISTS idx_aggregates_theme ON aggregates(theme);
    CREATE INDEX IF NOT EXISTS idx_aggregates_window ON aggregates(time_window);
    CREATE INDEX IF NOT EXISTS idx_aggregates_product ON aggregates(product_id);

    -- ═══════════════════════════════════════════════════════════════
    -- LLM Logs: every call logged (Section 0.4)
    -- ═══════════════════════════════════════════════════════════════
    CREATE TABLE IF NOT EXISTS llm_logs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      agent           TEXT NOT NULL,       -- 'extraction', 'qa', 'taxonomy'
      model           TEXT NOT NULL,
      input_prompt    TEXT NOT NULL,
      output_raw      TEXT NOT NULL,
      output_parsed   TEXT,                -- JSON of parsed output (NULL if parse failed)
      validation_ok   INTEGER NOT NULL,    -- 0/1
      validation_error TEXT,               -- error message if validation failed
      retry_count     INTEGER NOT NULL DEFAULT 0,
      duration_ms     INTEGER,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_llm_logs_agent ON llm_logs(agent);
    CREATE INDEX IF NOT EXISTS idx_llm_logs_validation ON llm_logs(validation_ok);
  `);

  console.log("✅ Database schema initialized");
}
