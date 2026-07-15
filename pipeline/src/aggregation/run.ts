/**
 * Aggregation runner — entry point for `pnpm --filter @cvia/pipeline run aggregate`
 */

import { runAggregation } from "./compute.js";

runAggregation().catch(console.error);
