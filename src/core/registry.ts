import { dart } from "../providers/dart.js";
import { jetbrains } from "../providers/jetbrains.js";
import { vscode } from "../providers/vscode.js";
import type { Provider } from "../types/index.js";
export const registry: Provider[] = [vscode, jetbrains, dart];
