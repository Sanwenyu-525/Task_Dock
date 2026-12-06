//! 组件库 IPC 契约（类型化薄封装）。
//!
//! 独立于 `bridge.ts`：组件库是可选页面，命令只在打开页面/扫描时才调用，
//! 不把 6 个新命令塞进全量桥接清单，减少共享文件冲突面。

import { invokeCommand } from "../errors";
import type { ScannedComponentMeta } from "./manifestTypes";
import type { ExternalAssetMeta, ExternalScanReport, ExternalSourceSummary, ExternalToken } from "./externalTypes";

export interface ScanFilePayload {
  relativePath: string;
  content: string;
  contentHash: string;
}

/** 真实技术栈探测结果：UI 在接入确认前展示，扫描/提交由 Rust 再次校验。 */
export interface FrameworkProbe {
  framework: string;
  frameworks: string[];
  language: string;
  confidence: string;
  packageJsonStatus: string;
  evidence: string[];
  supported: boolean;
  reason: string;
}

export interface ScanPrepareResult {
  scanId: string;
  sourceId: string;
  rootPath: string;
  framework: string;
  files: ScanFilePayload[];
  filesSeen: number;
  skipped: number;
  truncated: boolean;
  errors: string[];
}

export interface ScanCommitPayload {
  sourceId: string;
  projectId?: string | null;
  scanId: string;
  status: "succeeded" | "partial";
  filesSeen: number;
  filesParsed: number;
  truncated: boolean;
  errors: string[];
  components: ScannedComponentMeta[];
  report?: ExternalScanReport;
  tokens: Array<{
    tokenName: string;
    category: string;
    rawValue: string;
    themeName: string | null;
    relativeFilePath: string;
    line: number | null;
    contentHash: string;
    selector?: string;
    definitionKey?: string;
  }>;
}

export interface ScanCommitResult {
  scanId: string;
  status: string;
  components: number;
  tokens: number;
  preservedPreviousIndex: boolean;
}

export interface ComponentEntryRow extends Omit<ScannedComponentMeta, "props"> {
  props: Array<{
    name: string;
    type: string;
    required: boolean;
    defaultValue: string | null;
    description: string;
    values: string[] | null;
    control: string;
  }>;
}

export function listComponentSources(projectId?: string | null): Promise<ExternalSourceSummary[]> {
  return invokeCommand<ExternalSourceSummary[]>("component_library_source_list", {
    projectId: projectId ?? null,
  });
}

/** 只读探测目录技术栈；不添加组件源、不扫描文件内容。 */
export function probeProjectFramework(rootPath: string): Promise<FrameworkProbe> {
  return invokeCommand<FrameworkProbe>("component_library_probe_framework", {
    path: rootPath,
  });
}

export function addComponentSource(input: {
  /** 显式重绑已解绑的原来源；省略时保留新增目录语义。 */
  sourceId?: string;
  rootPath: string;
  scope: "global" | "project";
  projectId?: string | null;
  name?: string;
}): Promise<ExternalSourceSummary> {
  return invokeCommand<ExternalSourceSummary>("component_library_source_add", {
    rootPath: input.rootPath,
    scope: input.scope,
    projectId: input.projectId ?? null,
    name: input.name ?? null,
    ...(input.sourceId !== undefined ? { sourceId: input.sourceId } : {}),
  });
}

export function removeComponentSource(sourceId: string, projectId?: string | null): Promise<void> {
  return invokeCommand<void>("component_library_source_remove", {
    sourceId,
    projectId: projectId ?? null,
  });
}

export function prepareComponentScan(
  sourceId: string,
  projectId: string | null | undefined,
  scanId: string,
): Promise<ScanPrepareResult> {
  return invokeCommand<ScanPrepareResult>("component_library_scan_prepare", {
    sourceId,
    projectId: projectId ?? null,
    scanId,
  });
}

/** 取消 prepare/parse 阶段；commit 开始后原生侧返回 false，不再假装可取消。 */
export function cancelComponentScan(scanId: string): Promise<boolean> {
  return invokeCommand<boolean>("component_library_scan_cancel", { scanId });
}

/**
 * 释放原生扫描任务（幂等）。
 * 取消、Worker 异常、TypeScript 加载失败、commit 失败后必须调用，
 * 不能只依赖调用方记得注册/清理。
 */
export function finishComponentScan(scanId: string): Promise<boolean> {
  return invokeCommand<boolean>("component_library_scan_finish", { scanId });
}

export function commitComponentScan(payload: ScanCommitPayload): Promise<ScanCommitResult> {
  return invokeCommand<ScanCommitResult>("component_library_scan_commit", { payload });
}

export function listScannedComponents(
  sourceId: string,
  projectId?: string | null,
): Promise<ExternalAssetMeta[]> {
  return invokeCommand<ExternalAssetMeta[]>("component_library_component_list", {
    sourceId,
    projectId: projectId ?? null,
  });
}

export function listScannedTokens(
  sourceId: string,
  projectId?: string | null,
): Promise<ExternalToken[]> {
  return invokeCommand("component_library_token_list", {
    sourceId,
    projectId: projectId ?? null,
  });
}
