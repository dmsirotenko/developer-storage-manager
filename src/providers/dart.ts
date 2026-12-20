import type { Provider } from "../types/index.js";

export const dart: Provider = {
  id: "dart",
  category: "development",
  description: "Analysis Server inventory and safe driver cache",
  async scan(ctx) {
    await ctx.add(ctx.home(".dartServer"), {
      label: "Dart Analysis Server",
      reason: "Includes hidden state. Only the driver cache is eligible.",
    });
    await ctx.add(ctx.home(".dartServer/.analysis-driver"), {
      label: "Dart analysis driver",
      reason: "Regenerable analysis data. Close editors and analysis servers.",
      effect: "Permanent removal. Dart will reanalyze projects on next use.",
      rule: {
        kind: "remove",
        risk: "safe",
        processes:
          /dart|flutter|code helper|visual studio code|android studio|intellij|idea64|cursor|neovim/i,
      },
    });
  },
};
