import { serve } from "@hono/node-server";
import { loadConfig, portFromEnv } from "./config.js";
import { createApp } from "./app.js";
import { resolveAsset } from "./asset.js";
import { LlmClient } from "./llm.js";
import { RefreshRunner } from "./refresher.js";
import { SnapshotStore } from "./snapshot.js";
import { DoubaoClient } from "./source/doubao.js";
import { FtshareClient } from "./source/ftshare.js";

const config = loadConfig();
const port = portFromEnv();
const store = new SnapshotStore(config.retainMinute);
const ftshare = new FtshareClient(config);
const doubao = new DoubaoClient(config);
const llm = new LlmClient(config);
const runner = new RefreshRunner(config, store, { ftshare, doubao, llm });
const app = createApp({
  config,
  store,
  runner,
  ftshare,
  llm,
  doubao,
  asset: () => resolveAsset(),
});

serve({ fetch: app.fetch, hostname: "0.0.0.0", port }, () => {
  console.log(`监听 0.0.0.0:${port}`);
  void runner.runInitial().then(() => {
    runner.schedule();
  }).catch((cause: unknown) => {
    const message = cause instanceof Error ? cause.message : String(cause);
    console.error(message);
    process.exit(1);
  });
});
