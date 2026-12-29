import { describe, expect, it } from "vitest";
import { novelCompanionPalette } from "../novelCompanionPalette";
import { palette } from "../tokens";

describe("共享小说配套面板的参考色（A/B/E/G/H/I/K）", () => {
  it("浅色使用主原型的中性表面和靛蓝强调，同时保留基础主题的交互色", () => {
    const base = palette("light");
    const theme = novelCompanionPalette("light", base);
    expect(theme).toMatchObject({
      bg: "#f5f7fb", card: "#ffffff", sheet: "#ffffff",
      cardBorder: "#e2e8f0", accentBorder: "#dfe3fb", selectedAccentBorder: "#c7ccf7", accent: "#4f46e5", accentFill: "#4f46e5",
      text: "#111827", textSoft: "#475569", muted: "#64748b",
      overlay: base.overlay, ink: base.ink,
    });
    expect(base.accent).not.toBe(theme.accent);
  });

  it("暗色继承应用主题，而不是把浅色参考色硬编码到阅读历史或目标面板", () => {
    const base = palette("dark");
    const theme = novelCompanionPalette("dark", base);
    expect(theme).toMatchObject({
      bg: base.bg, card: base.card, sheet: base.sheet, text: base.text,
      accent: base.accent, onAccent: base.onAccent, overlay: base.overlay,
      okBorder: base.ok, selectedAccentBorder: base.accent,
    });
    expect(theme.card).not.toBe("#ffffff");
  });
});
