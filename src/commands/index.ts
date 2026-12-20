import { Command, CommanderError, Option } from "commander";
import { ZodError } from "zod";
import pkg from "../../package.json" with { type: "json" };
import { scopeSchema } from "../config/schema.js";
import { type Store, storage } from "../config/store.js";
import { selectDisk } from "../core/disk.js";
import { readPlan, totals } from "../core/planner.js";
import { scan } from "../core/scanner.js";
import { jsonDocument } from "../reporters/json.js";
import { plain, terminal } from "../reporters/terminal.js";
import type { Host, Provider, ScanScope } from "../types/index.js";
import { UsageError, unique } from "../utils/common.js";
import { Cancelled, checkOptions, clean, type Options } from "./clean.js";
import { stats } from "./stats.js";

export interface IO {
  out: (s: string) => void;
  err: (s: string) => void;
  tty: boolean;
  stdoutTTY?: boolean;
  stderrTTY?: boolean;
  columns?: number;
  platform: string;
  store?: (home: string, override?: string) => Store;
}
const repeat = (value: string, old: string[] = []) => [...old, value];
function program(output: (s: string) => void) {
  const p = new Command("developer-storage-manager")
    .version(pkg.version)
    .description("Inspect developer storage on macOS and review maintenance actions")
    .configureHelp({ showGlobalOptions: true })
    .configureOutput({ writeOut: output, writeErr: () => {} })
    .exitOverride()
    .option("--json", "write a single versioned JSON document")
    .option("--config <file>", "override configuration path")
    .option("--binary", "use binary size units")
    .option("--color", "force report colors, even with NO_COLOR or a pipe")
    .option("--no-color", "disable terminal colors");
  const scope = (c: Command) =>
    c
      .option("--volume <id-or-mount>", "select a mounted volume")
      .option("--include-projects", "include configured project roots");
  scope(p.command("stats").description("Report capacity and shared APFS space")).option(
    "--verbose",
    "include directory inventory and coverage",
  );
  for (const name of ["scan", "clean"]) {
    const c = scope(p.command(name))
      .option("--category <name>", "filter by category")
      .option("--provider <id>", "restrict providers (repeatable)", repeat)
      .option("--risk <risk>", "safe, review, or protected");
    if (name === "scan")
      c.description("Inspect allowlisted storage and eligibility")
        .addOption(
          new Option("--summary", "show storage and savings totals only").conflicts("verbose"),
        )
        .option("--include-trash", "include the user Trash in read-only misc inventory")
        .option("--verbose", "list every finding with paths, effects and preconditions");
    else
      c.description("Preview safe items by default. Applying is permanent.")
        .option("--safe", "select ready safe actions")
        .option("--target <id>", "select an action by ID (repeatable)", repeat)
        .option("--interactive", "choose actions in a terminal")
        .option("--dry-run", "preview only")
        .option("--output-plan <file>", "save a new plan")
        .option("--plan <file>", "rescan and verify a saved plan")
        .option("--apply", "apply the explicit selection")
        .option("--yes", "authorize non-interactive safe apply");
  }
  p.command("providers").description("List provider capabilities");
  p.command("history").description("Show recorded apply attempts");
  const config = p.command("config").description("Manage local configuration");
  config.command("show").description("Print effective configuration");
  config.command("init").description("Create a configuration without overwriting");
  return p;
}

export async function main(argv: string[], host: Host, registry: Provider[], io: IO) {
  const json = argv.includes("--json");
  const tty = io.tty && !json;
  const plainOutput = json || argv.includes("--no-color");
  const autoColor = host.env.NO_COLOR === undefined && host.env.TERM !== "dumb";
  const diagnostics = terminal(!plainOutput && autoColor && (io.stderrTTY ?? io.tty), false);
  const warnings: string[] = [],
    errors: string[] = [];
  let command = argv.find((a) => !a.startsWith("-")) ?? "help";
  let scope: Partial<ScanScope> = {},
    result: unknown = null,
    text = "",
    exit = 0,
    help = "";
  const p = program((s) => {
    help += s;
  });
  async function perform(cmd: Command) {
    command = cmd.parent?.name() === "config" ? `config ${cmd.name()}` : cmd.name();
    const o = cmd.optsWithGlobals<Options & Partial<ScanScope> & { provider?: string[] }>();
    const printer = terminal(
      !plainOutput && (o.color === true || (autoColor && (io.stdoutTTY ?? io.tty))),
      !!o.binary,
      io.columns,
    );
    if (command === "providers") {
      result = registry.map(({ id, category, description }) => ({ id, category, description }));
      text = printer.providers(registry);
      return;
    }
    if (io.platform !== "darwin") throw new UsageError("Live operations require macOS");
    const store = (io.store ?? storage)(host.home, o.config);
    if (command === "config init") {
      await store.init();
      result = { path: store.path };
      text = `Created ${plain(store.path)}\n`;
      return;
    }
    if (command === "history") {
      const items = await store.history();
      result = items;
      text = printer.history(items);
      return;
    }
    const config = await store.config();
    if (config.disabledProviders.some((id) => !registry.some((p) => p.id === id)))
      throw new UsageError("Unknown disabled provider");
    if (command === "config show") {
      result = config;
      text = `${JSON.stringify(config, null, 2)}\n`;
      return;
    }
    if (command === "clean") checkOptions(o, tty);
    const plan = o.plan ? readPlan(await store.load(o.plan), host.now()) : undefined;
    if (plan && (o.volume || o.provider || o.category || o.risk || o.includeProjects))
      throw new UsageError("Saved plans already contain their scan scope");
    const selected: ScanScope =
      plan?.scope ??
      scopeSchema.parse({
        volume: o.volume,
        providers: o.provider,
        category: o.category,
        risk: o.risk,
        includeProjects: o.includeProjects,
      });
    if (command === "scan") selected.includeTrash = !!o.includeTrash;
    scope = selected;
    const disks = selectDisk(await host.disks(), scope.volume);
    const ctx = { host, config, scope: selected, disks };
    if (command === "stats") {
      const data = await stats(ctx, !!o.verbose);
      errors.push(...data.coverage);
      result = data;
      if (!json) text = printer.stats(data);
      return;
    }
    errors.push(...disks.coverage);
    const found = await scan(ctx, registry);
    for (const info of found.providerResults) {
      warnings.push(...info.warnings);
      errors.push(...info.errors);
    }
    if (command === "scan") {
      const { candidates, providerResults } = found;
      result = {
        ...disks,
        candidates,
        totalsByVolumeAndRisk: totals(candidates),
        totalsByProviderAndRisk: totals(candidates, true),
        providerResults,
      };
      if (!json)
        text = printer.scan(
          disks,
          candidates,
          providerResults,
          o.verbose ? "verbose" : o.summary ? "summary" : "standard",
          found.blockers,
        );
    } else {
      const run = await clean(ctx, found, o, tty, store, printer, io.out, plan);
      result = run.result;
      text = run.text;
      errors.push(...(run.errors ?? []));
      if (run.cancelled) exit = 4;
    }
  }
  for (const cmd of p.commands) {
    if (cmd.commands.length) for (const sub of cmd.commands) sub.action(() => perform(sub));
    else cmd.action(() => perform(cmd));
  }
  try {
    if (!argv.length) {
      command = "help";
      p.outputHelp();
      text = help;
      result = { text };
    } else await p.parseAsync(argv, { from: "user" });
    if (errors.length && !exit) exit = 3;
  } catch (e) {
    if (host.signal.aborted || e instanceof Cancelled) {
      exit = 4;
      errors.push("Cancelled");
    } else if (e instanceof CommanderError && e.exitCode === 0) {
      command = e.code === "commander.version" ? "version" : "help";
      text = help;
      result = { text: help.trim() };
    } else if (e instanceof UsageError || e instanceof CommanderError || e instanceof ZodError) {
      exit = 2;
      errors.push(e instanceof ZodError ? "Invalid options or data schema" : e.message);
    } else {
      exit = 1;
      errors.push("Operation failed. Check paths, permissions and tool availability.");
    }
  }
  if (host.signal.aborted) exit = 4;
  for (const msg of unique(warnings)) io.err(`${json ? plain(msg) : diagnostics.warning(msg)}\n`);
  for (const msg of unique(errors)) io.err(`${json ? plain(msg) : diagnostics.error(msg)}\n`);
  if (json) {
    const envelope = {
      schemaVersion: 1 as const,
      command,
      scope,
      timestamp: new Date(host.now()).toISOString(),
      result,
      warnings: unique(warnings),
      errors: unique(errors),
      partial: exit === 3 || exit === 4,
    };
    try {
      io.out(jsonDocument(envelope));
    } catch {
      const problem = "Could not validate the command result";
      io.err(`${problem}\n`);
      io.out(
        jsonDocument({ ...envelope, result: null, errors: [...errors, problem], partial: true }),
      );
      return 1;
    }
  } else io.out(text);
  return exit;
}
