//! 组件库元数据模型（内置 Manifest 与外部项目扫描共用）。
//!
//! 事实源优先级：组件源码 > Manifest > 用户手工分类。`parseStatus` 必须如实反映
//! 解析能力，不得把未解析的 Props 补成假默认值。

/** 组件分类。扫描器只能给 `unknown`，其余值必须来自人工配置或用户调整。 */
export type ComponentCategory =
  | "basic"
  | "composite"
  | "layout"
  | "navigation"
  | "feedback"
  | "business"
  | "unknown";

/** 分类来源：扫描推断只允许 `detected`，人工/用户配置优先。 */
export type CategoryOrigin = "detected" | "configured" | "user";

/** Props 控件类型；`readonly` 表示只展示、不参与交互式编辑。 */
export type PropControl = "switch" | "number" | "select" | "text" | "readonly";

export interface ComponentPropMeta {
  name: string;
  /** 源码中的类型文本，原样保留（不做美化或简化）。 */
  type: string;
  required: boolean;
  /** 源码解构默认值文本；没有就是 null，不猜测。 */
  defaultValue: string | null;
  description: string;
  /** 字符串/数字字面量联合的可选值。 */
  values: string[] | null;
  control: PropControl;
}

export interface BuiltinComponentMeta {
  id: string;
  name: string;
  exportName: string;
  exportKind: "default" | "named";
  /** 相对仓库根的源码路径。 */
  modulePath: string;
  category: ComponentCategory;
  description: string;
  propsTypeName: string | null;
  props: ComponentPropMeta[];
  /** 继承/交叉的额外类型（如 `HTMLAttributes<...>`），未展开。 */
  propsExtends: string | null;
  parseStatus: "complete" | "partial" | "unsupported";
  hasJSDoc: boolean;
}

export interface DesignTokenMeta {
  name: string;
  value: string;
  category: "color" | "typography" | "spacing" | "radius" | "shadow" | "motion" | "other";
  /** 定义文件（相对仓库根）。 */
  source: string;
  line: number;
  /** 会在这些主题/预设选择器下被覆盖（最多 4 条）。 */
  themes: string[];
}

export interface BuiltinManifest {
  meta: {
    generatedAt: string;
    sourceHash: string;
    counts: {
      components: number;
      hooks: number;
      functions: number;
      types: number;
      tokens: number;
    };
    exportedComponents: string[];
  };
  components: BuiltinComponentMeta[];
  tokens: DesignTokenMeta[];
}

/** 外部项目扫描出的组件条目（索引层，不含源码正文）。 */
export interface ScannedComponentMeta {
  id: string;
  sourceId: string;
  name: string;
  exportName: string;
  exportKind: "default" | "named" | "reexport" | "unknown";
  relativeFilePath: string;
  lineStart: number | null;
  category: ComponentCategory;
  categoryOrigin: CategoryOrigin;
  description: string;
  props: ComponentPropMeta[];
  propsTypeName: string | null;
  parseStatus: "complete" | "partial" | "unsupported" | "failed";
  contentHash: string;
  previewMode: "builtin" | "storybook" | "static" | "metadata_only";
}

/** 组件源作用域：内置只读、用户全局、当前项目私有。 */
export type ComponentSourceScope = "builtin" | "global" | "project";

export interface ComponentSourceSummary {
  id: string;
  name: string;
  sourceKind: "builtin" | "local_project" | "storybook";
  scope: ComponentSourceScope;
  projectId: string | null;
  rootPath: string | null;
  framework: string;
  scanStatus: "idle" | "queued" | "scanning" | "succeeded" | "partial" | "failed" | "cancelled";
  componentCount: number;
  lastScanAt: string | null;
  lastError: string | null;
}
