//! 可视化资源 Catalog 的前端桥接（P1）。
//!
//! 只做类型与 IPC 参数映射；manifest、版本与 SHA-256 全部由 Rust 侧返回。

import { invokeCommand as invoke } from "./errors";
import type { VisualDocument } from "./collab";

export interface TemplateCanvasInput {
  templateId: string;
  version: string;
  title?: string;
}

export const collabVisualWorkspaceCreateFromTemplate = (
  workspaceProjectId: string,
  input: TemplateCanvasInput,
) => invoke<{ document: VisualDocument; template: VisualResourceSummary }>(
  "collab_visual_workspace_create_from_template", { workspaceProjectId, input },
);

export const collabVisualApplyStyle = (
  documentId: string,
  input: { styleId: string; version: string; expectedRevision: number },
) => invoke<{ document: VisualDocument; style: VisualResourceSummary }>(
  "collab_visual_apply_style", { documentId, input },
);

export type VisualResourceKind =
  | "style_preset"
  | "template"
  | "prompt_recipe"
  | "component_pack";

export type VisualResourceScope = "builtin" | "global" | "project";
export type VisualResourceStatus = "active" | "deprecated" | "disabled";

export interface VisualResourceSummary {
  id: string;
  kind: VisualResourceKind;
  name: string;
  description: string;
  version: string;
  contentSha256: string;
  scope: VisualResourceScope;
  workspaceProjectId: string | null;
  compatibleKinds: string[];
  status: VisualResourceStatus;
  tags: string[];
}

export interface VisualResource extends VisualResourceSummary {
  content: Record<string, unknown>;
}

export interface VisualResourceListQuery {
  kind?: VisualResourceKind;
  compatibleKind?: string;
  query?: string;
  scope?: VisualResourceScope;
  workspaceProjectId?: string;
}

export const collabVisualResourcesList = (input: VisualResourceListQuery = {}) =>
  invoke<VisualResourceSummary[]>("collab_visual_resources_list", {
    kind: input.kind,
    compatibleKind: input.compatibleKind,
    query: input.query,
    scope: input.scope,
  });

export const collabVisualResourceGet = (id: string, version?: string) =>
  invoke<VisualResource>("collab_visual_resource_get", { id, version });
