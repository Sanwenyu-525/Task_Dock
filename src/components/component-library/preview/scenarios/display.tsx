//! 展示型组件的预览场景。
//!
//! 展示型组件不强行增加交互：用色调、尺寸、空态、加载态等视觉变体验证；
//! 只有真实存在的 action 插槽才提供演示回调，并写入事件日志。

import type { ReactNode } from "react";
import { Check } from "lucide-react";

import {
  DataCard,
  EmptyState,
  PageHeader,
  WorkspaceState,
} from "../../../ui";
import type { PreviewAdapterProps, PreviewScenario } from "../types";
import { PREVIEW_COMPONENT_ID } from "../componentIds";
import { DemoButton, DemoNote, DemoStatus } from "../demoKit";

function EmptyStateAdapter({ props, log }: PreviewAdapterProps) {
  const size = (props.size as "sm" | "md" | "lg" | "fill" | undefined) ?? "md";
  const titleAs = props.titleAs === "h3" ? "h3" : "div";
  const showActions = props.showActions !== false;
  return (
    <div className="cl-demo-empty">
      <EmptyState
        title={typeof props.title === "string" ? props.title : "还没有组件"}
        hint={props.hint as ReactNode}
        framed={Boolean(props.framed)}
        size={size}
        titleAs={titleAs}
        action={
          showActions ? (
            <DemoButton variant="primary" onClick={() => log("空态主操作：接入项目")}>
              接入项目
            </DemoButton>
          ) : undefined
        }
        secondaryAction={
          showActions ? <DemoButton onClick={() => log("空态次操作：查看文档")}>查看接入文档</DemoButton> : undefined
        }
      />
      {showActions ? <DemoStatus label="最近操作" value="点击上方按钮写入日志" /> : null}
    </div>
  );
}

function WorkspaceStateAdapter({ props, log }: PreviewAdapterProps) {
  const kind = (props.kind as never) ?? "no-data";
  const appearance =
    props.appearance === "bar" || props.appearance === "floating" || props.appearance === "dashed"
      ? props.appearance
      : "default";
  return (
    <div className="cl-demo-state">
      <WorkspaceState
        kind={kind}
        title={typeof props.title === "string" ? props.title : "这里还没有组件"}
        hint={props.hint as ReactNode}
        density={props.density === "inline" ? "inline" : "block"}
        appearance={appearance}
        action={
          props.withAction ? (
            <DemoButton onClick={() => log("状态操作：重新扫描")}>重新扫描</DemoButton>
          ) : undefined
        }
      />
    </div>
  );
}

function PageHeaderAdapter({ props, log }: PreviewAdapterProps) {
  const titleAs = props.titleAs === "h1" ? "h1" : "h2";
  return (
    <div className="cl-demo-page-header">
      <PageHeader
        title={<span>{typeof props.title === "string" ? props.title : "组件库"}</span>}
        subtitle={props.subtitle as ReactNode}
        context={props.context as ReactNode}
        titleAs={titleAs}
        primary={
          props.withActions !== false ? (
            <DemoButton variant="primary" onClick={() => log("页面主操作：接入项目")}>
              接入项目
            </DemoButton>
          ) : undefined
        }
        secondary={
          props.withActions !== false ? <DemoButton onClick={() => log("页面次操作：刷新索引")}>刷新索引</DemoButton> : undefined
        }
      />
      {props.withActions !== false ? <DemoStatus label="最近操作" value="主/次操作均写入日志" /> : null}
    </div>
  );
}

function DataCardAdapter({ props, log }: PreviewAdapterProps) {
  const tone = (props.tone as "default" | "accent" | "success" | "warning" | "danger" | "muted" | undefined) ?? "default";
  return (
    <div className="cl-demo-data-card">
      <DataCard
        label={typeof props.label === "string" ? props.label : "组件总数"}
        value={props.value as ReactNode}
        description={props.description as ReactNode}
        tone={tone}
        loading={Boolean(props.loading)}
        action={
          props.withAction ? (
            <button type="button" className="cl-link" onClick={() => log("数据卡入口：查看明细")}>
              明细
            </button>
          ) : undefined
        }
      />
      {props.withAction ? <DemoStatus label="最近操作" value="点击「明细」写入日志" /> : null}
    </div>
  );
}

const ctx = ["theme", "locale"] as const;

export const displayScenarios: Record<string, PreviewScenario[]> = {
  [PREVIEW_COMPONENT_ID.StatusBadge]: [
    {
      scenarioId: "tones",
      title: "语义色调",
      description: "五档 tone 并排展示，颜色不是唯一语义。",
      initialProps: { tone: "success", children: "已同步" },
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "warning",
      title: "警告",
      description: "局部解析失败的警告徽标。",
      initialProps: { tone: "warning", children: "部分解析", icon: <span aria-hidden="true">!</span> },
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "size-sm",
      title: "紧凑尺寸",
      description: "size=sm，用于表格/列表行内。",
      initialProps: { tone: "info", size: "sm", children: "索引中" },
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "long-text",
      title: "长文案",
      description: "长状态文案允许换行，不撑破窄卡片。",
      initialProps: { tone: "danger", children: "扫描失败：根目录不可读，旧索引已保留" },
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
  ],
  [PREVIEW_COMPONENT_ID.EmptyState]: [
    {
      scenarioId: "basic",
      title: "基础空态",
      description: "标题 + 说明 + 主次操作。",
      initialProps: { title: "还没有组件", hint: "接入本地项目后会自动扫描组件目录。", size: "md" },
      Adapter: EmptyStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [
        { id: "primary", label: "点击「接入项目」", kind: "click", observable: "空态主操作：接入项目" },
        { id: "secondary", label: "点击「查看接入文档」", kind: "click", observable: "空态次操作：查看文档" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "framed",
      title: "添加类空态",
      description: "framed=true：虚线描边，与筛选为空区分。",
      initialProps: { title: "添加第一个组件源", hint: "选择本地项目目录开始扫描。", framed: true, size: "sm" },
      Adapter: EmptyStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "primary", label: "点击主操作", kind: "click", observable: "空态主操作" }],
      mode: "interactive",
    },
    {
      scenarioId: "page-lg",
      title: "页面级空态",
      description: "size=lg + h3 标题语义，用于整页空态。",
      initialProps: { title: "组件库还没有数据", hint: "接入项目或重新扫描后生成索引。", size: "lg", titleAs: "h3" },
      Adapter: EmptyStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "primary", label: "点击主操作", kind: "click", observable: "空态主操作" }],
      mode: "interactive",
    },
    {
      scenarioId: "no-title",
      title: "无标题",
      description: "只有一句说明的空态，不制造多余标题层级。",
      initialProps: { hint: "没有匹配的 Token，换个关键词试试。", size: "sm", showActions: false },
      Adapter: EmptyStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
  ],
  [PREVIEW_COMPONENT_ID.WorkspaceState]: [
    {
      scenarioId: "no-data",
      title: "无数据",
      description: "kind=no-data，说明为什么为空与下一步。",
      initialProps: { kind: "no-data", title: "这里还没有组件", hint: "先接入一个 React + TypeScript 项目。" },
      Adapter: WorkspaceStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "loading",
      title: "加载中",
      description: "aria-busy=true + polite live region。",
      initialProps: { kind: "loading", title: "正在读取组件索引…" },
      Adapter: WorkspaceStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "error-action",
      title: "错误与重试",
      description: "kind=error + 重试操作，点击写入日志。",
      initialProps: {
        kind: "error",
        title: "组件索引读取失败",
        hint: "旧索引仍可用；请检查数据源目录。",
        withAction: true,
      },
      Adapter: WorkspaceStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "retry", label: "点击「重新扫描」", kind: "click", observable: "状态操作：重新扫描" }],
      mode: "interactive",
    },
    {
      scenarioId: "permission-inline",
      title: "权限不足（行内）",
      description: "自动徽标「无权限」，行内密度。",
      initialProps: { kind: "permission", title: "无法读取该目录", density: "inline" },
      Adapter: WorkspaceStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "appearance-bar",
      title: "外观 B · 横向内联条",
      description: "左图标 + 中间双行文案 + 右侧主操作；柔底 + 1px 内描边，适合工具栏下方与列表顶部。",
      initialProps: {
        kind: "no-results",
        title: "没有匹配的结果",
        hint: "换个关键词，或清除筛选条件后重试",
        withAction: true,
        appearance: "bar",
      },
      Adapter: WorkspaceStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "retry", label: "点击「重新扫描」", kind: "click", observable: "状态操作：重新扫描" }],
      mode: "interactive",
    },
    {
      scenarioId: "appearance-floating",
      title: "外观 C · 柔光浮卡",
      description: "18px 圆角浮卡 + --shadow-overlay，强调色渐变图标磁贴，主操作居中。",
      initialProps: {
        kind: "no-results",
        title: "没有匹配的结果",
        hint: "换个关键词，或清除筛选条件后重试",
        withAction: true,
        appearance: "floating",
      },
      Adapter: WorkspaceStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "retry", label: "点击「重新扫描」", kind: "click", observable: "状态操作：重新扫描" }],
      mode: "interactive",
    },
    {
      scenarioId: "appearance-dashed",
      title: "外观 D · 虚线落区",
      description: "1.5px 虚线描边透明落区 + 圆形虚线图标，适合可被后续内容替换的占位位置。",
      initialProps: {
        kind: "no-results",
        title: "没有匹配的结果",
        hint: "换个关键词，或清除筛选条件后重试",
        withAction: true,
        appearance: "dashed",
      },
      Adapter: WorkspaceStateAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "retry", label: "点击「重新扫描」", kind: "click", observable: "状态操作：重新扫描" }],
      mode: "interactive",
    },
  ],
  [PREVIEW_COMPONENT_ID.WorkspacePanel]: [
    {
      scenarioId: "default",
      title: "默认内容",
      description: "标题 + 内容区独立滚动。",
      initialProps: {
        title: "组件详情",
        subtitle: "面板壳只做布局与三态",
        children: <DemoNote>内容区拥有独立滚动，不挤压页面。</DemoNote>,
      },
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "loading",
      title: "加载态",
      description: "state=loading 时用 WorkspaceState 兜底。",
      initialProps: { title: "组件索引", state: "loading" },
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "error",
      title: "错误态",
      description: "state=error，内容区不渲染 children。",
      initialProps: { title: "组件索引", state: "error", subtitle: "扫描失败，旧索引保留" },
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "empty-action",
      title: "空态与操作",
      description: "state=empty + 自定义 stateContent。",
      initialProps: {
        title: "组件索引",
        state: "empty",
        stateContent: <DemoNote>还没有组件；点击扫描生成索引。</DemoNote>,
      },
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
  ],
  [PREVIEW_COMPONENT_ID.PageHeader]: [
    {
      scenarioId: "default",
      title: "默认页头",
      description: "标题 + 副标题，无操作。",
      initialProps: { title: "组件库", subtitle: "浏览项目组件、Props、示例与设计规范", withActions: false },
      Adapter: PageHeaderAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "with-actions",
      title: "主次操作",
      description: "主操作与次操作都写入日志。",
      initialProps: { title: "组件库", subtitle: "接入项目或刷新索引", withActions: true },
      Adapter: PageHeaderAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [
        { id: "primary", label: "点击「接入项目」", kind: "click", observable: "页面主操作：接入项目" },
        { id: "secondary", label: "点击「刷新索引」", kind: "click", observable: "页面次操作：刷新索引" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "with-context",
      title: "带上下文",
      description: "标题上方展示 Eyebrow/面包屑。",
      initialProps: { title: "设计规范", context: <span className="cl-muted">组件库 / 设计规范</span> },
      Adapter: PageHeaderAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "long-title",
      title: "长标题",
      description: "长标题按容器换行，不挤占操作区。",
      initialProps: {
        title: "组件库与设计系统规范浏览工作台",
        subtitle: "包含组件、Token、主题、源码位置与使用位置",
      },
      Adapter: PageHeaderAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
  ],
  [PREVIEW_COMPONENT_ID.DataCard]: [
    {
      scenarioId: "default",
      title: "默认数据卡",
      description: "标题 + 数值 + 描述。",
      initialProps: { label: "组件总数", value: 25, description: "内置组件源" },
      Adapter: DataCardAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "tones",
      title: "状态色调",
      description: "success + 描述，语义色不替代文字。",
      initialProps: { label: "解析完整", value: "24 / 25", description: "1 项部分解析", tone: "success" },
      Adapter: DataCardAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "loading",
      title: "加载中",
      description: "加载态渲染骨架并 aria-busy，不用 0 冒充未知。",
      initialProps: { label: "组件总数", loading: true },
      Adapter: DataCardAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "no-value",
      title: "未知值",
      description: "value 未提供时渲染 —。",
      initialProps: { label: "存储占用", description: "尚未统计" },
      Adapter: DataCardAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "with-action",
      title: "带入口",
      description: "action 插槽点击写入日志。",
      initialProps: { label: "组件总数", value: 25, description: "查看明细", withAction: true },
      Adapter: DataCardAdapter,
      contextRequirements: [...ctx],
      expectedInteractions: [{ id: "action", label: "点击「明细」", kind: "click", observable: "数据卡入口：查看明细" }],
      mode: "interactive",
    },
  ],
};

/** 供场景选择器使用的徽标图标示例。 */
export const statusBadgeIcon = <Check size={12} aria-hidden="true" />;
