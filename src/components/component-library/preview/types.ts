//! 交互式预览的统一契约。
//!
//! 一个组件可以有多个「场景」：每个场景提供受信任的初始 Props、可选 Adapter、
//! 运行上下文需求与期望交互。场景必须落在真实组件上，Adapter 只负责宿主生命周期。

import type { ComponentType, ReactNode } from "react";

/** 组件的预览交互等级；必须显式声明，不允许缺省猜测。 */
export type PreviewInteractionKind = "interactive" | "display-only";

/** 场景自身的运行模式。 */
export type PreviewScenarioMode = "interactive" | "display" | "runtime";

/** 预览运行所需上下文；用于预览宿主自检与文档化，不是装饰字段。 */
export type PreviewContextRequirement =
  | "theme" // design tokens / data-theme
  | "portal" // createPortal to body or dialog mask
  | "overlay-stack" // Escape / outside-press ordering
  | "locale" // global i18n store
  | "host-state"; // component needs controlled local state

/** 期望用户完成的可观察交互。 */
export interface PreviewInteraction {
  id: string;
  /** 展示给用户的操作提示，例如「选择「标准」」。 */
  label: string;
  kind: "click" | "input" | "keyboard" | "hover" | "focus" | "state";
  /** 交互后应出现的可见文本/状态；自动化测试据此断言。 */
  observable: string;
}

/** Adapter 的固定入参；所有演示反馈必须走 `log` 或 `setProp`。 */
export interface PreviewAdapterProps {
  props: Record<string, unknown>;
  log: (message: string) => void;
  setProp: (name: string, value: unknown) => void;
}

/** 单个预览场景。 */
export interface PreviewScenario {
  scenarioId: string;
  title: string;
  description: string;
  initialProps: Record<string, unknown>;
  Adapter?: ComponentType<PreviewAdapterProps>;
  contextRequirements: PreviewContextRequirement[];
  expectedInteractions: PreviewInteraction[];
  mode: PreviewScenarioMode;
}

/** 一个已注册预览组件。 */
export interface PreviewComponentEntry {
  /** 稳定组件 ID（source:path#symbol）；预览匹配以此为准。 */
  componentId: string;
  /** 稳定 ID 对应的声明路径；用于旧 Manifest 迁移与身份校验。 */
  modulePath: string;
  name: string;
  /** 只允许静态字面量 import；由 registry.ts 提供。 */
  load: () => Promise<{ default: ComponentType<any> }>;
  interaction: PreviewInteractionKind;
  scenarios: PreviewScenario[];
  /** 是否开放 Props Playground。 */
  playground: boolean;
  /** 是否在目录卡片渲染默认场景。 */
  cardPreview: boolean;
}

/** 交互事件日志条目。 */
export interface PreviewLogEntry {
  id: number;
  text: string;
}

/** 由 Adapter / 受控绑定生成的可见反馈。 */
export type PreviewLogger = (message: string) => void;

/** 受信任的场景夹具：可包含 ReactNode、函数与复杂对象。 */
export type PreviewNode = ReactNode;
