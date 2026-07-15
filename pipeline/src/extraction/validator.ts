/**
 * Extraction validator — Section 3.3
 *
 * Validates extraction results AFTER LLM output is parsed.
 * Key validation: supporting_quote MUST be a verbatim substring
 * of the original review_text. This is the anti-hallucination
 * backbone per Section 0, Rule 1.
 */

import type { ThemeExtraction, ReviewExtraction } from "./schemas.js";

export interface ValidationResult {
  valid: boolean;
  validThemes: ThemeExtraction[];
  invalidThemes: { theme: ThemeExtraction; reason: string }[];
}

/**
 * Validate that each supporting_quote is a verbatim substring
 * of the review text. Also validates theme format.
 *
 * Returns only the valid themes — invalid ones are logged and rejected.
 * If ALL themes are invalid, the caller should retry the LLM call.
 */
export function validateExtraction(
  extraction: ReviewExtraction,
  reviewText: string,
  canonicalThemes: string[]
): ValidationResult {
  const validThemes: ThemeExtraction[] = [];
  const invalidThemes: { theme: ThemeExtraction; reason: string }[] = [];

  for (const theme of extraction.themes) {
    const reasons: string[] = [];

    // 1. Validate supporting_quote is a verbatim substring
    // Use case-insensitive matching to handle minor case differences
    // but the quote must be a real substring
    if (!theme.supporting_quote || theme.supporting_quote.trim().length === 0) {
      reasons.push("supporting_quote is empty");
    } else {
      const quoteNormalized = theme.supporting_quote.trim().toLowerCase();
      const textNormalized = reviewText.toLowerCase();

      if (!textNormalized.includes(quoteNormalized)) {
        reasons.push(
          `supporting_quote "${theme.supporting_quote.substring(0, 50)}..." not found in review text`
        );
      }
    }

    // 2. Validate theme name format (snake_case)
    if (!/^[a-z][a-z0-9_]*$/.test(theme.theme)) {
      reasons.push(`theme "${theme.theme}" is not valid snake_case`);
    }

    // 3. Validate is_canonical matches actual taxonomy
    if (theme.is_canonical && !canonicalThemes.includes(theme.theme)) {
      // LLM said it's canonical but it's not in our taxonomy — fix it
      theme.is_canonical = false;
    }

    // 4. Validate confidence range
    if (theme.confidence < 0 || theme.confidence > 1) {
      reasons.push(`confidence ${theme.confidence} out of range [0, 1]`);
    }

    // 5. Validate sentiment value
    const validSentiments = ["positive", "negative", "neutral", "mixed"];
    if (!validSentiments.includes(theme.aspect_sentiment)) {
      reasons.push(`invalid sentiment: "${theme.aspect_sentiment}"`);
    }

    if (reasons.length > 0) {
      invalidThemes.push({ theme, reason: reasons.join("; ") });
    } else {
      validThemes.push(theme);
    }
  }

  return {
    valid: invalidThemes.length === 0,
    validThemes,
    invalidThemes,
  };
}
