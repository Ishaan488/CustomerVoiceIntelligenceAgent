import { z } from "zod";

/**
 * Schema and type for a raw review record.
 * This is our internal normalized format. The Amazon dataset fields
 * are mapped to this schema during ingestion.
 *
 * Fields:
 * - review_id: unique identifier (Amazon's review ID or generated UUID)
 * - product_id: Amazon ASIN or product identifier
 * - product_category: mapped from Amazon main_category to our categories
 * - rating: 1-5 star rating
 * - review_text: the review body text
 * - review_date: ISO date string (YYYY-MM-DD)
 * - verified_purchase: whether the purchase is verified
 * - source: "amazon_reviews_2023" or "synthetic"
 */
export const RawReviewSchema = z.object({
  review_id: z.string(),
  product_id: z.string(),
  product_category: z.string(),
  rating: z.number().min(1).max(5),
  review_text: z.string().min(1),
  review_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  verified_purchase: z.boolean(),
  source: z.string().default("amazon_reviews_2023"),
});

export type RawReview = z.infer<typeof RawReviewSchema>;

/**
 * Amazon Reviews 2023 raw review format (from JSONL).
 * Reference: https://amazon-reviews-2023.github.io/
 */
export const AmazonReviewSchema = z.object({
  rating: z.number(),
  title: z.string().optional().default(""),
  text: z.string().optional().default(""),
  asin: z.string(),
  parent_asin: z.string().optional().default(""),
  user_id: z.string().optional().default(""),
  timestamp: z.number(), // Unix timestamp in milliseconds
  verified_purchase: z.boolean().optional().default(false),
  helpful_vote: z.number().optional().default(0),
  images: z.array(z.any()).optional().default([]),
});

export type AmazonReview = z.infer<typeof AmazonReviewSchema>;

/**
 * Categories we'll download from the Amazon Reviews 2023 dataset.
 * These map to appliance-like product categories relevant to
 * the Havells case study.
 *
 * Amazon category → our internal category mapping:
 * - Appliances → covers fans, heaters, mixers, air purifiers, etc.
 * - Home_and_Kitchen → additional appliance-like products
 */
export const AMAZON_CATEGORIES = [
  "Appliances",
] as const;

export type AmazonCategory = (typeof AMAZON_CATEGORIES)[number];
