/**
 * Extraction runner — entry point for `pnpm --filter @cvia/pipeline run extract`
 */

import { runExtraction } from "./agent.js";

runExtraction().catch(console.error);
