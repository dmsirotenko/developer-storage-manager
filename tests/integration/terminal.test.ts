import { stripVTControlCharacters as strip } from "node:util";
import { expect, it } from "vitest";
import { type IO, main } from "../../src/commands/index.js";
import { terminal } from "../../src/reporters/terminal.js";
import type { Candidate } from "../../src/types/index.js";
import { fake, fixture } from "../fixtures/host.js";

function candidate(label: string, gb: number, overrides: Partial<Candidate> = {}): Candidate {
  return {
    id: `dart-${label.padEnd(24, "0")}`,
    providerId: "dart",
    volumeId: "internal",
    path: `/Users/test/${label}`,
    label,
    category: "development",
    allocatedBytes: gb * 1e9,
    logicalBytes: gb * 1e9,
    estimatedReclaimableBytes: gb * 1e9,
    measurementSource: "fixture",
    measurementStatus: "complete",
    confidence: "medium",
    risk: "safe",
    readiness: "ready",
    reason: "Generated cache",
    consequences: ["Rebuild on next launch"],
    preconditions: ["Close the editor"],
    fingerprint: "fixture",
    ...overrides,
  };
}

it("uses distinct colors for risks and status, with identical readable labels in plain text", async () => {
  const { disks } = await fixture();
  const items = [
    candidate("safe", 2),
    candidate("version", 5, { risk: "review" }),
    candidate("busy", 9, { readiness: "blocked", estimatedReclaimableBytes: null }),
    candidate("state", 18, {
      risk: "protected",
      readiness: "blocked",
      estimatedReclaimableBytes: null,
    }),
  ];
  const output = terminal(true, false).scan(disks, items, [], "verbose");
  expect(output).toContain("\x1b[32mSAFE");
  expect(output).toContain("\x1b[33mREVIEW");
  expect(output).toContain("\x1b[31mBLOCKED");
  expect(output).toContain("\x1b[90mPROTECTED");
  expect(strip(output)).toBe(terminal(false, false).scan(disks, items, [], "verbose"));
  expect(strip(output)).toMatch(/dart\s+2.00 GB\s+5.00 GB\s+2\s+1\s+1/);
});
it("ranks ready actions, summarizes the rest and never shortens a cleanup plan", async () => {
  const { disks } = await fixture();
  const ready = Array.from({ length: 7 }, (_, i) => candidate(`cache-${i}`, i + 1));
  const items = [
    ...ready,
    candidate("unknown", 12, { risk: "review", estimatedReclaimableBytes: null }),
    candidate("backup", 99, {
      risk: "protected",
      readiness: "blocked",
      estimatedReclaimableBytes: null,
    }),
  ];
  const p = terminal(false, false);
  const summary = p.scan(disks, items, [], "summary");
  expect(summary).toContain("28.00 GB");
  expect(summary).toContain("1 unknown REVIEW estimate");
  expect(summary).not.toContain("cache-");
  const compact = p.scan(disks, items, [], "standard");
  expect(compact.indexOf("cache-6")).toBeLessThan(compact.indexOf("cache-5"));
  expect(compact).not.toContain("cache-0");
  expect(compact).not.toContain("backup");
  expect(compact).toContain("3 more findings");
  const all = p.scan(disks, items, [], "verbose");
  for (const item of items) {
    expect(all).toContain(item.id);
    expect(all).toContain(item.path);
  }
  const preview = p.candidates(ready, disks);
  for (const item of ready) expect(preview).toContain(item.path);
  expect(preview.indexOf("cache-0")).toBeLessThan(preview.indexOf("cache-6"));
  expect(preview).toContain("Rebuild on next launch");
  expect(preview).toContain("Close the editor");
});
it("escapes terminal controls from labels, paths and volume metadata", async () => {
  const { disks } = await fixture();
  const untrusted = "\x1b[2J\nspoof";
  for (const v of disks.volumes) v.mount = untrusted;
  const output = terminal(true, false, 60).scan(
    disks,
    [candidate("cache", 5, { path: untrusted, label: untrusted, reason: untrusted })],
    [],
    "verbose",
  );
  expect(output).not.toContain("\x1b[2J");
  expect(strip(output)).not.toContain("\nspoof");
  expect(strip(output)).toContain("\\u001b[2J\\nspoof");
});
it("keeps warnings and action results readable with color and narrow output", () => {
  const p = terminal(true, true, 50);
  const history = p.history([
    {
      schemaVersion: 1,
      planId: "example",
      timestamp: "2026-01-01T00:00:00.000Z",
      cancelled: false,
      actions: [
        { id: "first", changed: true, status: "success", estimatedBytes: 1 },
        {
          id: "second",
          changed: false,
          status: "failed",
          estimatedBytes: null,
          error: "Action failed",
        },
      ],
      metrics: [
        {
          containerId: "internal",
          beforeAvailableBytes: 0,
          afterAvailableBytes: 1024,
          observedDeltaBytes: 1024,
        },
      ],
    },
  ]);
  expect(history).toContain("\x1b[32mSUCCESS");
  expect(history).toContain("\x1b[31mFAILED");
  expect(strip(history)).toContain("+1.00 KiB");
  expect(p.warning("Limited coverage")).toContain("\x1b[33m");
});
async function run(args: string[], env: Record<string, string> = {}, io: Partial<IO> = {}) {
  const { host, write } = await fixture();
  await write(".dartServer/.analysis-driver/test");
  host.env = env;
  let out = "",
    err = "";
  const exit = await main(args, host, [fake], {
    platform: "darwin",
    tty: true,
    out: (s) => {
      out += s;
    },
    err: (s) => {
      err += s;
    },
    ...io,
  });
  return { exit, out, err };
}
it("styles output according to stdout independently of interactive permission", async () => {
  const colored = await run(["scan"], {}, { tty: false, stdoutTTY: true });
  expect(colored.out).toContain("\x1b[32m");
  expect(
    (await run(["clean", "--safe", "--apply"], {}, { tty: false, stdoutTTY: true })).exit,
  ).toBe(2);
  const pipe = await run(["scan"], {}, { tty: false });
  expect(pipe.out).not.toContain("\x1b");
  const forced = await run(["scan", "--color"], { NO_COLOR: "1" }, { tty: false });
  expect(forced.out).toContain("\x1b[32m");
  for (const plain of [
    await run(["scan"], { NO_COLOR: "1" }),
    await run(["scan", "--no-color"]),
    await run(["scan"], { TERM: "dumb" }),
    await run(["scan", "--no-color", "--color"]),
  ]) {
    expect(plain.exit).toBe(0);
    expect(plain.out).not.toContain("\x1b");
  }
});
it("keeps the complete JSON contract for every display style", async () => {
  for (const args of [[], ["--summary"], ["--verbose"]]) {
    const { out, err, exit } = await run(["scan", "--json", "--color", ...args]);
    expect(exit).toBe(0);
    expect(out + err).not.toContain("\x1b");
    expect(JSON.parse(out).result.candidates).toMatchObject([
      { label: "Cache", risk: "safe", readiness: "ready" },
    ]);
  }
  expect((await run(["scan", "--summary", "--verbose"])).exit).toBe(2);
});
