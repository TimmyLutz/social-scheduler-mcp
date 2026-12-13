#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { config } from "./config.js";
import { startHttp } from "./http.js";
import { Scheduler } from "./scheduler.js";
import { createServer } from "./server.js";
import { JobStore } from "./store.js";

async function main() {
  const store = new JobStore(config.dataDir);
  const scheduler = new Scheduler(store);
  if (config.schedulerEnabled) scheduler.start();

  if (config.transport === "http") {
    await startHttp(store, scheduler);
  } else {
    const server = createServer(store, scheduler);
    await server.connect(new StdioServerTransport());
    console.error("[stdio] social-scheduler-mcp bereit");
  }

  const shutdown = () => {
    scheduler.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
