import { isTauri } from "@tauri-apps/api/core";
import { invokeCommand } from "../errors";

export const MAX_DESIGN_IMAGE_BYTES = 4 * 1024 * 1024;
export const DESIGN_IMAGE_LIST_LIMIT = 50;

export interface DesignImageSummary {
  id: string;
  title: string;
  requirement: string;
  fileName: string;
  mime: string;
  width: number;
  height: number;
  createdAt: string;
}

interface DesignImagePreview {
  mime: string;
  base64: string;
}

export interface DesignImportApi {
  list(projectId: string | null, offset?: number): Promise<DesignImageSummary[]>;
  readPreview(projectId: string | null, id: string): Promise<DesignImagePreview>;
}

export type DesignImageInput = { title: string; requirement: string; file: File };

const mimeTypes = new Set(["image/png", "image/jpeg", "image/webp"]);

export function validateDesignImageFile(file: File): boolean {
  return file.size > 0 && file.size <= MAX_DESIGN_IMAGE_BYTES
    && /\.(png|jpe?g|webp)$/i.test(file.name)
    && (!file.type || mimeTypes.has(file.type));
}

export function imagePreviewSource(image: DesignImagePreview): string | null {
  if (!image || !mimeTypes.has(image.mime) || typeof image.base64 !== "string" || !image.base64
    || image.base64.length > 4 * Math.ceil(MAX_DESIGN_IMAGE_BYTES / 3)
    || image.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(image.base64)) return null;
  return "data:" + image.mime + ";base64," + image.base64;
}

export const isDesignImportAvailable = isTauri;

function designInvoke<T>(command: string, args: Record<string, unknown>): Promise<T> {
  if (!isDesignImportAvailable()) return Promise.reject(new Error("Design import requires the desktop app"));
  return invokeCommand<T>(command, args);
}

/** Reading an explicitly chosen local image is bounded before invoking native storage. */
async function encodeImage({ title, requirement, file }: DesignImageInput) {
    if (!isDesignImportAvailable() || !validateDesignImageFile(file)) throw new Error("Design image unavailable");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_DESIGN_IMAGE_BYTES) throw new Error("Invalid image length");
    let binary = "";
    for (let index = 0; index < bytes.length; index += 16_384) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 16_384));
    }
    return { title, requirement, fileName: file.name, base64: btoa(binary) };
}

export const nativeDesignImportApi: DesignImportApi = {
  list: (projectId, offset) => designInvoke("ui_design_list", { projectId, ...(offset ? { offset } : {}) }),
  readPreview: (projectId, id) => designInvoke("ui_design_read_preview", { projectId, id }),
};

export interface ProposalSession {
  id: string; title: string; requirement: string; revision: number; archived: boolean;
  selectedVersionId: string | null; createdAt: string; updatedAt: string;
}
export interface ProposalContent {
  name: string; description: string; requirement: string; visualFeatures: string[];
  layoutDescription: string; interactionDescription: string; previewIds: string[];
  sourceType: "manual_import" | "built_in_example";
}
export interface ProposalVersion extends ProposalContent {
  id: string; schemeId: string; parentVersionId: string | null; version: number; createdAt: string;
}
export interface ProposalDetail {
  session: ProposalSession;
  schemes: { id: string; title: string; createdAt: string }[];
  versions: ProposalVersion[];
}
export type ProposalRead = { type: "list"; offset?: number } | { type: "detail"; sessionId: string }
  | { type: "compare"; sessionId: string; versionIds: string[] };
type ProposalMutation = { sessionId: string; expectedRevision: number };
export type ProposalWrite = { type: "createSession"; title: string; requirement: string }
  | (ProposalMutation & (
    ({ type: "createScheme" } & ProposalContent)
    | ({ type: "appendVersion"; schemeId: string; parentVersionId: string } & ProposalContent)
    | { type: "selectVersion"; versionId: string }
    | { type: "archiveSession"; archived: boolean }
    | { type: "prepareDelete" }
    | { type: "deleteSession"; token: string }
  ));
export type ProposalReadResult = { type: "list"; sessions: ProposalSession[]; hasMore: boolean; readOnly?: boolean }
  | { type: "detail"; detail: ProposalDetail; readOnly?: boolean }
  | { type: "compare"; sessionId: string; versions: ProposalVersion[] };
export type ProposalWriteResult = { type: "detail"; detail: ProposalDetail; readOnly?: boolean; committedVersionId?: string; replayed?: boolean }
  | { type: "deleteConfirmation"; token: string; expiresAt: string } | { type: "deleted"; sessionId: string };

export const nativeProposalApi = {
  read: (projectId: string | null, query: ProposalRead) => designInvoke<ProposalReadResult>("ui_design_proposal_read", { projectId, query }),
  write: (projectId: string | null, action: ProposalWrite, requestId?: string) => designInvoke<ProposalWriteResult>("ui_design_proposal_write",
    { projectId, action, ...(requestId ? { requestId } : {}) }),
  async stagePreview(projectId: string | null, sessionId: string, uploadId: string, input: DesignImageInput) {
    return designInvoke<DesignImageSummary>("ui_design_stage_preview", { projectId, sessionId, uploadId, input: await encodeImage(input) });
  },
};
