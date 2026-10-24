import { config } from "./config.js";
import { App, Sidecar } from "./services.js";
import { Workflow } from "./workflow.js";
import { Postgres, RedisStore } from "./storage.js";
import { Cache } from "./cache.js";
import { Pipeline } from "./pipeline.js";
import { Metrics } from "./metrics.js";
import { server, type Handler } from "./http.js";
import { tool } from "./tools.js";
async function main() {
  // Construct the selected service role or run a one-shot utility command.
  const name = (process.argv[2] ?? "app").replace(/^\//, "");
  if (!["app", "sidecar", "workflow"].includes(name)) {
    await tool(name, process.argv.slice(3));
    return;
  }
  const c = config(name === "app" ? 18081 : name === "sidecar" ? 8081 : 8082),
    m = new Metrics();
  let handler: Handler;
  let close: () => Promise<void>;
  if (name === "app") {
    const db = new Postgres(c);
    await db.ping();
    const app = new App(c, db, m);
    handler = app.handler;
    close = () => app.close();
  } else if (name === "sidecar") {
    const redis = new RedisStore(c);
    await redis.ready();
    const cache = new Cache(c, redis, m),
      pipeline = new Pipeline(c, cache, m),
      sidecar = new Sidecar(c, cache, pipeline, m);
    handler = sidecar.handler;
    close = async () => {
      await pipeline.close();
      await redis.close();
    };
  } else {
    handler = new Workflow(c, m).handler;
    close = async () => {};
  }
  const http = server(handler);
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(c.port, "0.0.0.0", resolve);
  });
  console.log("listening", name, c.port, c.mode);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    const hard = setTimeout(() => {
      console.error("shutdown deadline exceeded");
      process.exit(1);
    }, c.shutdownMs + 3000);
    const force = setTimeout(() => http.closeAllConnections(), c.shutdownMs);
    await new Promise<void>((r) => http.close(() => r()));
    clearTimeout(force);
    await close();
    clearTimeout(hard);
  };
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
