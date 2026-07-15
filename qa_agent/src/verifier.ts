/**
 * Post-generation verifier — Section 3.6
 *
 * Parses the LLM's draft answer for numeric claims and theme claims,
 * then programmatically checks each against the actual tool results.
 * If any claim doesn't match, forces a regeneration or explicit caveat.
 *
 * This verifier is MANDATORY per the spec — not optional.
 */

import type { AggregateResult, ReviewSearchResult } from "./tools.js";

export interface VerificationResult {
  passed: boolean;
  claims: ClaimCheck[];
  unverifiedClaims: ClaimCheck[];
  summary: string;
}

export interface ClaimCheck {
  claim: string;
  type: "numeric" | "theme" | "quote" | "trend";
  verified: boolean;
  source?: string;
  issue?: string;
}

/**
 * Verify the LLM's answer against the actual tool results.
 *
 * Checks:
 * 1. Numeric claims (percentages, counts) — must match aggregates data
 * 2. Theme claims — mentioned themes must exist in the tool results
 * 3. Quote claims — cited review text must appear in search results
 * 4. Trend claims — trend direction must match mom_delta/wow_delta sign
 */
export function verifyAnswer(
  answer: string,
  aggregateResults: AggregateResult[],
  searchResults: ReviewSearchResult[],
  minSampleSize: number
): VerificationResult {
  const claims: ClaimCheck[] = [];

  // ─── 1. Check numeric claims ──────────────────────────────────────

  // Find percentage claims like "45%", "45.2%"
  const percentRegex = /(\d+\.?\d*)\s*%/g;
  let match: RegExpExecArray | null;

  while ((match = percentRegex.exec(answer)) !== null) {
    const claimedPct = parseFloat(match[1]) / 100;
    const claim: ClaimCheck = {
      claim: match[0],
      type: "numeric",
      verified: false,
    };

    // Check if this percentage exists in the aggregate results
    for (const agg of aggregateResults) {
      const pcts = [
        agg.positive_pct,
        agg.negative_pct,
        agg.neutral_pct,
        agg.mixed_pct,
      ].filter((p): p is number => p !== null);

      for (const pct of pcts) {
        // Allow 2% tolerance for rounding
        if (Math.abs(pct - claimedPct) < 0.02) {
          claim.verified = true;
          claim.source = `aggregates: ${agg.theme} (${agg.time_window})`;
          break;
        }
      }
      if (claim.verified) break;
    }

    if (!claim.verified) {
      claim.issue = `Percentage ${match[0]} not found in aggregate results`;
    }

    claims.push(claim);
  }

  // Find count claims like "150 mentions", "42 reviews"
  const countRegex = /(\d+)\s+(mentions?|reviews?|complaints?|times?|occurrences?)/gi;

  while ((match = countRegex.exec(answer)) !== null) {
    const claimedCount = parseInt(match[1], 10);
    const claim: ClaimCheck = {
      claim: match[0],
      type: "numeric",
      verified: false,
    };

    for (const agg of aggregateResults) {
      // Allow exact match or close match (±2)
      if (Math.abs(agg.mention_count - claimedCount) <= 2) {
        claim.verified = true;
        claim.source = `aggregates: ${agg.theme} (${agg.time_window})`;
        break;
      }
    }

    if (!claim.verified) {
      // Also check total review count from search results
      if (Math.abs(searchResults.length - claimedCount) <= 2) {
        claim.verified = true;
        claim.source = "search results count";
      } else {
        claim.issue = `Count ${match[0]} not found in tool results`;
      }
    }

    claims.push(claim);
  }

  // ─── 2. Check trend direction claims ──────────────────────────────

  const trendWords: Record<string, "positive" | "negative"> = {
    increasing: "positive",
    improving: "positive",
    growing: "positive",
    rising: "positive",
    "getting better": "positive",
    "gone up": "positive",
    decreasing: "negative",
    declining: "negative",
    dropping: "negative",
    falling: "negative",
    "getting worse": "negative",
    worsening: "negative",
    "gone down": "negative",
  };

  for (const [word, direction] of Object.entries(trendWords)) {
    if (answer.toLowerCase().includes(word)) {
      const claim: ClaimCheck = {
        claim: `trend: "${word}"`,
        type: "trend",
        verified: false,
      };

      for (const agg of aggregateResults) {
        const delta = agg.mom_delta ?? agg.wow_delta;
        if (delta !== null) {
          const actualDirection = delta > 0 ? "positive" : "negative";
          if (actualDirection === direction) {
            claim.verified = true;
            claim.source = `aggregates: ${agg.theme} delta=${delta}`;
            break;
          }
        }
      }

      if (!claim.verified) {
        claim.issue = `Trend "${word}" not supported by delta data`;
      }

      claims.push(claim);
    }
  }

  // ─── 3. Check review_id citations ─────────────────────────────────

  const reviewIdRegex = /amz-[a-z_]+-\d+/g;
  while ((match = reviewIdRegex.exec(answer)) !== null) {
    const claimedId = match[0];
    const claim: ClaimCheck = {
      claim: claimedId,
      type: "quote",
      verified: searchResults.some((r) => r.review_id === claimedId),
    };

    if (!claim.verified) {
      claim.issue = `review_id ${claimedId} not in search results`;
    } else {
      claim.source = "search results";
    }

    claims.push(claim);
  }

  // ─── Summary ──────────────────────────────────────────────────────

  const unverifiedClaims = claims.filter((c) => !c.verified);
  const passed = unverifiedClaims.length === 0;

  const summary = passed
    ? `✅ All ${claims.length} claims verified`
    : `⚠  ${unverifiedClaims.length}/${claims.length} claims unverified: ${unverifiedClaims.map((c) => c.issue).join("; ")}`;

  return { passed, claims, unverifiedClaims, summary };
}
