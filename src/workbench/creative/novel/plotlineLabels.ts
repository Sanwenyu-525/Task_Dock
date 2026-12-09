import type { NovelPlotline } from "./storyPlanning";

/** 同名时沿用清单顺序，配上作者填写的核心问题或摘要。实际跳转始终使用 ID。 */
export function plotlineChoiceLabels(lines: readonly NovelPlotline[]) {
  const counts = new Map<string, number>();
  for (const { name } of lines) counts.set(name, (counts.get(name) ?? 0) + 1);
  return new Map(lines.map((line, index) => {
    if (counts.get(line.name) === 1) return [line.id, line.name];
    const text = line.coreQuestion?.trim() || line.summary?.trim() || "";
    const excerpt = Array.from(text).slice(0, 20).join("");
    const hint = excerpt ? ` · ${excerpt}${excerpt.length < text.length ? "…" : ""}` : "";
    return [line.id, `${line.name}（第 ${index + 1} 条${hint}）`];
  }));
}
