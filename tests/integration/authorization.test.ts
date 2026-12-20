import * as fs from "node:fs/promises";
import { confirm, multiselect } from "@clack/prompts";
import { expect, it, vi } from "vitest";
import { main } from "../../src/commands/index.js";
import { execute } from "../../src/core/cleaner.js";
import { select } from "../../src/core/planner.js";
import { scan } from "../../src/core/scanner.js";
import type { Provider } from "../../src/types/index.js";
import { fake, fixture } from "../fixtures/host.js";

vi.mock("@clack/prompts", () => ({
  confirm: vi.fn(),
  multiselect: vi.fn(),
  isCancel: (v: unknown) => typeof v === "symbol",
}));
const cache = ".dartServer/.analysis-driver";
const second: Provider = {
  id: "vscode",
  category: "development",
  description: "test",
  async scan(ctx) {
    await ctx.add(ctx.home("Library/Application Support/Code/Cache"), {
      label: "Second",
      reason: "Generated",
      rule: { kind: "remove", risk: "safe", processes: /code/ },
    });
  },
};
it("requires terminal confirmation and individual review even with --yes", async () => {
  const { ctx, host, write } = await fixture();
  const file = await write(`${cache}/x`);
  const review: Provider = {
    ...fake,
    async scan(ctx) {
      await ctx.add(ctx.home(cache), {
        label: "Test",
        reason: "Generated",
        rule: { kind: "remove", risk: "review", processes: /dart/ },
      });
    },
  };
  const id = (await scan(ctx, [review])).candidates[0]?.id;
  if (!id) throw Error();
  const output: string[] = [];
  vi.mocked(multiselect).mockResolvedValueOnce([id]);
  vi.mocked(confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const exit = await main(["clean", "--interactive", "--yes", "--apply"], host, [review], {
    out: (s) => output.push(s),
    err: () => {},
    tty: true,
    platform: "darwin",
  });
  expect(exit).toBe(4);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(output.join("")).toContain(file.slice(0, -2));
  expect(await fs.readFile(file, "utf8")).toBe("fixture");
});
it.each([false, true])(
  "records partial changes, cancellation=%s and stops pending work on interrupt",
  async (cancel) => {
    const { write, host, controller, ctx, path } = await fixture();
    await write(`${cache}/a`);
    await write(`${cache}/b`);
    const other = await write("Library/Application Support/Code/Cache/keep");
    const selected = select(await scan(ctx, [fake, second]));
    expect(selected).toHaveLength(2);
    selected.sort((a, b) => a.provider.id.localeCompare(b.provider.id));
    const unlink = host.fs.unlink;
    let calls = 0;
    host.fs.unlink = async (p) => {
      if (++calls === 2) throw Error();
      await unlink(p);
      if (cancel) controller.abort();
    };
    const record = await execute(ctx, selected, "mock");
    expect(record.actions[0]).toMatchObject({
      changed: true,
      status: cancel ? "cancelled" : "failed",
    });
    expect(record.actions[1]?.status).toBe(cancel ? "cancelled" : "success");
    expect((await fs.readdir(path(cache))).length).toBe(1);
    if (cancel) expect(await fs.readFile(other, "utf8")).toBe("fixture");
  },
);
it("rechecks changed descendants and refuses an excluded child", async () => {
  const { host, ctx, write, path } = await fixture();
  const file = await write(`${cache}/child`);
  const selected = select(await scan(ctx, [fake]));
  host.run = async () => {
    await fs.writeFile(file, "new data");
    return { code: 0, out: "", warning: false };
  };
  const result = await execute(ctx, selected, "mock");
  expect(result.actions[0]?.changed).toBe(false);
  expect(await fs.readFile(file, "utf8")).toBe("new data");
  ctx.config.excludedPaths = [path(`${cache}/child`)];
  expect((await scan(ctx, [fake])).selections.size).toBe(0);
});
it("keeps the sign of the observed container delta", async () => {
  const { host, ctx, write, disks } = await fixture();
  await write(`${cache}/a`);
  const selected = select(await scan(ctx, [fake]));
  const rmdir = host.fs.rmdir;
  host.fs.rmdir = async (p) => {
    await rmdir(p);
    for (const v of disks.volumes) v.availableBytes = 999900;
  };
  const result = await execute(ctx, selected, "mock");
  expect(result.metrics[0]?.observedDeltaBytes).toBe(-100);
});
