import "dotenv/config";
import { runStandaloneLoop } from "../api/bzcoyn/engine";

runStandaloneLoop().catch((err) => {
  console.error("[BZCOYN worker] failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});
