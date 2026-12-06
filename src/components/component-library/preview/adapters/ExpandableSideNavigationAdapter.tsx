//! 真实公共导航；场景状态仅属于此实例。
import { useState } from "react";
import { Folder, Layers } from "lucide-react";
import ExpandableSideNavigation from "../../../ui/ExpandableSideNavigation";
import type { PreviewAdapterProps } from "../types";

const groups = [
  { id: "shared", label: "公共组件", icon: Layers, items: [{ id: "button", label: "按钮" }, { id: "dialog", label: "弹层" }] },
  { id: "files", label: "文件模块", icon: Folder, items: [{ id: "list", label: "文件列表" }] },
];

export default function ExpandableSideNavigationAdapter({ props, log }: PreviewAdapterProps) {
  const [activeId, setActiveId] = useState("button");
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set(props.collapsed ? [] : ["shared"]));
  return <ExpandableSideNavigation
    aria-label="组件预览导航"
    groups={groups} expandedIds={expandedIds} activeId={activeId}
    onExpandedChange={(id, expanded) => {
      setExpandedIds((current) => { const next = new Set(current); if (expanded) next.add(id); else next.delete(id); return next; });
      log(`${expanded ? "展开" : "收起"}分组 ${id}`);
    }}
    onSelect={(id) => { setActiveId(id); log(`选择模块 ${id}`); }}
  />;
}
