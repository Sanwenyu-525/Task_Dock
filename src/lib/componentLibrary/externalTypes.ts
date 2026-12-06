//! 外部扫描的发布索引契约；旧字段保留兼容，扫描状态与字段来源不可省略。
import type {
  CategoryOrigin, ComponentCatalogScope, ComponentLayer, ComponentReuseGroup,
  ComponentSourceSummary, ComponentVisibility, ScannedComponentMeta, StyleAssetMeta,
} from "./manifestTypes";

export interface ExternalAssetMetadata {
  assetType: "react-component" | "hook" | "style";
  moduleGroup: string;
  layer: ComponentLayer;
  visibility: ComponentVisibility;
  catalogScope: ComponentCatalogScope;
  reuseGroup: ComponentReuseGroup;
  catalogOrigin: CategoryOrigin;
  aliases: string[];
  exportNames: string[];
  lineEnd: number | null;
  diagnostics: string[];
  style: StyleAssetMeta | null;
  dependencyModules: string[];
  usageLocations: Array<{ path: string; line: number }>;
}

export interface ExternalAssetMeta extends ScannedComponentMeta, ExternalAssetMetadata {}

export interface ExternalScanReport {
  filesSeen: number;
  filesParsed: number;
  filesSkipped: number;
  componentsFound: number;
  tokensFound: number;
  assetCounts?: { "react-component": number; hook: number; style: number };
  truncated: boolean;
  budgetExceeded: boolean;
  importsUnresolved: number;
  skippedReasons: Record<string, number>;
  errors: string[];
}

export interface ExternalSourceSummary extends ComponentSourceSummary {
  publishedScanId: string | null;
  publishedScanAt: string | null;
  publishedStatus: "complete" | "partial" | null;
  lastScanReport: ExternalScanReport | null;
}

export interface ExternalToken {
  id: string;
  tokenName: string;
  category: string;
  rawValue: string;
  themeName: string | null;
  selector: string;
  definitionKey: string;
  relativeFilePath: string;
  line: number | null;
}
