//! 组件资产发现配置：扫描根目录与排除规则。
//!
//! 只控制源码范围，不执行任何项目脚本。路径均相对仓库根。

export const COMPONENT_LIBRARY_CONFIG = {
  version: "v3/1",
  scannerVersion: "ts-ast/3",
  roots: ["src"],
  styleDescriptions: {
    "src/components/files/text-font-size-control.css": {
      ".fw-text-font-size-control": "在文件预览和编辑器工具栏中，将字号减小按钮、当前字号和增大按钮水平紧凑排列。",
      ".fw-text-font-size-label": "设置字号按钮内 A− 和 A+ 标签的字级、字重与字距。",
      ".fw-text-font-size-value": "居中显示当前阅读字号，以等宽数字和最小宽度保持读数稳定。",
      ".fw-text-editor-status": "在文本编辑器底部将状态信息与阅读字号控件分列两端。",
    },
  },
  /** 分类修正：按稳定键指定语义分类，避免新组件落到 unknown。 */
  categories: {
    "src/components/ui/GroupBoardSection.tsx#GroupBoardCard": "layout",
    "src/components/ui/GroupBoardSection.tsx#GroupBoardSunken": "layout",
    "src/components/ui/BootSplash.tsx#BootSplash": "feedback",
  },
  /** 公共导出事实源；用于 visibility=public 判定。 */
  publicIndexes: ["src/components/ui/index.ts"],
  thumbnailComponents: [
    "src/components/files/FileList.tsx#FileList",
    "src/components/clipboard/ClipboardItemCard.tsx#ClipboardItemCard",
    "src/components/clipboard/ClipboardGroupCard.tsx#ClipboardGroupCard",
    "src/components/shelf/ShelfPanel.tsx#ShelfPanel",
    "src/components/Toast.tsx#Toast",
  ],
  /**
   * 受控业务预览：只有登记了静态 Adapter、演示数据与无副作用回调的资产才可提升预览能力。
   * 键必须使用 `相对路径#符号`，避免同名组件误授权。
   */
  controlledPreviews: {
    "src/components/files/FilePaneMenu.tsx#FilePaneMenu": {
      capability: "interactive",
      reason: "真实文件窗格菜单宿主与菜单构造，动作只改内存场景，无 IPC/文件/Store 操作",
    },
    "src/components/files/FileList.tsx#FileList": {
      capability: "interactive",
      reason: "受控宿主：内存演示数据，无文件系统/Store 写入",
    },
    "src/components/clipboard/ClipboardItemCard.tsx#ClipboardItemCard": {
      capability: "interactive",
      reason: "受控宿主：演示 ClipboardItem，无剪贴板读取/写入",
    },
    "src/components/clipboard/ClipboardGroupCard.tsx#ClipboardGroupCard": {
      capability: "interactive",
      reason: "受控宿主：演示剪贴板分组，无剪贴板读取/写入",
    },
    "src/workbench/WorkspaceNavigation.tsx#WorkspaceNavigation": {
      capability: "interactive",
      reason: "受控宿主：纯 Props 演示工作空间导航",
    },
    "src/components/Toast.tsx#Toast": {
      capability: "interactive",
      reason: "受控宿主：挂载期间替换 Toast 快照，卸载恢复",
    },
    "src/workbench/WorkbenchThemeMenu.tsx#WorkbenchThemeMenu": {
      capability: "interactive",
      reason: "受控宿主：演示主题菜单项，不写设置",
    },
    "src/components/shelf/ShelfPanel.tsx#ShelfPanel": {
      capability: "interactive",
      reason: "受控宿主：内存 Shelf Store 快照，关闭自动加载与真实 IPC，卸载恢复",
    },
  },
  /**
   * 默认可复用目录（产品边界）。只有公共导出与这里显式登记的组件进入
   * “可复用组件”默认入口；其他发现结果保留在工程资产索引。
   */
  reusableCatalog: {
    "src/components/files/FilePaneMenu.tsx#FilePaneMenu": "business",
    "src/components/files/FileList.tsx#FileList": "business",
    "src/components/clipboard/ClipboardItemCard.tsx#ClipboardItemCard": "business",
    "src/components/clipboard/ClipboardGroupCard.tsx#ClipboardGroupCard": "business",
    "src/workbench/WorkspaceNavigation.tsx#WorkspaceNavigation": "workspace-shared",
    "src/components/Toast.tsx#Toast": "public-ui",
    "src/workbench/WorkbenchThemeMenu.tsx#WorkbenchThemeMenu": "workspace-shared",
    "src/components/shelf/ShelfPanel.tsx#ShelfPanel": "workspace-shared",
  },
  hostPreviews: {
    "src/components/files/FilePane.tsx#FilePane": {
      componentId: "taskdock:src/components/files/FilePaneMenu.tsx#FilePaneMenu",
      kind: "partial",
    },
    "src/components/files/pane/paneWidgets.tsx#FreeMenu": {
      componentId: "taskdock:src/components/files/FilePaneMenu.tsx#FilePaneMenu",
      kind: "owner",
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
    "**/component-library/builtinManifest.generated.ts",
    "**/*.generated.ts",
    "**/*.g.ts",
    "**/previewFixtures.*",
    "**/previewHarness.*",
    "**/testSetup.*",
    "**/src/test/**"
  ]
};
