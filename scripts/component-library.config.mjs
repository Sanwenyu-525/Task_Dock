//! 组件资产发现配置：扫描根目录与排除规则。
//!
//! 只控制源码范围，不执行任何项目脚本。路径均相对仓库根。

export const COMPONENT_LIBRARY_CONFIG = {
  version: "v3/1",
  scannerVersion: "ts-ast/2",
  roots: ["src/components", "src/workbench"],
  /** 公共导出事实源；用于 visibility=public 判定。 */
  publicIndexes: ["src/components/ui/index.ts"],
  /**
   * 受控业务预览：只有登记了静态 Adapter、演示数据与无副作用回调的资产才可提升预览能力。
   * 键必须使用 `相对路径#符号`，避免同名组件误授权。
   */
  controlledPreviews: {
    "src/components/files/FileList.tsx#FileList": {
      capability: "interactive",
      reason: "受控宿主：内存演示数据，无文件系统/Store 写入",
    },
  },
  exclude: [
    "**/*.test.ts",
    "**/*.test.tsx",
    "**/*.spec.ts",
    "**/*.spec.tsx",
    "**/*.stories.ts",
    "**/*.stories.tsx",
    "**/__tests__/**",
    "**/__mocks__/**",
    "**/fixtures/**",
    "**/mocks/**",
    "**/component-library/preview/**",
    "**/component-library/previewFixtures.tsx",
    "**/component-library/previewHarness.tsx",
    "**/component-library/previewRegistry.tsx",
    "**/src/test/**"
  ]
};
