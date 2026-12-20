import { homedir } from "node:os";
import { dirname } from "node:path";
import { execa } from "execa";
import type { Host, Runner } from "../types/index.js";
import { discover } from "./disk.js";
import { files } from "./filesystem.js";

export function runner(signal: AbortSignal, home: string): Runner {
  return async (bin, args, opts = {}) => {
    signal.throwIfAborted();
    const sandbox = opts.readOnly || !!opts.writeRoots;
    const profile = `(version 1)(allow default)(deny file-write*)(deny network*)(allow file-write-data (literal "/dev/null"))${(opts.writeRoots ?? []).map((root) => `(allow file-write* (subpath ${JSON.stringify(root)}))`).join("")}`;
    const result = await execa(
      sandbox ? "/usr/bin/sandbox-exec" : bin,
      sandbox ? ["-p", profile, bin, ...args] : args,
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

export function idleCheck(run: Runner): Host["idle"] {
  return async (pattern, path, file) => {
    const ps = await run("/bin/ps", ["-axo", "comm="]);
    if (ps.code || ps.warning || !ps.out.trim() || pattern.test(ps.out)) return false;
    const open = await run("/usr/sbin/lsof", ["-nP", "-F", "p", ...(file ? ["--"] : ["+D"]), path]);
    return open.code === 1 && !open.warning && !open.out;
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
    idle: idleCheck(run),
  };
}
