//! 导航与折叠分组的预览场景。

import { useEffect, useState, type ReactNode } from "react";
import { Layers } from "lucide-react";

import { CollapsibleSection, SectionNavigation, SectionTabs } from "../../../ui";
import PrimarySideNavAdapter from "../adapters/PrimarySideNavAdapter";
import type { PreviewAdapterProps, PreviewScenario } from "../types";
import { PREVIEW_COMPONENT_ID } from "../componentIds";
import { DemoNote, DemoStatus } from "../demoKit";

function TabsAdapter({ props, log }: PreviewAdapterProps) {
  const initial = typeof props.activeId === "string" ? props.activeId : "components";
  const [activeId, setActiveId] = useState(initial);
  useEffect(() => {
    if (typeof props.activeId === "string") setActiveId(props.activeId);
  }, [props.activeId]);
  const items = (props.items as Array<{ id: string; label: string; disabled?: boolean }>) ?? [];
  const size = props.size === "sm" ? "sm" : "md";

  return (
    <div className="cl-demo-nav">
      <SectionTabs
        items={items}
        activeId={activeId}
        onChange={(next) => {
          setActiveId(next);
          const label = items.find((item) => item.id === next)?.label ?? next;
          log(`分页切换为「${label}」`);
        }}
        aria-label="示例分页"
        idPrefix="cl-demo-tabs"
        size={size}
      />
      <DemoStatus label="当前面板" value={items.find((item) => item.id === activeId)?.label ?? "—"} />
      <div className="cl-demo-panel" role="tabpanel">
        真实 tabpanel 内容：{items.find((item) => item.id === activeId)?.label ?? "无"}
      </div>
    </div>
  );
}

function NavAdapter({ props, log }: PreviewAdapterProps) {
  const initial = typeof props.activeId === "string" ? props.activeId : "components";
  const [activeId, setActiveId] = useState(initial);
  useEffect(() => {
    if (typeof props.activeId === "string") setActiveId(props.activeId);
  }, [props.activeId]);
  const items = (props.items as Array<{ id: string; label: string; disabled?: boolean }>) ?? [];
  const size = props.size === "sm" ? "sm" : "md";
  const orientation = props.orientation === "vertical" ? "vertical" : "horizontal";

  return (
    <div className="cl-demo-nav">
      <SectionNavigation
        items={items}
        activeId={activeId}
        onSelect={(next) => {
          setActiveId(next);
          const label = items.find((item) => item.id === next)?.label ?? next;
          log(`导航切换到「${label}」`);
        }}
        aria-label="示例导航"
        size={size}
        orientation={orientation}
      />
      <DemoStatus label="当前模块" value={items.find((item) => item.id === activeId)?.label ?? "—"} />
    </div>
  );
}

function CollapsibleAdapter({ props, log, setProp }: PreviewAdapterProps) {
  const [open, setOpen] = useState(Boolean(props.expanded));
  useEffect(() => {
    if (typeof props.expanded === "boolean") setOpen(props.expanded);
  }, [props.expanded]);
  const children = (props.children as ReactNode) ?? <DemoNote>折叠内容：解析说明与只读扫描边界。</DemoNote>;

  return (
    <div className="cl-demo-collapsible">
      <CollapsibleSection
        title={typeof props.title === "string" ? props.title : "解析说明"}
        description={typeof props.description === "string" ? props.description : "只读扫描，不执行项目代码"}
        badge={props.badge as ReactNode}
        icon={props.icon as ReactNode}
        appearance={props.appearance === "divided" || props.appearance === "island" ? props.appearance : "default"}
        expanded={open}
        disabled={Boolean(props.disabled)}
        onExpandedChange={(next) => {
          setOpen(next);
          setProp("expanded", next);
          log(next ? "分组已展开" : "分组已收起");
        }}
      >
        {children}
      </CollapsibleSection>
      <DemoStatus label="展开状态" value={open ? "展开" : "收起"} />
    </div>
  );
}

const ctx = ["theme", "locale"] as const;

const tabItems = [
  { id: "components", label: "组件" },
  { id: "tokens", label: "设计规范" },
];

const threeTabs = [
  { id: "components", label: "组件" },
  { id: "tokens", label: "设计规范" },
  { id: "deps", label: "依赖分析", disabled: true },
];

const navItems = [
  { id: "components", label: "组件" },
  { id: "tokens", label: "设计规范" },
  { id: "usage", label: "使用位置" },
];

export const navigationScenarios: Record<string, PreviewScenario[]> = {
  [PREVIEW_COMPONENT_ID.SectionTabs]: [
    {
      scenarioId: "default",
      title: "默认分页",
      description: "两项面板切换，选中指示线由 useTabStrip 驱动。",
      initialProps: { activeId: "components", items: tabItems, size: "md" },
      Adapter: TabsAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [
        { id: "switch", label: "点击「设计规范」", kind: "click", observable: "分页切换为「设计规范」" },
        { id: "keyboard", label: "按 ArrowRight", kind: "keyboard", observable: "分页切换为「设计规范」" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "three-tabs-disabled",
      title: "三项含禁用",
      description: "禁用项不可聚焦、不可切换。",
      initialProps: { activeId: "components", items: threeTabs },
      Adapter: TabsAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "switch", label: "点击「设计规范」", kind: "click", observable: "分页切换为「设计规范」" }],
      mode: "interactive",
    },
    {
      scenarioId: "sm",
      title: "紧凑尺寸",
      description: "size=sm，用于工具栏。",
      initialProps: { activeId: "components", items: tabItems, size: "sm" },
      Adapter: TabsAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "switch", label: "切换分页", kind: "click", observable: "分页切换" }],
      mode: "interactive",
    },
  ],
  [PREVIEW_COMPONENT_ID.SectionNavigation]: [
    {
      scenarioId: "horizontal",
      title: "水平导航",
      description: "模块导航：方向键只移动焦点，Enter/Space 激活。",
      initialProps: { activeId: "components", items: navItems, orientation: "horizontal" },
      Adapter: NavAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [
        { id: "select", label: "点击「使用位置」", kind: "click", observable: "导航切换到「使用位置」" },
        { id: "keyboard", label: "方向键移动焦点后回车", kind: "keyboard", observable: "导航切换" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "vertical",
      title: "垂直导航",
      description: "orientation=vertical，↑/↓ 移动焦点。",
      initialProps: { activeId: "components", items: navItems, orientation: "vertical" },
      Adapter: NavAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "select", label: "点击「设计规范」", kind: "click", observable: "导航切换到「设计规范」" }],
      mode: "interactive",
    },
    {
      scenarioId: "sm",
      title: "紧凑尺寸",
      description: "size=sm，用于窄侧栏。",
      initialProps: { activeId: "components", items: navItems, size: "sm" },
      Adapter: NavAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "select", label: "切换模块", kind: "click", observable: "导航切换到" }],
      mode: "interactive",
    },
  ],
  [PREVIEW_COMPONENT_ID.CollapsibleSection]: [
    {
      scenarioId: "collapsed",
      title: "默认折叠",
      description: "标题是独立触发按钮，内容折叠时卸载。",
      initialProps: { title: "解析说明", description: "只读扫描，不执行项目代码", expanded: false },
      Adapter: CollapsibleAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "expand", label: "点击标题展开", kind: "click", observable: "分组已展开" }],
      mode: "interactive",
    },
    {
      scenarioId: "expanded",
      title: "默认展开",
      description: "进入场景即展开，收起后焦点回到触发按钮。",
      initialProps: { title: "解析说明", expanded: true },
      Adapter: CollapsibleAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "collapse", label: "点击标题收起", kind: "click", observable: "分组已收起" }],
      mode: "interactive",
    },
    {
      scenarioId: "with-badge",
      title: "带徽标与描述",
      description: "标题行包含状态徽标，描述在标题下方。",
      initialProps: {
        title: "设计 Token",
        description: "来自 styles-tokens.css 的静态值",
        expanded: true,
        badge: "128",
        children: <DemoNote>Token 列表与主题覆盖说明。</DemoNote>,
      },
      Adapter: CollapsibleAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "collapse", label: "收起分组", kind: "click", observable: "分组已收起" }],
      mode: "interactive",
    },
    {
      scenarioId: "disabled",
      title: "禁用",
      description: "禁用态不响应展开/收起。",
      initialProps: { title: "锁定分组", expanded: false, disabled: true },
      Adapter: CollapsibleAdapter,
      contextRequirements: ["theme"],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "appearance-divided",
      title: "外观 C · 分隔线极简",
      description: "无卡片无背板，仅上下 1px 分隔线；箭头在标题左侧，展开旋转 90°，悬停标题与箭头转强调色。",
      initialProps: {
        title: "解析说明",
        description: "只读扫描，不执行项目代码",
        badge: "3",
        expanded: true,
        appearance: "divided",
      },
      Adapter: CollapsibleAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "collapse", label: "点击标题收起", kind: "click", observable: "分组已收起" }],
      mode: "interactive",
    },
    {
      scenarioId: "appearance-island",
      title: "外观 D · 浮岛分段",
      description: "18px 圆角浮卡 + 强调色渐变图标磁贴 + 圆角箭头底座；展开内容为内嵌柔底块。",
      initialProps: {
        title: "解析说明",
        description: "只读扫描，不执行项目代码",
        badge: "3",
        expanded: true,
        appearance: "island",
        icon: <Layers size={18} />,
      },
      Adapter: CollapsibleAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "collapse", label: "点击标题收起", kind: "click", observable: "分组已收起" }],
      mode: "interactive",
    },
  ],
  [PREVIEW_COMPONENT_ID.PrimarySideNav]: [
    {
      scenarioId: "rail",
      title: "A 图标轨",
      description: "62px 窄轨只显示图标，悬停出名称气泡，选中项柔底 + 强调色，设置沉底；点击切换页面。",
      initialProps: { appearance: "rail", value: "tasks" },
      Adapter: PrimarySideNavAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "select", label: "点击「文件」", kind: "click", observable: "导航切换到「文件」" }],
      mode: "interactive",
    },
    {
      scenarioId: "sidebar",
      title: "B 展开侧栏",
      description: "232px 侧栏：工作区身份卡 + 可折叠分类（工作区 / 系统）+ 引导线，选中项柔底不画竖线。",
      initialProps: { appearance: "sidebar", value: "tasks" },
      Adapter: PrimarySideNavAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "select", label: "点击「应用」", kind: "click", observable: "导航切换到「应用」" }],
      mode: "interactive",
    },
    {
      scenarioId: "island",
      title: "C 浮岛胶囊轨",
      description: "竖向胶囊 + 选中药丸弹性滑动 + 计数徽标（任务 12、文件 4、剪贴板 28、应用 9）。",
      initialProps: { appearance: "island", value: "tasks" },
      Adapter: PrimarySideNavAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "select", label: "点击「剪贴板」", kind: "click", observable: "导航切换到「剪贴板」" }],
      mode: "interactive",
    },
    {
      scenarioId: "sortable",
      title: "D 可拖拽侧栏",
      description: "拖动条目出现 2px 插入指示线，松手重排；聚焦条目后 Alt+↑/↓ 也可重排并播报。",
      initialProps: { appearance: "sortable", value: "tasks" },
      Adapter: PrimarySideNavAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "reorder", label: "拖动「任务」到「应用」下方", kind: "state", observable: "导航顺序更新为" }],
      mode: "interactive",
    },
  ],
};
