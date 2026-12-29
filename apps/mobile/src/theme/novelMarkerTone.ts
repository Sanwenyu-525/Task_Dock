import type { Palette } from "./tokens";

// Presentation uses an explicit saved kind, or clearly labeled legacy inference.
// Selection and review remain separate semantic layers.
export type NovelMarkerKind = "selection" | "excerpt" | "annotation" | "unknown" | "review" | "resolvedReview";

export function novelMarkerTone(tokens: Palette, kind: NovelMarkerKind) {
  switch (kind) {
    case "selection": return { label: "当前选区", ink: tokens.accentText, fill: tokens.accentSoft, icon: "edit" } as const;
    case "excerpt": return { label: "摘录", ink: tokens.ok, fill: tokens.okSoft, icon: "book-text" } as const;
    case "annotation": return { label: "批注", ink: tokens.warn, fill: tokens.warnSoft, icon: "edit" } as const;
    case "unknown": return { label: "类型待核对", ink: tokens.textSoft, fill: tokens.track, icon: "info" } as const;
    case "review": return { label: "审校问题", ink: tokens.danger, fill: tokens.dangerSoft, icon: "info" } as const;
    case "resolvedReview": return { label: "已解决的审校问题", ink: tokens.textSoft, fill: tokens.track, icon: "info" } as const;
  }
}
