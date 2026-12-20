#!/usr/bin/env node
import { main } from "./commands/index.js";
import { liveHost } from "./core/process.js";
import { registry } from "./core/registry.js";

if (process.argv.includes("--no-color")) process.env.NO_COLOR = "1";
const controller = new AbortController();
process.on("SIGINT", () => controller.abort());
process.exitCode = await main(process.argv.slice(2), liveHost(controller.signal), registry, {
  platform: process.platform,
  tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  stdoutTTY: Boolean(process.stdout.isTTY),
  stderrTTY: Boolean(process.stderr.isTTY),
  columns: process.stdout.columns,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
});
