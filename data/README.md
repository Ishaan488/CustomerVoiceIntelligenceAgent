# Data — Amazon Reviews 2023 (Appliances)

## Dataset Provenance

This project uses **real review data** from the **Amazon Reviews 2023** dataset
published by the McAuley Lab at UC San Diego.

| Property          | Value                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------- |
| **Source**        | [McAuley-Lab/Amazon-Reviews-2023](https://huggingface.co/datasets/McAuley-Lab/Amazon-Reviews-2023) |
| **Project page**  | https://amazon-reviews-2023.github.io/                                                      |
| **Citation**      | Hou et al., "Bridging Language and Items for Retrieval and Recommendation", arXiv:2403.03952, 2024 |
| **Categories used** | Appliances                                                                                |
| **Sample size**   | ~500 reviews (configurable via `MAX_REVIEWS_PER_CATEGORY` in `download-amazon.ts`)         |
| **Filtering**     | Only reviews with ≥30 characters of text are included (many Amazon reviews are rating-only) |
| **Date range**    | Varies — dataset covers reviews up to September 2023                                        |

## How the Data Was Sourced

The download script (`src/download-amazon.ts`) performs these steps:

1. Downloads the `Appliances.jsonl.gz` file from the McAuley Lab data repository
2. Streams and decompresses the JSONL file line by line
3. Parses each review against the `AmazonReviewSchema` (Zod validation)
4. Filters out reviews with text shorter than 30 characters
5. Normalizes to our internal `RawReview` format
6. Saves to `output/reviews.json` with accompanying `output/dataset-stats.json`

## Running

```bash
# From the repo root:
pnpm --filter @cvia/data run download

# Or via the workspace shortcut:
pnpm run generate-data
```

## Output Files

- `output/reviews.json` — Array of normalized review objects
- `output/dataset-stats.json` — Download metadata, date ranges, rating distribution

## Internal Review Format

```typescript
interface RawReview {
  review_id: string;         // "amz-appliances-1", "amz-appliances-2", ...
  product_id: string;        // Amazon ASIN (parent_asin preferred)
  product_category: string;  // "Appliances"
  rating: number;            // 1-5
  review_text: string;       // Review body text
  review_date: string;       // "YYYY-MM-DD"
  verified_purchase: boolean;
  source: string;            // "amazon_reviews_2023"
}
```

## Note on Trend Detection

Since we use real data (not synthetic), the trends detected by the system will
reflect actual patterns in Amazon appliance reviews. The evaluation harness
(Section 5) will analyze whatever trends emerge naturally from the data rather
than verifying against pre-injected patterns. This is documented in the eval
methodology.
