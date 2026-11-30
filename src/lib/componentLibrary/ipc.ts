//! 组件库 IPC 契约（类型化薄封装）。
//!
//! 独立于 `bridge.ts`：组件库是可选页面，命令只在打开页面/扫描时才调用，
//! 不把 6 个新命令塞进全量桥接清单，减少共享文件冲突面。

import { invokeCommand } from "../errors";
import type { ComponentSourceSummary, ScannedComponentMeta } from "./manifestTypes";

export interface ScanFilePayload {
  relativePath: string;
  content: string;
  contentHash: string;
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
  tokens: Array<{
    tokenName: string;
    category: string;
    rawValue: string;
    themeName: string | null;
    relativeFilePath: string;
    line: number | null;
    contentHash: string;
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

export function listComponentSources(projectId?: string | null): Promise<ComponentSourceSummary[]> {
  return invokeCommand<ComponentSourceSummary[]>("component_library_source_list", {
    projectId: projectId ?? null,
  });
}

export function addComponentSource(input: {
  rootPath: string;
  scope: "global" | "project";
  projectId?: string | null;
  name?: string;
}): Promise<ComponentSourceSummary> {
  return invokeCommand<ComponentSourceSummary>("component_library_source_add", {
    rootPath: input.rootPath,
    scope: input.scope,
    projectId: input.projectId ?? null,
    name: input.name ?? null,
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
  projectId?: string | null,
): Promise<ScanPrepareResult> {
  return invokeCommand<ScanPrepareResult>("component_library_scan_prepare", {
    sourceId,
    projectId: projectId ?? null,
  });
}

export function commitComponentScan(payload: ScanCommitPayload): Promise<ScanCommitResult> {
  return invokeCommand<ScanCommitResult>("component_library_scan_commit", { payload });
}

export function listScannedComponents(
  sourceId: string,
  projectId?: string | null,
): Promise<ComponentEntryRow[]> {
  return invokeCommand<ComponentEntryRow[]>("component_library_component_list", {
    sourceId,
    projectId: projectId ?? null,
  });
}

export function listScannedTokens(
  sourceId: string,
  projectId?: string | null,
): Promise<
  Array<{
    id: string;
    tokenName: string;
    category: string;
    rawValue: string;
    themeName: string | null;
    relativeFilePath: string;
    line: number | null;
  }>
> {
  return invokeCommand("component_library_token_list", {
    sourceId,
    projectId: projectId ?? null,
  });
}
