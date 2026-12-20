import { homedir } from "node:os";
import { dirname } from "node:path";
import { execa } from "execa";
import type { Host, Runner } from "../types/index.js";
import { discover } from "./disk.js";
import { files } from "./filesystem.js";

export function runner(signal: AbortSignal, home: string): Runner {
  return async (bin, args, opts = {}) => {
    signal.throwIfAborted();
    // Apple's /usr/bin/git shim may offer to install Command Line Tools. Only run
    // an installed binary, and forbid subprocesses including repository filters.
    const git = bin === "/usr/bin/git";
    if (git) {
      const candidates = [
        "/Library/Developer/CommandLineTools/usr/bin/git",
        "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
      ];
      for (const path of candidates) {
        const stat = await files.stat(path).catch(() => undefined);
        if (stat?.kind === "file") {
          bin = path;
          break;
        }
      }
      if (bin === "/usr/bin/git") return { code: 127, out: "", warning: false };
    }
    const sandbox = opts.readOnly || !!opts.writeRoots;
    const profile = `(version 1)(allow default)(deny file-write*)(deny network*)(allow file-write-data (literal "/dev/null"))${(opts.writeRoots ?? []).map((root) => `(allow file-write* (subpath ${JSON.stringify(root)}))`).join("")}`;
    const unixSocket = opts.socket
      ? `(allow network-outbound (literal ${JSON.stringify(opts.socket)}))`
      : "";
    const restriction = git
      ? `(deny process-exec)(allow process-exec (literal ${JSON.stringify(bin)}))`
      : "";
    const result = await execa(
      sandbox ? "/usr/bin/sandbox-exec" : bin,
      sandbox ? ["-p", profile + restriction + unixSocket, bin, ...args] : args,
      {
        cwd: "/",
        extendEnv: false,
        env: {
          PATH: [
            dirname(process.execPath),
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
            "/opt/homebrew/bin",
            "/usr/local/bin",
          ].join(":"),
          HOME: home,
          LC_ALL: "C",
          HOMEBREW_NO_AUTO_UPDATE: "1",
          HOMEBREW_NO_ANALYTICS: "1",
          HOMEBREW_NO_INSTALL_FROM_API: "1",
          HOMEBREW_NO_ENV_HINTS: "1",
          HOMEBREW_NO_INSTALL_CLEANUP: "1",
          GIT_OPTIONAL_LOCKS: "0",
          DOCKER_CLI_HINTS: "false",
          DOCKER_CLI_TELEMETRY: "0",
          ...opts.env,
        },
        reject: false,
        cancelSignal: signal,
        timeout: opts.readOnly ? 30000 : 120000,
        maxBuffer: 16 * 1024 * 1024,
        ...(opts.input ? { input: opts.input } : { stdin: "ignore" as const }),
      },
    );
    signal.throwIfAborted();
    return {
      code: result.failed ? result.exitCode || -1 : 0,
      out: String(result.stdout ?? ""),
      warning: Boolean(result.stderr),
    };
  };
}

// macOS comm can contain a full bundle path, a bare executable, or a
// process title. Shared Chromium/Electron helpers belong to their bundle.
export function applicationProcess(owner: RegExp, ambiguous: RegExp) {
  return (command: string) => {
    const parts = command.split("/");
    const bundles = parts.filter((part) => /\.app$/i.test(part));
    if (bundles.some((part) => owner.test(part.slice(0, -4)))) return true;
    const executable = parts.at(-1) ?? "";
    return owner.test(executable) || (!bundles.length && ambiguous.test(executable));
  };
}

export function checkActivity(run: Runner): Host["activity"] {
  return async (pattern, path, file) => {
    const ps = await run("/bin/ps", ["-axo", "comm="]);
    if (ps.code || ps.warning || !ps.out.trim()) return "unknown";
    for (const line of ps.out.split("\n")) {
      const command = line.trim();
      if (typeof pattern === "function" ? pattern(command) : pattern.test(command))
        return "running";
    }
    const open = await run("/usr/sbin/lsof", ["-nP", "-F", "p", ...(file ? ["--"] : ["+D"]), path]);
    if (open.warning) return "unknown";
    if (open.code === 0 && open.out.trim()) return "open";
    return open.code === 1 && !open.out ? "idle" : "unknown";
  };
}
export function liveHost(signal: AbortSignal): Host {
  const home = homedir();
  const run = runner(signal, home);
  return {
    home,
    uid: process.getuid?.() ?? -1,
    env: process.env,
    fs: files,
    run,
    signal,
    now: Date.now,
    disks: () => discover(files, run),
    activity: checkActivity(run),
  };
}
