import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";
import { main } from "../../src/commands/index.js";
import { defaults, envelopeSchema, scopeSchema } from "../../src/config/schema.js";
import { files } from "../../src/core/filesystem.js";
import type { Context, Disks, Host, Provider } from "../../src/types/index.js";

export const fake: Provider = {
  id: "dart",
  category: "development",
  description: "fixture",
  async scan(ctx) {
    await ctx.add(ctx.home(".dartServer/.analysis-driver"), {
      label: "Cache",
      reason: "Regenerable",
      rule: { kind: "remove", risk: "safe", processes: /dart/ },
    });
  },
};
const temporary: string[] = [];
afterEach(async () => {
  for (const dir of temporary.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});
export async function fixture() {
  const root = await fs.mkdtemp(join(await fs.realpath("/tmp"), "dsm-test-"));
  temporary.push(root);
  const home = join(root, "home");
  const path = (...parts: string[]) => join(home, ...parts);
  async function dir(p: string) {
    await fs.mkdir(path(p), { recursive: true });
    return path(p);
  }
  async function write(p: string, value = "fixture") {
    await dir(dirname(p));
    await fs.writeFile(path(p), value);
    return path(p);
  }
  await dir("");
  const s = await files.stat(home);
  const controller = new AbortController();
  const disks: Disks = {
    volumes: [
      {
        dev: s.dev,
        id: "internal",
        containerId: "container",
        internal: true,
        verified: true,
        mount: root,
        device: "disk2s1",
        availableBytes: 1000000,
        roles: ["Data"],
        allocatedBytes: 1024,
      },
    ],
    containers: [
      { id: "container", capacityBytes: 2000000, allocatedBytes: 1000000, freeBytes: 1000000 },
    ],
    coverage: [],
  };
  const host: Host = {
    home,
    fs: {
      ...files,
      async stat(p) {
        if (!p.startsWith(`${root}/`) && p !== root && !root.startsWith(`${p}/`))
          throw Object.assign(Error(), { code: "ENOENT" });
        return files.stat(p);
      },
    },
    uid: s.uid,
    now: () => Date.UTC(2026, 6, 12),
    disks: async () => structuredClone(disks),
    activity: async () => "idle",
    run: async (bin) => ({ code: bin === "/usr/bin/xattr" ? 0 : 127, out: "", warning: false }),
    signal: controller.signal,
    env: {},
  };
  const ctx: Context = {
    host,
    config: structuredClone(defaults),
    scope: scopeSchema.parse({}),
    disks,
  };
  async function cli(args: string[], providers = [fake], platform = "darwin") {
    let stdout = "",
      stderr = "";
    const exit = await main([...args, "--json"], host, providers, {
      platform,
      tty: false,
      out: (s) => {
        stdout += s;
      },
      err: (s) => {
        stderr += s;
      },
    });
    return { exit, stdout, stderr, envelope: envelopeSchema.parse(JSON.parse(stdout)) };
  }
  return { root, home, path, write, dir, host, disks, ctx, cli, controller };
}
