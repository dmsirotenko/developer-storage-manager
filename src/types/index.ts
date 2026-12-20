import type { Config, Scope } from "../config/schema.js";

export type Entry = {
  dev: string;
  ino: string;
  kind: "file" | "dir" | "link" | "socket" | "other";
  size: number;
  blocks: number;
  modified: number;
  stamp: string;
  links: number;
  uid: number;
  mode: number;
};
export interface Files {
  stat(path: string): Promise<Entry>;
  list(path: string): Promise<string[]>;
  real(path: string): Promise<string>;
  link(path: string): Promise<string>;
  read(path: string, max?: number): Promise<Buffer>;
  unlink(path: string): Promise<void>;
  rmdir(path: string): Promise<void>;
}
export type CommandResult = { code: number; out: string; warning: boolean };
export type Runner = (
  bin: string,
  args: string[],
  options?: {
    readOnly?: boolean;
    writeRoots?: string[];
    socket?: string;
    input?: string;
    env?: Record<string, string>;
  },
) => Promise<CommandResult>;
export interface Volume {
  id: string;
  device: string;
  containerId: string;
  mount: string | null;
  dev: string | null;
  internal: boolean | null;
  roles: string[];
  allocatedBytes: number | null;
  availableBytes: number | null;
  verified: boolean;
}
export interface Container {
  id: string;
  capacityBytes: number | null;
  allocatedBytes: number | null;
  freeBytes: number | null;
}
export type Disks = { volumes: Volume[]; containers: Container[]; coverage: string[] };
export type ProcessMatcher = RegExp | ((command: string) => boolean);
export type Activity = "idle" | "running" | "open" | "unknown";
export interface Host {
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  uid: number;
  fs: Files;
  run: Runner;
  signal: AbortSignal;
  now: () => number;
  disks: () => Promise<Disks>;
  activity: (pattern: ProcessMatcher, path: string, file: boolean) => Promise<Activity>;
}
export type Risk = "safe" | "review" | "protected";
export type Category = NonNullable<Scope["category"]>;
export type Native =
  "brew-clean" | "brew-all" | "npm-verify" | "npm-clean" | "docker-images" | "docker-build";
export interface Rule {
  kind: "remove" | Native;
  risk: "safe" | "review";
  processes?: ProcessMatcher;
  blocked?: string;
  evidence?: string;
  // Additional paths whose device, exclusions and existence must be checked.
  related?: string[];
}
export interface Candidate {
  id: string;
  providerId: string;
  category: Category;
  label: string;
  path: string;
  volumeId: string;
  allocatedBytes: number | null;
  logicalBytes: number | null;
  estimatedReclaimableBytes: number | null;
  measurementSource: string;
  measurementStatus: "complete" | "partial" | "unavailable";
  confidence: "high" | "medium" | "low";
  risk: Risk;
  readiness: "ready" | "blocked" | "unknown";
  reason: string;
  consequences: string[];
  preconditions: string[];
  recommended?: boolean;
  modifiedAt?: string;
  fingerprint: string;
}
export type Detection = "available" | "unavailable" | "unsupported" | "error";
export type ProviderResult = {
  providerId: string;
  status: Detection;
  count: number;
  details: string[];
  warnings: string[];
  errors: string[];
};
// Optional report-only inventory is outside the scope of saved cleanup plans.
export type ScanScope = Scope & { includeTrash?: boolean };
export type Context = { host: Host; config: Config; scope: ScanScope; disks: Disks };
export type Finding = {
  label: string;
  reason: string;
  effect?: string;
  rule?: Rule;
  estimate?: boolean;
};
export interface Discovery extends Context {
  home: (...parts: string[]) => string;
  inspect: (path: string) => Promise<Entry | undefined>;
  list: (path: string) => Promise<string[]>;
  read: (path: string) => Promise<Buffer | undefined>;
  add: (path: string, detail: Finding) => Promise<void>;
  note: (message: string) => void;
  warn: (message: string) => void;
  gap: (message: string) => void;
}
export interface Provider {
  id: string;
  category: Category;
  description: string;
  detect?: (ctx: Discovery) => Promise<Detection>;
  scan: (ctx: Discovery) => Promise<void>;
  // The executor dispatches only a freshly rediscovered rule. Providers never receive a plan command.
  native?: (kind: Native, path: string, context: Context) => Promise<boolean>;
}
export type Selection = { candidate: Candidate; rule: Rule; volume: Volume; provider: Provider };
export type Scan = {
  candidates: Candidate[];
  providerResults: ProviderResult[];
  selections: Map<string, Selection>;
  // Standalone reasons for grouping. Candidate.reason retains the full explanation.
  blockers: Map<string, string>;
};
