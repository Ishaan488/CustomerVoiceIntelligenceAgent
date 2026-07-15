/**
 * Q&A Agent tools — Section 3.6
 *
 * Defines callable functions/tools for Gemini function calling:
 * 1. query_aggregates — query the aggregates table for statistics
 * 2. search_reviews — semantic search raw review text for supporting quotes
 *
 * The LLM decides which tools to call based on the PM's question.
 * It must NOT answer using its own knowledge of numbers.
 */

import Database from "better-sqlite3";

// ─── Tool: query_aggregates ─────────────────────────────────────────────

export interface AggregateQueryParams {
  product_category?: string;
  product_id?: string;
  theme?: string;
  time_window?: string;
  window_type?: "month" | "week" | "all";
  sort_by?: "mention_count" | "negative_pct" | "positive_pct" | "mom_delta" | "wow_delta";
  sort_order?: "asc" | "desc";
  limit?: number;
}

export interface AggregateResult {
  product_category: string;
  product_id: string | null;
  theme: string;
  time_window: string;
  window_type: string;
  mention_count: number;
  positive_count: number;
  negative_count: number;
  neutral_count: number;
  mixed_count: number;
  positive_pct: number | null;
  negative_pct: number | null;
  neutral_pct: number | null;
  mixed_pct: number | null;
  avg_confidence: number;
  wow_delta: number | null;
  mom_delta: number | null;
  sample_size_ok: number;
  wilson_lower: number | null;
  wilson_upper: number | null;
  is_emerging: number;
}

/**
 * Query the aggregates table with typed parameters.
 * Returns structured results that the LLM can reference in its answer.
 */
export function queryAggregates(
  db: Database.Database,
  params: AggregateQueryParams
): { results: AggregateResult[]; query_description: string } {
  const conditions: string[] = [];
  const values: Record<string, any> = {};

  if (params.product_category) {
    conditions.push("product_category = @product_category");
    values.product_category = params.product_category;
  }

  if (params.product_id) {
    conditions.push("product_id = @product_id");
    values.product_id = params.product_id;
  } else {
    // Default to category-level aggregates (product_id IS NULL)
    conditions.push("product_id IS NULL");
  }

  if (params.theme) {
    conditions.push("theme = @theme");
    values.theme = params.theme;
  }

  if (params.time_window) {
    conditions.push("time_window = @time_window");
    values.time_window = params.time_window;
  }

  if (params.window_type) {
    conditions.push("window_type = @window_type");
    values.window_type = params.window_type;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const sortBy = params.sort_by || "mention_count";
  const sortOrder = params.sort_order || "desc";
  const limit = params.limit || 20;

  const query = `
    SELECT * FROM aggregates
    ${whereClause}
    ORDER BY ${sortBy} ${sortOrder}
    LIMIT ${limit}
  `;

  const results = db.prepare(query).all(values) as AggregateResult[];

  const description = [
    params.product_category ? `category=${params.product_category}` : "",
    params.product_id ? `product=${params.product_id}` : "category-level",
    params.theme ? `theme=${params.theme}` : "all themes",
    params.time_window ? `window=${params.time_window}` : "",
    params.window_type ? `type=${params.window_type}` : "",
  ]
    .filter(Boolean)
    .join(", ");

  return { results, query_description: description };
}

// ─── Tool: search_reviews ───────────────────────────────────────────────

export interface ReviewSearchParams {
  query: string;
  product_category?: string;
  product_id?: string;
  limit?: number;
}

export interface ReviewSearchResult {
  review_id: string;
  product_id: string;
  product_category: string;
  rating: number;
  review_text: string;
  review_date: string;
  relevance_score?: number;
}

/**
 * Search reviews using SQL text matching (LIKE).
 * Falls back to this when the vector store is not available.
 * For full semantic search, the vector store should be used.
 */
export function searchReviews(
  db: Database.Database,
  params: ReviewSearchParams
): { results: ReviewSearchResult[]; query_description: string } {
  const conditions: string[] = [];
  const values: Record<string, any> = {};

  // Text search using LIKE (basic fallback)
  if (params.query) {
    // Split query into words and search for each
    const words = params.query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
    if (words.length > 0) {
      const likeConditions = words.map((word, i) => {
        values[`word_${i}`] = `%${word}%`;
        return `LOWER(review_text) LIKE @word_${i}`;
      });
      conditions.push(`(${likeConditions.join(" OR ")})`);
    }
  }

  if (params.product_category) {
    conditions.push("product_category = @product_category");
    values.product_category = params.product_category;
  }

  if (params.product_id) {
    conditions.push("product_id = @product_id");
    values.product_id = params.product_id;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const limit = params.limit || 5;

  const query = `
    SELECT review_id, product_id, product_category, rating, review_text, review_date
    FROM reviews
    ${whereClause}
    LIMIT ${limit}
  `;

  const results = db.prepare(query).all(values) as ReviewSearchResult[];

  return {
    results,
    query_description: `text search for "${params.query}" (${results.length} results)`,
  };
}

// ─── Gemini function declarations ───────────────────────────────────────

/**
 * Tool declarations for Gemini function calling.
 * The LLM sees these as callable functions and decides which to invoke.
 */
export const TOOL_DECLARATIONS = [
  {
    name: "query_aggregates",
    description:
      "Query the aggregates database for statistics about product themes, sentiment, and trends. Use this for ANY question involving counts, percentages, trends, or comparisons. Numbers MUST come from this tool, never from your own reasoning.",
    parameters: {
      type: "object" as const,
      properties: {
        product_category: {
          type: "string" as const,
          description: 'Product category to filter by (e.g., "Appliances")',
        },
        product_id: {
          type: "string" as const,
          description: "Specific product ID (ASIN) to filter by. Omit for category-level stats.",
        },
        theme: {
          type: "string" as const,
          description:
            'Theme to query about (e.g., "build_quality", "noise_level", "price_value")',
        },
        time_window: {
          type: "string" as const,
          description: 'Time window filter (e.g., "2023-06", "2023-W24", "all")',
        },
        window_type: {
          type: "string" as const,
          enum: ["month", "week", "all"],
          description: "Type of time window",
        },
        sort_by: {
          type: "string" as const,
          enum: ["mention_count", "negative_pct", "positive_pct", "mom_delta", "wow_delta"],
          description: "Field to sort results by",
        },
        sort_order: {
          type: "string" as const,
          enum: ["asc", "desc"],
          description: "Sort direction",
        },
        limit: {
          type: "number" as const,
          description: "Maximum number of results to return (default: 20)",
        },
      },
    },
  },
  {
    name: "search_reviews",
    description:
      "Search raw review text for supporting quotes and evidence. Use this to find specific example reviews that illustrate a theme or complaint. Returns review_id, text, and rating.",
    parameters: {
      type: "object" as const,
      properties: {
        query: {
          type: "string" as const,
          description: "Search query — keywords or phrases to find in reviews",
        },
        product_category: {
          type: "string" as const,
          description: "Filter by product category",
        },
        product_id: {
          type: "string" as const,
          description: "Filter by specific product ID",
        },
        limit: {
          type: "number" as const,
          description: "Maximum number of results (default: 5)",
        },
      },
      required: ["query"],
    },
  },
];
