import type { ColorScheme, Palette } from "./tokens";

// The merged A/B/E/G/H/I/K companion panels use the indigo surfaces of the reference.
// Keep the reading editor paper palette independent; extend only opt-in panels.
const reference = {
  bg: "#f5f7fb", sheet: "#ffffff", accent: "#4f46e5",
  text: "#111827", textSoft: "#475569", muted: "#64748b", faint: "#94a3b8",
  card: "#ffffff", cardBorder: "#e2e8f0", cardBorderStrong: "#dbe3ef",
  separator: "#e2e8f0", track: "#eef2f8", searchFace: "#f8fafc",
  accentFill: "#4f46e5", onAccent: "#ffffff", accentText: "#3730a3",
  accentBorder: "#dfe3fb", selectedAccentBorder: "#c7ccf7",
  accentSoft: "#eef2ff", accentWash: "#eef2ff", info: "#1d4ed8", infoSoft: "#eff6ff",
  danger: "#b91c1c", dangerSoft: "#fef2f2", dangerBorder: "#fecaca",
  warn: "#b45309", warnSoft: "#fffbeb", warnBorder: "#fde68a",
  ok: "#047857", okSoft: "#ecfdf5", okBorder: "#bbf7d0",
} as const;

export function novelCompanionPalette(scheme: ColorScheme, theme: Palette) {
  if (scheme === "light") return { ...theme, ...reference };
  return { ...theme, searchFace: theme.track, info: theme.accentText,
    infoSoft: theme.accentSoft, accentBorder: theme.cardBorderStrong,
    selectedAccentBorder: theme.accent, okBorder: theme.ok, dangerBorder: theme.danger, warnBorder: theme.warn };
}
