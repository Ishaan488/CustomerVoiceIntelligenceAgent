# Build Prompt: Customer Voice Intelligence Agent (Havells Case)

You are building a production-shaped, multi-agent system that turns raw appliance
customer reviews into grounded, trend-aware, PM-facing answers. Read this entire
spec before writing any code. Do not skip steps. Do not invent data, numbers, or
review content at any point. If something is ambiguous, make the most reasonable
engineering decision, state the assumption in a comment/README, and proceed —
do not stall waiting for clarification.

## 0. Non-negotiable ground rules (apply to every component you write)

1. **No claim without a source.** Any sentiment %, count, trend, or theme
   statement the system ever outputs must be traceable to specific `review_id`s
   stored in the data layer. Never let an LLM generate a number from its own
   "sense" of the text — numbers come only from deterministic aggregation code
   querying stored structured data.
2. **Abstain when data is thin.** If a query has fewer than a configurable
   `MIN_SAMPLE_SIZE` (default 10) matching reviews, the system must say so
   explicitly ("not enough data to assess this reliably") instead of reporting
   a percentage or trend.
3. **Separate what LLMs do from what code does.** LLMs extract structure and
   write natural-language answers. Counting, aggregating, computing trends,
   and statistical confidence are done in plain deterministic TypeScript code
   (SQL queries via a typed query builder, or explicit array/reduce logic),
   never by an LLM "eyeballing" numbers from context.
4. **Every LLM call is logged with input, output, and a schema-validated
   structure.** Failed schema validation = retry or route to a
   low-confidence/human-review queue, never silently accepted.
5. **Build for one product category first, but design every data model and
   agent so it generalizes to the full catalogue without rearchitecting.**

## 1. Tech stack (use exactly this unless you hit a hard blocker — explain if so)

- **Language/runtime**: TypeScript end-to-end, Node.js 20+ (no Python anywhere
  in the pipeline)
- **LLM**: Google Gemini API via the official `@google/genai` SDK — use
  Gemini's structured output mode (`responseSchema` / function calling /
  controlled generation) for every extraction and tool-use call, never
  free-text parsing. Use a fast/cheap model (e.g. `gemini-2.5-flash` or
  equivalent current flash-tier model) for the high-volume per-review
  extraction step, and a stronger model (e.g. `gemini-2.5-pro` or equivalent)
  for the Q&A/reasoning agent. Confirm current model names against Google's
  docs at build time rather than assuming.
- **Storage**: SQLite via `better-sqlite3` (or `drizzle-orm`/`kysely` on top
  of it) for structured tables — swap-in-ready for Postgres later — plus a
  local vector store for semantic search over raw review text. Use a
  TypeScript-native option such as `vectra` (local, file-based) or a hosted
  option like a Postgres+pgvector instance if you prefer not to run a second
  local store; do not reach for a Python-only vector DB.
- **Orchestration**: plain TypeScript classes/functions per agent — do NOT
  use a heavy agent framework; keep the pipeline transparent, typed, and
  debuggable. Structure the codebase as a small monorepo (npm/pnpm workspaces)
  with clear package boundaries per component in Section 3.
- **Data validation**: Zod for every LLM output schema — define the Zod
  schema first, derive the Gemini `responseSchema` from it (or keep them in
  lockstep manually with a comment noting they must match), and parse every
  LLM response through `.parse()`/`.safeParse()` before it touches storage.
- **Frontend/interface**: a simple CLI (Node script with `readline`/
  `commander`) or a minimal Next.js app for the PM Q&A interface —
  functionality over polish. Pick Next.js if you want a shared TypeScript
  type layer between backend and UI; pick CLI if you want to move faster.

**Gemini-specific implementation notes:**
- Use Gemini's controlled generation (`responseSchema` with
  `responseMimeType: "application/json"`) for the extraction agent so output
  is JSON by construction, not regex-parsed from prose.
- For the Q&A agent's tool-use step (querying `aggregates` / searching the
  vector store), use Gemini function calling — define the aggregation query
  and semantic search as callable functions/tools with typed parameters, and
  let Gemini decide which to call rather than hand-parsing the question
  yourself with string matching.
- Gemini has a large context window — do not use that as an excuse to skip
  the aggregation layer and "just stuff all reviews into the prompt." The
  grounding requirement in Section 0 still applies: numbers must come from
  deterministic queries, not from the model reading a pile of reviews in
  context.
- Rate limits and cost differ from Anthropic's API — batch the extraction
  agent's calls (Section 3.3) and add basic retry/backoff handling, since
  you'll be making one call per review across hundreds of reviews.

## 2. Dataset

Use a real open dataset if available (e.g. Amazon appliance reviews subset,
Flipkart product reviews scrape, or Kaggle "consumer electronics reviews").
If none fit well, generate a realistic synthetic dataset yourself with:
- 4–6 Havells-like product categories (fans, water heaters, mixer grinders,
  air purifiers, lighting)
- 300–500 reviews per category, spread across an 18-month date range with
  DELIBERATE trend patterns injected (e.g., a spike in "noise" complaints
  after a synthetic "design change" date) so trend detection is testable
- Fields: review_id, product_id, product_category, rating (1–5), review_text,
  review_date, (optional) verified_purchase flag
- Include noisy/realistic text: typos, mixed sentiment in one review, sarcasm,
  non-English words/code-mixing (Hinglish) if plausible for this domain
Document exactly how you built or sourced this dataset in the README — do not
present synthetic data as if it were real.

## 3. Architecture — build these components in this order

### 3.1 Ingestion & normalization (plain code)
Load raw reviews → validate/clean → write to `reviews` table
(review_id, product_id, category, rating, text, date, source).

### 3.2 Taxonomy store (plain code + seed data)
A versioned table of canonical themes per category (e.g., for fans: motor_noise,
build_quality, remote_control, air_delivery, price_value, after_sales_service,
packaging_delivery). Seed with ~8–12 themes per category. This is NOT static
forever — Section 3.4 updates it.

### 3.3 Extraction agent (LLM, structured output, batched)
For each review, call the LLM once with a strict JSON schema requiring:
- a list of {theme (must match taxonomy OR be flagged as "candidate_new_theme"),
  aspect_sentiment (positive/negative/neutral/mixed), supporting_quote
  (verbatim substring from the review — validate programmatically that this
  substring actually exists in review_text, reject/retry if not),
  confidence (0–1)}
Reject and retry (max 2 retries) on schema validation failure. Log failures.
Write results to an `extractions` table keyed by review_id.
This is your grounding backbone — do not let this step be lossy or free-text.

### 3.4 Taxonomy/theme clustering agent (runs periodically, semi-automated)
Collect all `candidate_new_theme` tags, embed them, cluster, and either merge
into existing taxonomy entries (semantic near-duplicates) or propose a new
canonical theme (requires the new theme to appear across a minimum number of
distinct reviews before being promoted — no new theme from 1–2 mentions).
Version the taxonomy table so historical trend comparisons stay valid across
taxonomy changes.

### 3.5 Aggregation layer (plain deterministic TypeScript — SQL/array logic, NOT an LLM)
Compute, per product/category/theme/time-window:
- mention counts, sentiment distribution %, week-over-week and
  month-over-month trend deltas
- statistical confidence flag based on sample size (define and apply a simple
  rule, e.g. Wilson interval or a minimum-N threshold — document your choice)
- emerging-issue flag: candidate_new_theme clusters crossing a mention
  threshold within a rolling window
Store outputs in an `aggregates` table that the Q&A agent will query — this
table is the single source of truth for any number in a final answer.

### 3.6 Q&A agent (LLM + tool use, RAG for evidence)
Given a PM's natural-language question:
- Route/parse the question into one or more tool calls: (a) a query against
  `aggregates` for any statistic/trend, (b) a semantic search against the
  vector store of raw reviews for supporting quotes/examples
- The LLM must NOT answer using its own knowledge of the numbers — it is only
  allowed to state figures that came back from the `aggregates` query tool
  result, and must cite review_ids/quotes returned by the retrieval tool for
  qualitative claims
- If a required tool query returns below MIN_SAMPLE_SIZE or empty, the LLM
  must say so instead of approximating
- Build a **post-generation verifier**: parse the LLM's draft answer for any
  numeric claims and theme claims, programmatically check each against the
  actual tool results, and force a regeneration (or an explicit caveat) if
  any claim doesn't match. This verifier is mandatory, not optional.

### 3.7 Root-cause correlation hook (lightweight, optional stretch)
If a theme spike is detected, check if it aligns with a known event date
(e.g. product launch/update date, if you include such metadata) and surface
that correlation in the answer as a hypothesis, clearly labeled as
correlational, not causal.

## 4. Interface

Build a simple CLI or Next.js chat interface where a PM types a question and
gets: the answer text (with inline review_id citations), the underlying
aggregate numbers used, and 2–3 example review quotes as evidence. Also
support at least these query types explicitly — test each one:
- "What are the top complaints about [product] this month?"
- "Is [theme] getting better or worse over the last 3 months?"
- "Compare [theme] across [product A] and [product B]"
- "What's a new/emerging issue we haven't seen before?"
- A query on a low-volume product/theme where it should correctly abstain

## 5. Evaluation harness (build this — do not skip)

1. **Extraction quality**: hand-label 50–100 reviews yourself for theme +
   sentiment; report precision/recall/F1 of the extraction agent against your
   labels.
2. **Faithfulness score**: for a test set of 15–20 PM questions, manually
   verify what fraction of claims/numbers in the final answer are actually
   backed by the aggregates/retrieval tool outputs. Report this %.
3. **Abstention accuracy**: construct test questions where the correct answer
   is "not enough data" (very low-volume theme/product) and verify the system
   actually abstains instead of fabricating a trend.
4. **Trend detection correctness**: since you injected known synthetic trend
   patterns into the dataset (Section 2), verify the aggregation layer
   correctly detects the direction/timing of those injected trends.
Write all four results into an EVAL.md with numbers, not just descriptions.

## 6. Deliverables

- `/data` — dataset + generation/sourcing script + README describing provenance
- `/pipeline` — ingestion, extraction agent, taxonomy agent, aggregation layer
  (clearly separated modules, each independently runnable/testable)
- `/qa_agent` — Q&A agent + verifier
- `/interface` — CLI or Next.js app
- `/eval` — eval scripts + EVAL.md with results
- `README.md` — architecture diagram (ASCII is fine), setup instructions, and
  a short section titled "What changes at full-catalogue scale" explaining
  the scaling considerations (cost of extraction at scale, taxonomy
  governance across categories, storage growth, etc.)

## 7. Explicit anti-hallucination checklist — self-verify against this before
declaring the build done

- [ ] Every number the Q&A agent outputs can be traced to a row in `aggregates`
- [ ] Every quote the Q&A agent outputs is a verbatim substring of a real
      review_text in the database
- [ ] The extraction agent's supporting_quote field is programmatically
      validated against source text, not trusted blindly
- [ ] Low-sample-size queries produce explicit abstention, tested and shown
      in EVAL.md
- [ ] No hardcoded/fake numbers anywhere in the interface layer as
      placeholders that could be mistaken for real output
- [ ] The verifier step actually blocks/regenerates on mismatched claims —
      demonstrate this with at least one logged example in EVAL.md

Build incrementally: get 3.1–3.3 working and inspect real extraction output
before writing 3.5 onward. Do not write the Q&A agent before the aggregation
layer is verified correct on real data.
