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

export type ComponentAssetType = "react-component" | "style" | "design-token" | "icon" | "hook" | "function";
export type ComponentModuleGroup =
  | "ui"
  | "clipboard"
  | "files"
  | "shelf"
  | "transfer"
  | "capability"
  | "widgets"
  | "workbench"
  | "creative"
  | "agents"
  | "capsule"
  | "mobile"
  | "component-library"
  | "other";
export type ComponentLayer = "primitive" | "composite" | "business" | "internal" | "page";
export type ComponentVisibility = "public" | "module" | "private";
/** 产品边界：默认浏览入口只消费 reusable；engineering 是高级工程索引。 */
export type ComponentCatalogScope = "reusable" | "engineering" | "design-system";
export type ComponentReuseGroup =
  | "public-ui"
  | "composite"
  | "business"
  | "workspace-shared"
  | "style"
  | "none";
export type ComponentPreviewCapability =
  | "interactive"
  | "display"
  | "host-required"
  | "external-runtime"
  | "metadata-only";

export interface ComponentAssetMeta extends BuiltinComponentMeta {
  /** 目录生成时由完整引用位置计算；详情仍保留完整引用列表。 */
  reach?: "global" | "shared" | "module" | "private" | "unknown";
  sourceKey: string;
  stableKey: string;
  categoryOrigin: CategoryOrigin;
  moduleGroup: ComponentModuleGroup | string;
  assetType: ComponentAssetType;
  isReactComponent: boolean;
  layer: ComponentLayer;
  visibility: ComponentVisibility;
  catalogScope: ComponentCatalogScope;
  reuseGroup: ComponentReuseGroup;
  catalogOrigin: CategoryOrigin;
  previewCapability: ComponentPreviewCapability;
  previewReason: string | null;
  unresolvedReason?: string | null;
  aliases: string[];
  exportNames: string[];
  usageLocations: Array<{ path: string; line: number }>;
  usageCount: number;
  dependencyModules: string[];
  declarationHash: string;
  /** 最近的同文件导出组件；只用于定位，不提升私有声明的可执行权限。 */
  hostComponentId?: string | null;
  hostRoute?: string | null;
  hostPreviewKind?: "owner" | "partial";
}

export interface StyleAssetMeta {
  id: string;
  name: string;
  description: string;
  selector: string;
  source: string;
  states: string[];
  variants: Array<{ id: string; label: string; className: string }>;
  sizes: Array<{ id: string; label: string; className: string }>;
  demo: { element: string; text: string };
  usage: string;
  scope?: "global" | "module";
  moduleGroup?: string;
  category?: string;
  selectors?: string[];
  lineStart?: number;
  lineEnd?: number;
  sourceHash?: string;
  declarations?: string;
  context?: string[];
  /** 完整动画依赖仅随所选样式详情携带，包含原始外层条件。 */
  keyframes?: Array<{ name: string; css: string; source: string; context: string[] }>;
  unresolvedAnimations?: string[];
  previewCapability?: "display" | "metadata-only";
}

/** 分类来源：扫描推断只允许 `detected`，人工/用户配置优先。 */
export type CategoryOrigin = "detected" | "configured" | "user";

/** Props 控件类型；`readonly` 表示只展示、不参与交互式编辑。 */
export type PropControl = "switch" | "number" | "select" | "text" | "readonly";

/** 按需详情中的离线契约；未解析项必须随声明展示，不能当作完整实现。 */
export interface PortableDataContract {
  declaration: string;
  unresolved: string[];
}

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
  exportKind: "default" | "named" | "unknown";
  /** 物理符号身份（内置资产生成物携带；旧消费方可忽略）。 */
  sourceKey?: string;
  stableKey?: string;
  moduleGroup?: string;
  assetType?: ComponentAssetType;
  isReactComponent?: boolean;
  layer?: ComponentLayer;
  visibility?: ComponentVisibility;
  catalogScope?: ComponentCatalogScope;
  reuseGroup?: ComponentReuseGroup;
  catalogOrigin?: CategoryOrigin;
  previewCapability?: ComponentPreviewCapability;
  previewReason?: string | null;
  categoryOrigin?: CategoryOrigin;
  aliases?: string[];
  exportNames?: string[];
  usageLocations?: Array<{ path: string; line: number }>;
  usageCount?: number;
  dependencyModules?: string[];
  declarationHash?: string;
  hostComponentId?: string | null;
  hostRoute?: string | null;
  hostPreviewKind?: "owner" | "partial";
  lineStart?: number | null;
  lineEnd?: number | null;
  /** 相对仓库根的源码路径。 */
  modulePath: string;
  category: ComponentCategory;
  /** 按物理声明核对的主要用途及实际使用场景。旧目录和外部源可缺省。 */
  purpose?: "selection" | "actions" | "navigation" | "display" | "feedback" | "layout" | "editing" | "workspace" | "infrastructure";
  purposeSummary?: string;
  description: string;
  propsTypeName: string | null;
  /** 声明模块头部维护的使用边界与约束，直接来自源码。 */
  usageNotes?: string;
  /** 不含项目 import 的有界 Props、回调和关联数据声明，仅存在于详情。 */
  dataContract?: PortableDataContract;
  portableView?: { structure: string[]; actions: string[] };
  props: ComponentPropMeta[];
  /** 继承/交叉的额外类型（如 `HTMLAttributes<...>`），未展开。 */
  propsExtends: string | null;
  parseStatus: "complete" | "partial" | "unsupported";
  hasJSDoc: boolean;
}

export interface DesignTokenMeta {
  id?: string;
  name: string;
  value: string;
  category: "color" | "typography" | "spacing" | "radius" | "shadow" | "motion" | "other";
  /** 定义文件（相对仓库根）。 */
  source: string;
  line: number;
  /** 会在这些主题/预设选择器下被覆盖（最多 4 条）。 */
  themes: string[];
  scope?: "global" | "module";
  moduleGroup?: string;
  selector?: string;
  themeValues?: Array<{ selector: string; value: string; source: string; line: number }>;
}

export interface BuiltinManifest {
  meta: {
    generatedAt: string;
    sourceHash: string;
    inputHash: string;
    configHash: string;
    scannerVersion: string;
    thumbnailComponents?: string[];
    counts: {
      components: number;
      assets?: number;
      reactComponents?: number;
      publicComponents?: number;
      hooks: number;
      functions?: number;
      types?: number;
      tokens: number;
      styleAssets?: number;
      scannedFiles?: number;
    };
    coverage?: {
      scannedFiles: number;
      assets: number;
      reactComponents: number;
      publicComponents: number;
      moduleComponents: number;
      privateComponents: number;
      hooks: number;
      styleAssets: number;
      byModule: Record<string, number>;
      byLayer: Record<string, number>;
      byCatalogScope?: Record<string, number>;
      byReuseGroup?: Record<string, number>;
      byPreview: Record<string, number>;
      byParseStatus: Record<string, number>;
    };
    exportedComponents: string[];
  };
  /** 兼容旧消费者的公开组件子集；全量资产见 assets。 */
  components: BuiltinComponentMeta[];
  assets: ComponentAssetMeta[];
  hooks: Array<Record<string, unknown>>;
  styleAssets: StyleAssetMeta[];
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
