//! 菜单、分裂按钮与提示的预览场景。
//!
//! 所有菜单项都带真实 `onSelect`，点击后写入事件日志；不允许空回调。

import { useState } from "react";
import { Copy, ExternalLink, FolderInput, Pencil, Star, Trash2 } from "lucide-react";

import { DropdownMenu, SplitButton, type DropdownMenuItem } from "../../../ui";
import type { PreviewAdapterProps, PreviewScenario } from "../types";
import { PREVIEW_COMPONENT_ID } from "../componentIds";
import { DemoNote, DemoStatus, demoMenuItems, demoRadioItems } from "../demoKit";

/** 菜单外观变体（B 浮岛双行 / D 图标磁贴面板）共用样例：与 A 经典列表同一组动作。 */
function appearanceMenuItems(log: (message: string) => void): DropdownMenuItem[] {
  const act = (label: string) => () => log(`菜单项「${label}」已执行`);
  return [
    { key: "open", label: "打开", icon: <ExternalLink size={14} />, onSelect: act("打开") },
    { key: "rename", label: "重命名", icon: <Pencil size={14} />, description: "修改文件名或任务标题", onSelect: act("重命名") },
    { key: "copy-path", label: "复制路径", icon: <Copy size={14} />, trailing: "Ctrl+C", description: "复制完整路径到剪贴板", onSelect: act("复制路径") },
    { key: "move", label: "移动到…", icon: <FolderInput size={14} />, description: "选择另一个工作区目录", onSelect: act("移动到") },
    { key: "separator", separator: true },
    { key: "star", label: "收藏", icon: <Star size={14} />, onSelect: act("收藏") },
    { key: "delete", label: "删除", icon: <Trash2 size={14} />, danger: true, onSelect: act("删除") },
  ];
}

function DropdownAdapter({ props, log }: PreviewAdapterProps) {
  const disabled = Boolean(props.disabled);
  const radio = Boolean(props.radio);
  const appearance = props.appearance === "island" || props.appearance === "grid" ? props.appearance : undefined;
  const [density, setDensity] = useState("standard");
  const [hidden, setHidden] = useState(false);
  const baseItems: DropdownMenuItem[] = props.cascade ? [
    { key: "view", label: "查看", children: [
      ...demoRadioItems(log, density, setDensity),
      { key: "view-separator", separator: true },
      { key: "hidden", label: "显示隐藏文件", checkbox: true, checked: hidden,
        onSelect: () => { setHidden(!hidden); log(hidden ? "隐藏文件已隐藏" : "隐藏文件已显示"); } },
    ] },
    { key: "new", label: "新建", children: [
      { key: "folder", label: "文件夹", onSelect: () => log("新建文件夹已执行") },
      { key: "document", label: "文档", children: [
        { key: "markdown", label: "Markdown", onSelect: () => log("新建 Markdown 已执行") },
      ] },
    ] },
  ] : (props.items as DropdownMenuItem[] | undefined) ?? (appearance ? appearanceMenuItems(log) : demoMenuItems(log));
  const items: DropdownMenuItem[] = radio
    ? demoRadioItems(log, density, setDensity)
    : baseItems.map((item) =>
        item.separator || item.children
          ? item
          : {
              ...item,
              onSelect: () => {
                log(`菜单项「${item.label}」已执行`);
              },
            },
      );

  return (
    <div className="cl-demo-menu">
      <DropdownMenu
        items={items}
        menuLabel={typeof props.menuLabel === "string" ? props.menuLabel : "示例菜单"}
        appearance={appearance}
        menuMinWidth={typeof props.menuMinWidth === "number" ? props.menuMinWidth : undefined}
        disabled={disabled}
        onOpenChange={(open) => log(open ? "菜单已展开" : "菜单已收起")}
        trigger={({ ref, expanded, onClick, onKeyDown }) => (
          <button
            ref={ref}
            type="button"
            className="btn sm"
            aria-haspopup="menu"
            aria-expanded={expanded}
            disabled={disabled}
            onClick={onClick}
            onKeyDown={onKeyDown}
          >
            更多操作
          </button>
        )}
      />
      <DemoStatus label="当前密度" value={radio ? density : "—"} />
      <DemoNote>点击菜单项会写入事件日志；Escape 只关闭本层菜单。</DemoNote>
    </div>
  );
}

function SplitButtonAdapter({ props, log }: PreviewAdapterProps) {
  const [status, setStatus] = useState("等待操作");
  const disabled = Boolean(props.disabled);
  const busy = Boolean(props.busy);
  const label = typeof props.label === "string" ? props.label : "新建";
  const variant = props.variant === "primary" ? "primary" : "secondary";
  const size = props.size === "md" ? "md" : "sm";
  const appearance = props.appearance === "island" ? "island" : "default";

  const items: DropdownMenuItem[] = (props.menuItems as DropdownMenuItem[] | undefined)?.map((item) =>
    item.separator || item.children
      ? item
      : {
          ...item,
          onSelect: () => {
            setStatus(`已选择「${item.label}」`);
            log(`快捷菜单：${item.label}`);
          },
        },
  ) ?? demoMenuItems(log).map((item) =>
    item.separator || item.children
      ? item
      : {
          ...item,
          onSelect: () => {
            setStatus(`已选择「${item.label}」`);
            log(`快捷菜单：${item.label}`);
          },
        },
  );

  return (
    <div className="cl-demo-split">
      <SplitButton
        label={label}
        variant={variant}
        size={size}
        appearance={appearance}
        disabled={disabled}
        busy={busy}
        menuItems={items}
        menuLabel="示例菜单"
        menuAriaLabel="更多新建方式"
        onQuickAction={() => {
          setStatus("主操作已执行：已创建草稿");
          log("快捷操作：已创建草稿");
        }}
      />
      <DemoStatus label="最近结果" value={status} />
    </div>
  );
}

function TooltipScenarioBody({ variant }: { variant: "span" | "button" }) {
  return (
    <div className="cl-demo-tooltip">
      {variant === "button" ? (
        <button type="button" className="btn sm">
          聚焦或悬停查看提示
        </button>
      ) : (
        <span className="cl-demo-trigger cl-demo-tooltip-target">悬停查看提示</span>
      )}
    </div>
  );
}

const menuContext = ["theme", "portal", "overlay-stack", "locale"] as const;

export const overlayMenuScenarios: Record<string, PreviewScenario[]> = {
  [PREVIEW_COMPONENT_ID.DropdownMenu]: [
    {
      scenarioId: "cascade",
      title: "级联菜单",
      description: "延迟悬停与三级展开，复选开关独立于单选；左右键及 Escape 逐层返回。",
      initialProps: { menuLabel: "级联菜单", cascade: true },
      Adapter: DropdownAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [
        { id: "open-submenu", label: "展开「查看」并选择「显示隐藏文件」", kind: "click", observable: "隐藏文件已显示" },
        { id: "nested", label: "展开「新建」「文档」，选择「Markdown」", kind: "click", observable: "新建 Markdown 已执行" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "default",
      title: "默认菜单",
      description: "常规操作菜单，含危险项与分隔线。",
      initialProps: { menuLabel: "示例菜单", disabled: false },
      Adapter: DropdownAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [
        { id: "open", label: "点击「更多操作」", kind: "click", observable: "重命名" },
        { id: "select", label: "选择「重命名」", kind: "click", observable: "菜单项「重命名」已执行" },
        { id: "escape", label: "按 Escape", kind: "keyboard", observable: "菜单已收起" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "radio",
      title: "单选菜单",
      description: "menuitemradio + aria-checked，选择后切换勾选。",
      initialProps: { menuLabel: "视图密度", radio: true },
      Adapter: DropdownAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [{ id: "select", label: "选择「紧凑」", kind: "click", observable: "compact" }],
      mode: "interactive",
    },
    {
      scenarioId: "disabled-item",
      title: "禁用项",
      description: "危险项禁用，不可点击。",
      initialProps: { menuLabel: "禁用项", items: demoMenuItemsForDisplay() },
      Adapter: DropdownAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [{ id: "select", label: "选择「复制一份」", kind: "click", observable: "已执行" }],
      mode: "interactive",
    },
    {
      scenarioId: "long-list",
      title: "长菜单",
      description: "8 项菜单，超出高度时内部滚动。",
      initialProps: { menuLabel: "长菜单", items: longMenuItems() },
      Adapter: DropdownAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [{ id: "select", label: "选择最后一项", kind: "click", observable: "已执行" }],
      mode: "interactive",
    },
    {
      scenarioId: "appearance-island",
      title: "外观 B · 浮岛双行",
      description: "大圆角浮岛 + 图标磁贴 + 标题与一行副文，动作与经典列表相同。",
      initialProps: { menuLabel: "对象操作", appearance: "island" },
      Adapter: DropdownAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [{ id: "select", label: "选择「收藏」", kind: "click", observable: "菜单项「收藏」已执行" }],
      mode: "interactive",
    },
    {
      scenarioId: "appearance-grid",
      title: "外观 D · 图标磁贴面板",
      description: "2 列图标磁贴网格，方向键在网格内移动，最近/选中态强调描边。",
      initialProps: { menuLabel: "对象操作", appearance: "grid", menuMinWidth: 320 },
      Adapter: DropdownAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [{ id: "select", label: "选择「复制路径」", kind: "click", observable: "菜单项「复制路径」已执行" }],
      mode: "interactive",
    },
    {
      scenarioId: "disabled",
      title: "整体禁用",
      description: "触发器禁用，不展开菜单。",
      initialProps: { menuLabel: "禁用菜单", disabled: true },
      Adapter: DropdownAdapter,
      contextRequirements: ["theme", "locale"],
      expectedInteractions: [],
      mode: "display",
    },
  ],
  [PREVIEW_COMPONENT_ID.SplitButton]: [
    {
      scenarioId: "secondary",
      title: "次级样式",
      description: "主操作与菜单都可执行；结果写入状态行与日志。",
      initialProps: { label: "新建", variant: "secondary", size: "sm" },
      Adapter: SplitButtonAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [
        { id: "main", label: "点击主按钮「新建」", kind: "click", observable: "已创建草稿" },
        { id: "menu", label: "展开菜单并选择「复制一份」", kind: "click", observable: "已选择「复制一份」" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "primary",
      title: "主按钮样式",
      description: "primary 变体沿用主按钮色。",
      initialProps: { label: "新建项目", variant: "primary", size: "md" },
      Adapter: SplitButtonAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [{ id: "main", label: "点击主按钮", kind: "click", observable: "已创建草稿" }],
      mode: "interactive",
    },
    {
      scenarioId: "appearance-island",
      title: "外观 C · 浮岛渐变",
      description: "两段共享强调色渐变实底与浮起投影，中间半透明白色分隔线；主操作与菜单行为不变。",
      initialProps: { label: "新建任务", appearance: "island", variant: "secondary", size: "md" },
      Adapter: SplitButtonAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [
        { id: "main", label: "点击主按钮「新建任务」", kind: "click", observable: "已创建草稿" },
        { id: "menu", label: "展开菜单并选择「复制一份」", kind: "click", observable: "已选择「复制一份」" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "busy",
      title: "处理中",
      description: "busy 时主按钮显示加载图标并禁用。",
      initialProps: { label: "保存中", busy: true },
      Adapter: SplitButtonAdapter,
      contextRequirements: [...menuContext],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "disabled",
      title: "禁用",
      description: "整体禁用，两段都不响应。",
      initialProps: { label: "新建", disabled: true },
      Adapter: SplitButtonAdapter,
      contextRequirements: ["theme", "locale"],
      expectedInteractions: [],
      mode: "display",
    },
  ],
  [PREVIEW_COMPONENT_ID.Tooltip]: [
    {
      scenarioId: "top",
      title: "上方提示",
      description: "悬停或聚焦触发；离开即消失。",
      initialProps: {
        content: "提示文案",
        children: <TooltipScenarioBody variant="span" />,
      },
      contextRequirements: ["theme", "portal"],
      expectedInteractions: [
        { id: "hover", label: "悬停触发元素", kind: "hover", observable: "提示文案" },
        { id: "leave", label: "移出触发元素", kind: "hover", observable: "提示已关闭" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "bottom-button",
      title: "下方提示（可聚焦）",
      description: "聚焦按钮也会显示提示，验证键盘可达。",
      initialProps: {
        content: "保存当前修改",
        placement: "bottom",
        children: <TooltipScenarioBody variant="button" />,
      },
      contextRequirements: ["theme", "portal"],
      expectedInteractions: [{ id: "focus", label: "Tab 聚焦按钮", kind: "focus", observable: "保存当前修改" }],
      mode: "interactive",
    },
    {
      scenarioId: "long-content",
      title: "长提示",
      description: "maxWidth=240，长文案在气泡内换行。",
      initialProps: {
        content: "这是一段较长的提示文案，用于验证气泡最大宽度与换行，不会撑出窗口边界。",
        children: <TooltipScenarioBody variant="span" />,
      },
      contextRequirements: ["theme", "portal"],
      expectedInteractions: [{ id: "hover", label: "悬停", kind: "hover", observable: "不会撑出窗口边界" }],
      mode: "interactive",
    },
  ],
};

function demoMenuItemsForDisplay(): DropdownMenuItem[] {
  return [
    { key: "rename", label: "重命名" },
    { key: "duplicate", label: "复制一份" },
    { key: "separator", separator: true },
    { key: "delete", label: "删除", danger: true, disabled: true },
  ];
}

function longMenuItems(): DropdownMenuItem[] {
  return [
    { key: "a", label: "新建任务" },
    { key: "b", label: "新建文档" },
    { key: "c", label: "新建画布" },
    { key: "d", label: "从模板创建" },
    { key: "e", label: "导入文件" },
    { key: "f", label: "从剪贴板创建" },
    { key: "g", label: "批量创建" },
    { key: "h", label: "高级设置" },
  ];
}
