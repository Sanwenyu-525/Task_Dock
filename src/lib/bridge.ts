//! 与 Tauri 后端的类型化桥接层（barrel）。
//!
//! 2026-12-13（P0-5）：实现按域拆到 `./bridge/*`（域清单见下），本文件只做聚合。
//! 之所以拆：单文件 3837 行既过不了体积门禁，也没法按域审阅 IPC 出口；
//! 导出名与命令一律保持原样，所有调用方继续 `import { x } from "../lib/bridge"`。
//!
//! 域：tasks / agents / agentPlanning / clipboard / files / shelf / shelfDrag / novel / workbench / project / capability / capture / notifications / workflow / projection / mobile / system

export * from "./contracts/models";
export * from "./bridge/tasks";
export * from "./bridge/focus";
export * from "./bridge/agents";
export * from "./bridge/agentPlanning";
export * from "./bridge/clipboard";
export * from "./bridge/files";
export * from "./bridge/shelf";
export * from "./bridge/shelfDrag";
export * from "./bridge/novel";
export * from "./bridge/workbench";
export * from "./bridge/project";
export * from "./bridge/capability";
export * from "./bridge/desktopLayer";
export * from "./bridge/desktopLayerDrawer";
export * from "./bridge/capture";
export * from "./bridge/notifications";
export * from "./bridge/workflow";
export * from "./bridge/projection";
export * from "./bridge/mobile";
export * from "./bridge/system";
export * from "./bridge/desktopShell";
export * from "./bridge/desktopShellAppearance";
export * from "./bridge/desktopShellBanner";
export * from "./bridge/desktopShellTaskView";
export { readEditorFile, saveEditorFile, type EditorFileRead } from "./filesWorkspace/editorIo";
