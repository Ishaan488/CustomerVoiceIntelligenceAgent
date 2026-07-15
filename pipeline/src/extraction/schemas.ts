/**
 * Extraction schemas — Section 3.3
 *
 * Zod schemas for the structured output of the extraction agent.
 * These define what the LLM must return for each review, and the
 * Gemini responseSchema is derived from these definitions.
 *
 * IMPORTANT: The Zod schema and the Gemini responseSchema MUST match.
 * If you change one, update the other. They are kept in lockstep manually.
 */

import { z } from "zod";

/**
 * A single theme extraction from a review.
 */
export const ThemeExtractionSchema = z.object({
  /** Must match a taxonomy theme OR be flagged with is_canonical = false */
  theme: z.string().describe("Theme identifier (snake_case). Must match a known taxonomy theme, or be a new candidate theme."),

  /** Whether this matches a canonical taxonomy theme */
  is_canonical: z.boolean().describe("true if the theme matches a canonical taxonomy theme, false if it's a new candidate theme"),

  /** Sentiment of this theme in the review */
  aspect_sentiment: z.enum(["positive", "negative", "neutral", "mixed"]).describe("Sentiment towards this theme: positive, negative, neutral, or mixed"),

  /**
   * MUST be a verbatim substring from the review text.
   * This is validated programmatically — if it's not found
   * in the source text, the extraction is rejected and retried.
   */
  supporting_quote: z.string().describe("A verbatim substring from the review text that supports this extraction. Must be an exact copy-paste from the review."),

  /** Confidence in this extraction (0-1) */
  confidence: z.number().min(0).max(1).describe("Confidence score for this extraction, from 0 (low) to 1 (high)"),
});

export type ThemeExtraction = z.infer<typeof ThemeExtractionSchema>;

/**
 * The full extraction result for a single review.
 */
export const ReviewExtractionSchema = z.object({
  themes: z.array(ThemeExtractionSchema).describe("List of theme extractions from this review"),
});

export type ReviewExtraction = z.infer<typeof ReviewExtractionSchema>;

/**
 * Gemini responseSchema equivalent of ReviewExtractionSchema.
 * Used with responseMimeType: "application/json" for controlled generation.
 *
 * NOTE: Keep this in sync with the Zod schema above.
 */
export const GEMINI_EXTRACTION_SCHEMA = {
  type: "object" as const,
  properties: {
    themes: {
      type: "array" as const,
      items: {
        type: "object" as const,
        properties: {
          theme: {
            type: "string" as const,
            description:
              "Theme identifier (snake_case). Must match a known taxonomy theme, or be a new candidate theme.",
          },
          is_canonical: {
            type: "boolean" as const,
            description:
              "true if the theme matches a canonical taxonomy theme, false if it's a new candidate theme",
          },
          aspect_sentiment: {
            type: "string" as const,
            enum: ["positive", "negative", "neutral", "mixed"],
            description: "Sentiment towards this theme",
          },
          supporting_quote: {
            type: "string" as const,
            description:
              "A verbatim substring from the review text. Must be an exact copy-paste.",
          },
          confidence: {
            type: "number" as const,
            description: "Confidence score 0-1",
          },
        },
        required: [
          "theme",
          "is_canonical",
          "aspect_sentiment",
          "supporting_quote",
          "confidence",
        ],
      },
    },
  },
  required: ["themes"],
};
