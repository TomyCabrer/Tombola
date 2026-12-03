import { RunCache } from "./cache";
import { DEFAULT_ALLOWED_ORIGINS, createHandler, listen } from "./server";

/**
 * Starts block B's HTTP server.
 *
 *   npm run serve
 *
 * Settings, all optional, from `research/.env` or the environment:
 *   PORT                      8787
 *   HOST                      127.0.0.1 (this machine only)
 *   RESEARCH_ALLOWED_ORIGINS  browser origins allowed to call, comma-separated; default http://localhost:3000
 *   RESEARCH_SERVER_TOKEN     when set, calls must send it as a bearer token
 *   RESEARCH_CACHE            "off" to research every time instead of replaying saved runs
 *   RESEARCH_CACHE_DIR        where runs are saved; default out/cache
 *   RESEARCH_REPLAY_MS        how long the replay of a saved run takes; default 4000
 *   BLOCK_C_URL               block C's endpoint, e.g. http://localhost:3000/api/generate-landing; when set,
 *                             a "build" verdict is handed to it and the result says where the landing page is
 */

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: settings come from the environment.
}

const env = process.env;
const port = Number(env.PORT ?? 8787);
const host = env.HOST ?? "127.0.0.1";
const origins = env.RESEARCH_ALLOWED_ORIGINS?.split(",").map((origin) => origin.trim()).filter(Boolean);
const replayMs = Number(env.RESEARCH_REPLAY_MS);
const cache = env.RESEARCH_CACHE === "off" ? null : new RunCache(env.RESEARCH_CACHE_DIR ?? "out/cache", ["examples"]);

const handler = createHandler({
  cache,
  allowedOrigins: origins && origins.length > 0 ? origins : DEFAULT_ALLOWED_ORIGINS,
  ...(env.RESEARCH_SERVER_TOKEN ? { token: env.RESEARCH_SERVER_TOKEN } : {}),
  ...(Number.isFinite(replayMs) && replayMs >= 0 ? { replayMs } : {}),
  ...(env.BLOCK_C_URL ? { blockCUrl: env.BLOCK_C_URL } : {}),
});

listen(handler, { port, host }).on("listening", () => {
  console.error(`Block B is listening on http://${host}:${port}`);
  console.error(`  POST /research   POST /decide   GET /health`);
  console.error(`  saved runs: ${cache ? cache.size : "off"} | Anthropic key: ${env.ANTHROPIC_API_KEY ? "set" : "MISSING (only saved runs will answer)"}`);
  console.error(`  "build" verdicts: ${env.BLOCK_C_URL ? `handed to block C at ${env.BLOCK_C_URL}` : "returned to the caller (set BLOCK_C_URL to hand them to block C)"}`);
});
