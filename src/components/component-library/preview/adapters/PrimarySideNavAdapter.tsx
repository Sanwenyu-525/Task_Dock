//! 左侧主导航四方案真实组件预览；状态仅属于本实例（docs/ui-themes/26 §9）。
import { useState } from "react";
import {
  Box,
  CheckSquare,
  ClipboardList,
  Folder,
  LayoutGrid,
  SlidersHorizontal,
} from "lucide-react";
import PrimarySideNav, {
  type PrimarySideNavAppearance,
  type PrimarySideNavItem,
} from "../../../ui/PrimarySideNav";
import type { PreviewAdapterProps } from "../types";
import { DemoNote, DemoStatus } from "../demoKit";

/** 四案共用的同一组 6 个入口（顺序 = 默认顺序）。 */
export const PRIMARY_NAV_DEMO_ITEMS: readonly PrimarySideNavItem[] = [
  { id: "tasks", label: "任务", icon: CheckSquare, hint: "今日待办与提醒", count: 12, group: "工作区" },
  { id: "files", label: "文件", icon: Folder, hint: "本机目录与复制任务", count: 4, group: "工作区" },
  { id: "clip", label: "剪贴板", icon: ClipboardList, hint: "历史与收藏", count: 28, group: "工作区" },
  { id: "apps", label: "应用", icon: LayoutGrid, hint: "常用应用与网址", count: 9, group: "工作区" },
  { id: "library", label: "组件库", icon: Box, hint: "组件资产与预览", group: "系统" },
  { id: "settings", label: "设置", icon: SlidersHorizontal, hint: "外观、行为与快捷键", group: "系统", pinned: true },
];

const APPEARANCES: readonly PrimarySideNavAppearance[] = ["rail", "sidebar", "island", "sortable"];

export default function PrimarySideNavAdapter({ props, log }: PreviewAdapterProps) {
  const appearance = APPEARANCES.includes(props.appearance as PrimarySideNavAppearance)
    ? (props.appearance as PrimarySideNavAppearance)
    : "rail";
  const [value, setValue] = useState(typeof props.value === "string" ? props.value : "tasks");
  const current = PRIMARY_NAV_DEMO_ITEMS.find((item) => item.id === value);
  const headerIcon = appearance === "rail" || appearance === "island" ? Box : appearance === "sidebar" ? CheckSquare : null;

  return (
    <div className="cl-demo-nav cl-demo-primary-nav" data-appearance={appearance}>
      <div className="cl-demo-primary-nav-stage">
        <PrimarySideNav
          aria-label="主导航方案预览"
          appearance={appearance}
          items={PRIMARY_NAV_DEMO_ITEMS}
          value={value}
          {...(headerIcon ? { headerIcon } : {})}
          {...(appearance === "sidebar" ? { workspace: { name: "任务面板", subtitle: "本地工作区" } } : {})}
          onChange={(id) => {
            setValue(id);
            const label = PRIMARY_NAV_DEMO_ITEMS.find((item) => item.id === id)?.label ?? id;
            log(`导航切换到「${label}」`);
          }}
          onReorder={(ids) => {
            log(`导航顺序更新为 ${ids.join(" → ")}`);
          }}
        />
        <div className="cl-demo-primary-pane">
          <span className="cl-demo-primary-pane-title">{current?.label ?? "—"}</span>
          <DemoNote>{current?.hint ?? "与其它三案同一组入口，只是导航样式不同。"}</DemoNote>
        </div>
      </div>
      <DemoStatus label="当前页面" value={current?.label ?? "—"} />
    </div>
  );
}