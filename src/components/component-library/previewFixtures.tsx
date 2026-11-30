//! 内置组件的预览夹具（fixture）。
//!
//! 这里只提供「让组件能真实渲染」所必需的上下文，不复制组件实现、不改组件样式。
//! 需要外部宿主的组件（Dialog / Popover）用小型适配器承载交互，避免在网格里
//! 直接挂一个默认关闭的浮层导致卡片空白。

import { useRef, useState, type ReactNode } from "react";

import { ConfirmDialog, Dialog, Popover, SectionNavigation, SectionTabs } from "../ui";

export interface PreviewFixture {
  props: Record<string, unknown>;
  /** 需要自管状态的组件用适配器替代默认渲染。 */
  Adapter?: () => ReactNode;
}

function DemoButton({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  return (
    <button type="button" className="btn cl-demo-trigger" onClick={onClick}>
      {children}
    </button>
  );
}

function DialogAdapter() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DemoButton onClick={() => setOpen(true)}>打开对话框</DemoButton>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="示例对话框"
        footer={<DemoButton onClick={() => setOpen(false)}>关闭</DemoButton>}
      >
        <p className="cl-demo-text">Dialog 的真实渲染：焦点陷阱、Escape 与遮罩都由公共弹层栈处理。</p>
      </Dialog>
    </>
  );
}

function ConfirmDialogAdapter() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DemoButton onClick={() => setOpen(true)}>打开确认框</DemoButton>
      <ConfirmDialog
        open={open}
        title="删除这个组件源？"
        detail="仅删除索引，不会改动源目录。"
        confirmLabel="删除索引"
        danger
        onConfirm={() => setOpen(false)}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}

function PopoverAdapter() {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <DemoButton onClick={() => setOpen((value) => !value)}>打开弹层</DemoButton>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef}>
        <div className="cl-demo-pop">锚定弹层内容</div>
      </Popover>
    </>
  );
}

function TabsAdapter() {
  const [activeId, setActiveId] = useState("components");
  return (
    <SectionTabs
      items={[
        { id: "components", label: "组件" },
        { id: "tokens", label: "设计规范" },
      ]}
      activeId={activeId}
      onChange={setActiveId}
      aria-label="示例分页"
      idPrefix="cl-demo-tabs"
      size="sm"
    />
  );
}

function NavAdapter() {
  const [activeId, setActiveId] = useState("components");
  return (
    <SectionNavigation
      items={[
        { id: "components", label: "组件" },
        { id: "tokens", label: "设计规范" },
      ]}
      activeId={activeId}
      onSelect={setActiveId}
      aria-label="示例导航"
      size="sm"
    />
  );
}

const SELECT_OPTIONS = [
  { value: "sm", label: "紧凑" },
  { value: "md", label: "标准" },
  { value: "lg", label: "宽松" },
];

const MENU_ITEMS = [
  { key: "rename", label: "重命名" },
  { key: "duplicate", label: "复制一份" },
  { key: "delete", label: "删除", danger: true },
];

export const PREVIEW_FIXTURES: Record<string, PreviewFixture> = {
  Select: {
    props: { value: "md", options: SELECT_OPTIONS, ariaLabel: "尺寸" },
  },
  Combobox: {
    props: { value: "", options: SELECT_OPTIONS, ariaLabel: "选择尺寸", placeholder: "搜索尺寸" },
  },
  NumberInput: {
    props: { value: 3, min: 0, max: 99, ariaLabel: "数量", showSteppers: true },
  },
  SearchField: {
    props: { value: "", ariaLabel: "示例搜索框", placeholder: "搜索组件…" },
  },
  DatePicker: {
    props: { value: "2026-11-29", ariaLabel: "选择日期", clearable: true },
  },
  DateTimePicker: {
    props: { value: "2026-11-29 20:30", ariaLabel: "选择时间", clearable: true },
  },
  Checkbox: {
    props: { checked: true, label: "启用通知" },
  },
  Switch: {
    props: { checked: true, label: "自动保存" },
  },
  SplitButton: {
    props: {
      label: "新建",
      menuItems: MENU_ITEMS,
      menuAriaLabel: "更多新建方式",
      onQuickAction: () => undefined,
    },
  },
  Dialog: { props: {}, Adapter: DialogAdapter },
  ConfirmDialog: { props: {}, Adapter: ConfirmDialogAdapter },
  Popover: { props: {}, Adapter: PopoverAdapter },
  DropdownMenu: {
    props: {
      // DropdownMenu 的 triggerProps 含 `expanded`（非 DOM 属性）：转成 aria-expanded 再落到原生按钮。
      trigger: ({ expanded, ...triggerProps }: { expanded?: boolean } & Record<string, unknown>) => (
        <button type="button" className="btn" {...triggerProps} aria-expanded={expanded}>
          更多操作
        </button>
      ),
      items: MENU_ITEMS,
      menuLabel: "示例菜单",
    },
  },
  Tooltip: {
    props: {
      content: "提示文案",
      children: <span className="cl-demo-trigger">悬停查看提示</span>,
    },
  },
  SectionTabs: { props: {}, Adapter: TabsAdapter },
  SectionNavigation: { props: {}, Adapter: NavAdapter },
  StatusBadge: {
    props: { tone: "success", children: "已同步" },
  },
  EmptyState: {
    props: {
      title: "还没有组件",
      hint: "接入本地项目后会自动扫描组件目录。",
      action: <DemoButton>接入项目</DemoButton>,
    },
  },
  WorkspaceState: {
    props: { kind: "no-data", title: "这里还没有组件", hint: "先接入一个 React + TypeScript 项目。" },
  },
  WorkspacePanel: {
    props: {
      title: "组件详情",
      subtitle: "面板壳只做布局与三态",
      children: <p className="cl-demo-text">内容区拥有独立滚动，不挤压页面。</p>,
    },
  },
  PageHeader: {
    props: {
      title: "组件库",
      subtitle: "浏览项目组件、Props、示例与设计规范",
      primary: <DemoButton>接入项目</DemoButton>,
    },
  },
  DataCard: {
    props: { label: "组件总数", value: 25, description: "内置组件源" },
  },
  CollapsibleSection: {
    props: {
      title: "解析说明",
      description: "只读扫描，不执行项目代码",
      defaultExpanded: true,
      children: <p className="cl-demo-text">Props 来自 TypeScript 类型声明，未解析的字段会标记为 partial。</p>,
    },
  },
  AgentIcon: { props: { size: 32 } },
  PointerClickIcon: { props: { size: 32 } },
};
