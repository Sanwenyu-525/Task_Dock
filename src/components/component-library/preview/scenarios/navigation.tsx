//! 导航与折叠分组的预览场景。

import { useEffect, useState, type ReactNode } from "react";
import { Layers } from "lucide-react";

import { ChapterRow, CollapsibleSection, SectionNavigation, SectionTabs, VolumeRow } from "../../../ui";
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

const CHAPTER_ROWS = [
  { id: "c3", title: "第三章 雾中来客", words: "372 字", empty: false },
  { id: "c4", title: "番外 旧港来信", words: "345 字", empty: false },
  { id: "c5", title: "番外 旧港来信（残稿）", words: "未写", empty: true },
] as const;

/** 卷章行夹具：三行章节，点击任意行把「当前章」切过去，与小说概览里的交互一致。 */
function ChapterRowAdapter({ props, log }: PreviewAdapterProps) {
  const appearance =
    props.appearance === "outline" || props.appearance === "badge" ? props.appearance : "default";
  const [currentId, setCurrentId] = useState<string>("c4");
  useEffect(() => {
    setCurrentId(props.current === false ? "" : "c4");
  }, [props.current]);
  const currentRow = CHAPTER_ROWS.find((row) => row.id === currentId);
  return (
    <div className="cl-demo-chapter-row">
      <div className="cl-demo-panel">
        <ul className="cl-demo-chapter-row-list" aria-label="章节列表">
          {CHAPTER_ROWS.map((row) => (
            <li key={row.id}>
              <ChapterRow
                title={row.title}
                words={row.words}
                empty={row.empty}
                current={currentId === row.id}
                appearance={appearance}
                onClick={() => {
                  setCurrentId(row.id);
                  log(`当前章切换到「${row.title}」`);
                }}
              />
            </li>
          ))}
        </ul>
      </div>
      <DemoStatus label="当前章" value={currentRow ? currentRow.title : "—"} />
    </div>
  );
}

const ctx = ["theme", "locale"] as const;

const VOLUME_ROWS = [
  { id: "v2", title: "第二卷 雾港迷局", meta: "1 章 · 372 字", active: false },
  { id: "v0", title: "未分卷 / 分卷未知", meta: "2 章 · 345 字", active: true },
] as const;

/** 卷行夹具：两卷，含当前章的「未分卷」折叠时出现箭头底座弱提示 + 圆点，展开即消失。 */
function VolumeRowAdapter({ props, log }: PreviewAdapterProps) {
  const initialExpanded = typeof props.expanded === "boolean" ? props.expanded : true;
  const [openMap, setOpenMap] = useState<Record<string, boolean>>(() => ({
    v2: initialExpanded,
    v0: initialExpanded,
  }));
  useEffect(() => {
    if (typeof props.expanded === "boolean") {
      setOpenMap({ v2: props.expanded, v0: props.expanded });
    }
  }, [props.expanded]);
  const activeOpen = openMap.v0 ?? true;
  return (
    <div className="cl-demo-volume-row">
      <div className="cl-demo-panel">
        <ul className="cl-demo-volume-row-list" aria-label="卷列表">
          {VOLUME_ROWS.map((volume) => {
            const isOpen = openMap[volume.id] ?? true;
            return (
              <li key={volume.id}>
                <VolumeRow
                  title={volume.title}
                  meta={volume.meta}
                  expanded={isOpen}
                  active={volume.active}
                  controlsId={`cl-demo-volume-${volume.id}`}
                  onToggle={() => {
                    setOpenMap((prev) => ({ ...prev, [volume.id]: !(prev[volume.id] ?? true) }));
                    log(isOpen ? `卷「${volume.title}」已折叠` : `卷「${volume.title}」已展开`);
                  }}
                />
              </li>
            );
          })}
        </ul>
      </div>
      <DemoStatus label="卷行状态" value={`未分卷 / 分卷未知 · ${activeOpen ? "展开" : "折叠"}`} />
    </div>
  );
}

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
      description: "两项面板切换，选中指示线由 useTabStrip 驱动；未选中项悬停显示文字下方 2px 短横线，不铺悬停底色。",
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
  [PREVIEW_COMPONENT_ID.ChapterRow]: [
    {
      scenarioId: "default",
      title: "外观 A · 基础基线",
      description: "柔底 + 强调圆点：悬停铺柔底，当前章 10% 强调柔底 + 强调圆点 + 标题 600。",
      initialProps: { current: true },
      Adapter: ChapterRowAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "select", label: "点击「第三章 雾中来客」", kind: "click", observable: "当前章切换到「第三章 雾中来客」" }],
      mode: "interactive",
    },
    {
      scenarioId: "outline",
      title: "外观 C · 描边胶囊（小说概览在用）",
      description: "悬停 30% 强调描边 + 5% 轻染；当前章 100% 强调描边 + 柔底 + 强调圆点；选中后再悬停底色加深到 16%。",
      initialProps: { current: true, appearance: "outline" },
      Adapter: ChapterRowAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "select", label: "点击「第三章 雾中来客」", kind: "click", observable: "当前章切换到「第三章 雾中来客」" }],
      mode: "interactive",
    },
    {
      scenarioId: "badge",
      title: "外观 D · 当前章徽标",
      description: "悬停 5% 强调轻染；当前章渐变柔底（14% → 5% → 透明）+ 22% 内描边 + 光环圆点 + 右侧「当前」徽标。",
      initialProps: { current: true, appearance: "badge" },
      Adapter: ChapterRowAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "select", label: "点击「第三章 雾中来客」", kind: "click", observable: "当前章切换到「第三章 雾中来客」" }],
      mode: "interactive",
    },
  ],
  [PREVIEW_COMPONENT_ID.VolumeRow]: [
    {
      scenarioId: "round-base",
      title: "外观 D · 箭头圆底座（小说概览在用）",
      description: "悬停只点亮 20px 圆形箭头底座 + 卷名转强调色，不铺整行；折叠含当前章的卷（第二行）后箭头底座常驻弱提示 + 卷名前圆点，展开即消失。",
      initialProps: { expanded: true },
      Adapter: VolumeRowAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [
        { id: "collapse", label: "点击「未分卷 / 分卷未知」折叠", kind: "click", observable: "卷「未分卷 / 分卷未知」已折叠" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "collapsed-hint",
      title: "折叠态弱提示",
      description: "初始即折叠：含当前章的卷只在箭头底座给 --accent-soft 常驻 + 20% 内描边，卷名前出现 5px 强调圆点；不含当前章的卷保持普通折叠态。",
      initialProps: { expanded: false },
      Adapter: VolumeRowAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [
        { id: "expand", label: "点击「未分卷 / 分卷未知」展开", kind: "click", observable: "卷「未分卷 / 分卷未知」已展开" },
      ],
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
