//! IPC 数据契约（DTO）barrel。
//!
//! 约束：本文件只做汇总，具体类型按域放在 `models/` 下；不 import `bridge.ts`（避免环）。
//! 新增契约直接加到对应域文件，不在本文件堆类型。

export * from "./models/tasks";
export * from "./models/focus";
export * from "./models/agents";
export * from "./models/settings";
export * from "./models/clipboard-core";
export * from "./models/clipboard-ops";
export * from "./models/phrases";
export * from "./models/tts";
export * from "./models/data";
export * from "./models/diagnostics-perf";
export * from "./models/actions";
export * from "./models/workspace";
export * from "./models/planning";
export * from "./models/shared-agents";
export * from "./models/scenes";
export * from "./models/grouping";
export * from "./models/shelf";
export * from "./models/file-ops";
export * from "./models/workflows";
export * from "./models/diagnostics";
export * from "./models/mobile";
export * from "./models/dev-workbench";
export * from "./models/project-content";
export * from "./models/workbench-nav";
export * from "./models/android";
export * from "./models/file-workspace";
export * from "./models/knowledge";
export * from "./models/capability-workspace";
export * from "./models/project-hub";
export * from "./models/novel-sources";
