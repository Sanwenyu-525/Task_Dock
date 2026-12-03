//! 内置预览白名单的兼容出口。
//!
//! 唯一事实源已迁移到 `preview/registry.ts`（组件加载 + 场景 + interaction 声明）。
//! 本文件只保留旧导出名，避免历史测试/页面一次性全部改 import；新增代码请直接用
//! `preview/registry`。

export {
  LEGACY_PREVIEW_MIGRATIONS,
  PREVIEW_REGISTRY,
  PREVIEW_REGISTRY_BY_ID,
  defaultScenario,
  findScenario,
  previewEntryForAsset,
  type PreviewRegistryEntry,
} from "./preview/registry";
