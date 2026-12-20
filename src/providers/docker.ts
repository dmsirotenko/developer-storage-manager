import { join } from "node:path";
import { z } from "zod";
import { locate } from "../core/filesystem.js";
import type { Context, Provider } from "../types/index.js";
import { hash } from "../utils/common.js";

const docker = "/Applications/Docker.app/Contents/Resources/bin/docker";
const context = "desktop-linux";
const row = z.object({
  Type: z.enum(["Images", "Containers", "Local Volumes", "Build Cache"]),
  TotalCount: z.coerce.number().int().nonnegative(),
  Active: z.coerce.number().int().nonnegative(),
  Size: z.string().regex(/^[\d.]+\s*[KMGTPE]?i?B$/),
});
async function local(ctx: Context) {
  const { host } = ctx;
  if (
    [
      "DOCKER_HOST",
      "DOCKER_CONFIG",
      "DOCKER_TLS_VERIFY",
      "DOCKER_CERT_PATH",
      "BUILDX_BUILDER",
      "BUILDKIT_HOST",
    ].some((key) => host.env[key]) ||
    (host.env.DOCKER_CONTEXT && host.env.DOCKER_CONTEXT !== context)
  )
    return;
  const show = await host.run(docker, ["context", "show"], { readOnly: true });
  if (show.code || show.out !== context) return;
  const endpoint = await host.run(
    docker,
    ["context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"],
    { readOnly: true },
  );
  const socket = join(host.home, ".docker/run/docker.sock");
  if (endpoint.code || endpoint.out !== `unix://${socket}`) return;
  const found = await locate(host.fs, socket).catch(() => undefined);
  if (
    !found ||
    found.path !== socket ||
    found.entry.kind !== "socket" ||
    found.entry.uid !== host.uid
  )
    return;
  // Pin the endpoint instead of relying on a mutable default context.
  const call = (args: string[], input?: string) =>
    host.run(docker, ["--host", endpoint.out, ...args], { input, readOnly: true, socket });
  const info = await call(["info", "--format", "{{.OperatingSystem}}|{{.ID}}"]);
  if (info.code || !/^Docker Desktop\|[a-z0-9:-]+$/i.test(info.out)) return;
  return { call, id: info.out, endpoint: endpoint.out };
}
async function resources(ctx: Context) {
  const desktop = await local(ctx);
  if (!desktop) return;
  const { call } = desktop;
  const help = await call(["system", "df", "--help"]);
  if (help.code || !help.out.includes("--format")) return;
  const data = await call(["system", "df", "--format", "json"]);
  if (data.code) return;
  const summary: string[] = [];
  for (const line of data.out.split("\n")) {
    if (!line.trim()) continue;
    try {
      const json = JSON.parse(line);
      for (const item of Array.isArray(json) ? json : [json]) {
        const r = row.parse(item);
        summary.push(`${r.Type} ${r.Active}/${r.TotalCount} active (${r.Size} virtual)`);
      }
    } catch {
      return;
    }
  }
  if (!summary.length) return;
  return { ...desktop, summary };
}
async function builder(
  call: NonNullable<Awaited<ReturnType<typeof local>>>["call"],
  endpoint: string,
) {
  const help = await call(["builder", "prune", "--help"]);
  if (help.code || !help.out.includes("--filter")) return;
  if (!help.out.includes("buildx")) return ["builder", "prune", "--filter", "until=168h"];
  // Buildx may otherwise use a separately selected remote builder.
  if (!help.out.includes("--builder")) return;
  const details = await call(["buildx", "inspect", "default", "--format", "{{json .}}"]);
  if (details.code) return;
  try {
    const data = z
      .object({
        Driver: z.literal("docker"),
        Nodes: z.tuple([z.object({ Endpoint: z.literal(endpoint) })]),
      })
      .parse(JSON.parse(details.out));
    if (data) return ["builder", "prune", "--builder", "default", "--filter", "until=168h"];
  } catch {
    return;
  }
}
export const dockerDesktop: Provider = {
  id: "docker",
  category: "development",
  description: "Local Docker Desktop usage and narrowly scoped prunes (review)",
  async scan(ctx) {
    const base = ctx.home("Library/Application Support/Docker Desktop");
    const image = ctx.home("Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw");
    await ctx.add(image, {
      label: "Docker disk image",
      reason: "Sparse shared host allocation. Never remove this file.",
    });
    await ctx.add(ctx.home("Library/Application Support/com.docker.install/in_progress"), {
      label: "Docker installer",
      reason: "Update completion is unverified. Preserve installer state.",
    });
    if (!(await ctx.inspect(base))) return;
    const data = await resources(ctx);
    if (!data) {
      await ctx.add(base, {
        label: "Docker Desktop",
        reason:
          "Local daemon, context or machine-readable usage unverified. No operations allowed.",
      });
      return;
    }
    const summary = data.summary.join(", ");
    const build = await builder(data.call, data.endpoint);
    const help = await data.call(["image", "prune", "--help"]);
    for (const kind of ["docker-images", "docker-build"] as const) {
      const images = kind === "docker-images";
      const supported = images ? !help.code && help.out.includes("--force") : !!build;
      await ctx.add(base, {
        label: images ? "Docker dangling image prune" : "Docker builder cache older than 168 hours",
        reason: `Host app data shown separately from daemon resources. ${summary}`,
        effect: "Permanent. Rebuilds or downloads may be needed. Host recovery is not guaranteed.",
        estimate: false,
        rule: {
          kind,
          risk: "review",
          blocked: supported ? undefined : "Local prune capability or builder not verified",
          related: [image],
          evidence: hash(data.id, data.endpoint, data.summary, build),
        },
      });
    }
  },
  async native(kind, _path, ctx) {
    const data = await local(ctx);
    if (!data) return false;
    const args =
      kind === "docker-images"
        ? ["image", "prune"]
        : kind === "docker-build"
          ? await builder(data.call, data.endpoint)
          : undefined;
    if (!args) return false;
    const result = await data.call(args, "y\n");
    return result.code === 0 && /reclaimed space|deleted images|total:/i.test(result.out);
  },
};
