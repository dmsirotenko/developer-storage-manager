import { dart } from "../providers/dart.js";
import { dockerDesktop } from "../providers/docker.js";
import { gradle } from "../providers/gradle.js";
import { homebrew } from "../providers/homebrew.js";
import { jetbrains } from "../providers/jetbrains.js";
import { npm, nvm } from "../providers/npm.js";
import { projects } from "../providers/projects.js";
import { vscode } from "../providers/vscode.js";
import type { Provider } from "../types/index.js";
export const registry: Provider[] = [
  vscode,
  jetbrains,
  dart,
  gradle,
  homebrew,
  npm,
  nvm,
  dockerDesktop,
  projects,
];
