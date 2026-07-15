# Customer Voice Intelligence Agent

An end-to-end multi-agent system designed to turn raw customer reviews into grounded, trend-aware, and actionable answers for Product Managers. 

This project was built to address the **Havells "Customer Voice Intelligence Agent" case study**, processing real-world data from the [Amazon Reviews 2023 dataset (McAuley Lab, UCSD)](https://amazon-reviews-2023.github.io/).

---

## 🏗 Architecture Overview

This project is structured as an `npm` monorepo using TypeScript and Node.js. The architecture strictly separates LLM processing from deterministic math to completely eliminate mathematical hallucinations.

### Workspaces

1. **`@cvia/data`**
   - **Responsibility:** Data sourcing.
   - **Details:** Downloads and streams the `Appliances` category dataset directly from HuggingFace. Validates raw JSONL records using Zod and normalizes them into our internal schema.

2. **`@cvia/pipeline`**
   - **Responsibility:** The core backend, ETL, and Agent processing layer.
   - **Ingestion (`src/ingestion`):** Cleans text and loads it into a high-performance SQLite database (WAL mode enabled).
   - **Taxonomy (`src/taxonomy`):** Maintains a versioned taxonomy of 14 canonical appliance themes (e.g., `build_quality`, `noise_level`). Includes a **Clustering Agent** that embeds and merges newly discovered themes into the canonical taxonomy.
   - **Extraction Agent (`src/extraction`):** Uses **Gemini 2.5 Flash** with strict JSON schemas to extract themes, sentiments, and verbatim supporting quotes. Includes a rigorous programmatic validator that guarantees every quote is an exact substring of the original review text.
   - **Aggregation (`src/aggregation`):** A **pure deterministic TypeScript** engine (No LLMs) that calculates mention counts, sentiment distribution percentages, Wilson confidence intervals, and week-over-week/month-over-month trend deltas. *This is the single source of truth for all numbers.*

3. **`@cvia/qa-agent`**
   - **Responsibility:** The PM-facing Q&A engine.
   - **Details:** Uses **Gemini 2.5 Pro** equipped with function calling (`query_aggregates`, `search_reviews`). It translates natural language questions into database queries. Crucially, it includes a **Post-Generation Verifier** that parses the LLM's draft answer and cross-checks every number, trend, and quote against the actual SQL tool results. If the LLM hallucinates a number, it forces a regeneration.

4. **`@cvia/interface`**
   - **Responsibility:** The interactive command-line interface.
   - **Details:** A beautiful, color-coded REPL where Product Managers can ask questions and see the answer alongside the underlying statistical data and cited review quotes.

5. **`@cvia/eval`** *(Placeholder)*
   - **Responsibility:** The evaluation harness (Precision/Recall, Faithfulness, Abstention).

---

## 🚀 Setup & Installation

### Prerequisites
- **Node.js**: v20 or higher
- **npm**: v9 or higher

### 1. Install Dependencies
Run the following from the root of the project to install all workspace dependencies:
```bash
npm install
```

### 2. Configure Environment Variables
Create or edit the `.env` file in the root directory:
```env
# Required: Your Google Gemini API Key
GEMINI_API_KEY=your_actual_api_key_here

# Configuration
MIN_SAMPLE_SIZE=10
GEMINI_FLASH_MODEL=gemini-2.5-flash
GEMINI_PRO_MODEL=gemini-2.5-pro
EXTRACTION_BATCH_SIZE=5
DB_PATH=./data.sqlite
```

---

## 🛠 Running the Pipeline

Before you can ask questions, you must run the data pipeline to download, ingest, extract, and aggregate the reviews. 

You can run the entire pipeline with a single command:
```bash
npm run pipeline
```

### What happens during the pipeline run?
*(These commands can also be run individually)*

1. `npm run download-data`: Fetches ~500 real reviews from the Amazon Reviews 2023 dataset.
2. `npm run ingest`: Validates and inserts reviews into the SQLite database.
3. `npm run seed-taxonomy`: Initializes the canonical themes.
4. `npm run extract`: Calls Gemini Flash to extract sentiments and exact quotes for every review.
5. `npm run cluster-taxonomy`: Embeds and merges any candidate new themes.
6. `npm run aggregate`: Computes all deterministic math, deltas, and confidence intervals.

---

## 💬 Using the Q&A Interface

Once the pipeline has populated the database, you can start the PM chat interface:

```bash
npm run chat
```

### Example Questions to Ask:
- *"What are the top complaints about Appliances?"*
- *"Is the build quality getting better or worse?"*
- *"Are there any emerging issues we haven't seen before?"*
- *"Show me some reviews complaining about noise level."*

### Understanding the Interface Output:
For every answer, the CLI will output:
1. **Answer**: The synthesized natural language answer.
2. **Underlying Data**: The exact statistical numbers pulled from the aggregation layer.
3. **Example Reviews**: Direct quotes from customers with their `review_id`s.
4. **Verification**: A strict pass/fail status indicating if the verifier successfully validated every claim made by the LLM against the database.

---

## 🛡 How this solves the prompt constraints

1. **Zero Math Hallucination**: The LLM is strictly forbidden from doing math. All percentages and trend deltas are calculated in standard TypeScript (`pipeline/src/aggregation/compute.ts`) and exposed to the LLM via a read-only SQL tool.
2. **Zero Quote Hallucination**: During extraction (`pipeline/src/extraction/validator.ts`), the system enforces `string.includes(quote)`. If the LLM generates a quote that isn't a verbatim substring of the review, the extraction is rejected.
3. **Abstention on Low Data**: If `MIN_SAMPLE_SIZE` is not met, the aggregation layer flags the data, and the LLM is instructed to explicitly state that there is not enough data to answer reliably.
4. **Self-Correction**: The Q&A agent runs a post-generation check (`qa_agent/src/verifier.ts`). If the LLM claims "50%" but the tool result was "45%", the verifier catches it and forces the LLM to rewrite its answer. 