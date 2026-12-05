import type { CSSProperties } from "react";
import type { NavDragSortView } from "../hooks/useNavDragSort";
import type { t as translate } from "../i18n";
import type { NavEntry, NavGroup } from "../lib/navigationRegistry";

type NavSectionKey = "core" | "flow" | "system";

interface WorkbenchNavSection {
  key: string;
  section: NavSectionKey;
  label: string;
  items: NavEntry[];
}

/** 按连续归属分段，保持 `navigation_layout.left` 的显示顺序。 */
export function buildWorkbenchNavSections(
  entries: readonly NavEntry[],
  leftGroups: Readonly<Record<string, NavGroup>> | undefined,
  t: typeof translate,
): WorkbenchNavSection[] {
  const labels: Record<NavSectionKey, string> = {
    core: t("nav.group.core"),
    flow: t("nav.group.flow"),
    system: t("nav.group.system"),
  };
  const sections: WorkbenchNavSection[] = [];
  const seenSections = new Set<NavSectionKey>();
  for (const entry of entries) {
    const group = leftGroups?.[entry.id] ?? entry.group;
    const section = group === "core" || group === "system" ? group : "flow";
    const last = sections.at(-1);
    if (last?.section === section) {
      last.items.push(entry);
      continue;
    }
    // 旧配置可能留下不连续的同组入口。只在渲染层抑制重复标题，保留各段顺序和归属。
    sections.push({
      key: `${section}-${entry.id}`,
      section,
      label: seenSections.has(section) ? "" : labels[section],
      items: [entry],
    });
    seenSections.add(section);
  }
  return sections;
}

export function navGroupDragStyle(
  sections: readonly WorkbenchNavSection[],
  sectionIndex: number,
  { relation, shifts }: Pick<NavDragSortView, "relation" | "shifts">,
): CSSProperties | undefined {
  if (!relation) return undefined;
  // 被跨过的标题与穿过分组边界的相邻行同步让位。
  const neighbor = relation.kind === "before"
    ? sections[sectionIndex - 1]?.items.at(-1)
    : sections[sectionIndex].items[0];
  const shift = neighbor ? shifts.get(neighbor.id) : undefined;
  return shift ? { transform: `translateY(${shift}px)` } : undefined;
}
