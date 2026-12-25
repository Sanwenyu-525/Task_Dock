//! Office 快速预览的格式、资源边界与会话生命周期；运行时仅在打开文件后加载。

import { createOfficeRuntimeViewer } from "./officePreviewRuntime";

export const OFFICE_PREVIEW_MAX_BYTES = 64 * 1024 * 1024;

const WORD_EXT = new Set(["doc", "dot", "docx", "docm", "dotx", "dotm", "odt", "ott"]);
const SHEET_EXT = new Set(["xls", "xlt", "xlsx", "xlsm", "xltx", "xltm", "ods", "ots"]);
const SLIDE_EXT = new Set(["ppt", "pot", "pps", "pptx", "pptm", "potx", "potm", "ppsx", "ppsm", "odp", "otp"]);
const LEGACY_EXT = new Set(["doc", "dot", "xls", "xlt", "ppt", "pot", "pps"]);

export type OfficePreviewFamily = "docx" | "xlsx" | "pptx";
export interface OfficePreviewPosition {
  index: number;
  total: number;
  label: string;
  kind: "page" | "slide" | "sheet";
  layoutComplete: boolean;
  names?: readonly string[];
}

export interface OfficePreviewSession {
  destroy(): void;
  resize(): void;
  goTo(index: number): Promise<void>;
  getPosition(): OfficePreviewPosition;
}

export interface OfficePreviewOptions {
  signal?: AbortSignal;
  onPositionChange?: (position: OfficePreviewPosition) => void;
  onError?: (error: unknown) => void;
  /** 已有部分内容无法解析；渐进排版仍在进行不属于此情况。 */
  onPartial?: () => void;
}

export function normalizeOfficeExt(ext: string): string {
  return ext.toLowerCase().replace(/^\./, "");
}

export function officePreviewFamily(ext: string): OfficePreviewFamily | null {
  const normalized = normalizeOfficeExt(ext);
  if (WORD_EXT.has(normalized)) return "docx";
  if (SHEET_EXT.has(normalized)) return "xlsx";
  if (SLIDE_EXT.has(normalized)) return "pptx";
  return null;
}

export function isOfficePreviewExt(ext: string): boolean {
  return normalizeOfficeExt(ext) === "rtf" || officePreviewFamily(ext) !== null;
}

export function isLegacyOfficePreviewExt(ext: string): boolean {
  return LEGACY_EXT.has(normalizeOfficeExt(ext));
}

export function officePreviewFailureKind(error: unknown): "limit" | "encrypted" | "unsupported" | "timeout" | "invalid" | "runtime" | "unknown" {
  if (!error || typeof error !== "object") return "unknown";
  const code = "code" in error ? error.code : undefined;
  if (code === "office-runtime-unavailable") return "runtime";
  if (["ooxml-resource-limit", "ooxml-decoded-image-limit", "font-source-limit", "office-input-limit"].includes(String(code))) return "limit";
  if (["encrypted", "invalid-password", "unsupported-encryption"].includes(String(code))) return "encrypted";
  if (["unsupported-content", "legacy-binary-format", "unsupported-image-effect"].includes(String(code))) return "unsupported";
  if (code === "not-ooxml" || code === "invalid-numbering") return "invalid";
  if ("name" in error && error.name === "TimeoutError") return "timeout";
  return "unknown";
}

function aborted(): DOMException {
  return new DOMException("预览已关闭", "AbortError");
}

/** host 的 DOM 由 Viewer 独占；调用方卸载/切换时必须 abort 或 destroy。 */
export async function mountOfficePreview(
  host: HTMLElement,
  bytes: Uint8Array,
  ext: string,
  options: OfficePreviewOptions = {},
): Promise<OfficePreviewSession> {
  const { signal } = options;
  if (signal?.aborted) throw aborted();
  if (bytes.byteLength > OFFICE_PREVIEW_MAX_BYTES) {
    throw Object.assign(new RangeError("文档超过快速预览大小上限"), { code: "office-input-limit" });
  }
  const family = officePreviewFamily(ext);
  if (!family) throw Object.assign(new Error("该格式使用正文预览"), { code: "unsupported-content" });

  let destroyed = false;
  let runtimeFailure: { error: unknown } | undefined;
  let viewer: Awaited<ReturnType<typeof createOfficeRuntimeViewer>> | undefined;
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    signal?.removeEventListener("abort", onAbort);
    viewer?.destroy();
  };
  const onAbort = () => {
    destroy();
    rejectAbort?.(aborted());
  };
  const callbacks = {
    onPositionChange: (position: OfficePreviewPosition) => {
      if (!destroyed && !signal?.aborted) options.onPositionChange?.(position);
    },
    onPartial: () => {
      if (!destroyed && !signal?.aborted) options.onPartial?.();
    },
    onError: (error: unknown) => {
      if (destroyed || signal?.aborted) return;
      runtimeFailure = { error };
      destroy();
      rejectAbort?.(error);
      options.onError?.(error);
    },
  };
  try {
    viewer = await createOfficeRuntimeViewer(host, family, normalizeOfficeExt(ext), callbacks, OFFICE_PREVIEW_MAX_BYTES);
    if (destroyed) {
      viewer.destroy();
      throw runtimeFailure?.error ?? aborted();
    }
    if (signal?.aborted) {
      destroy();
      throw aborted();
    }
    // legacy 解析失败后仍需用原字节做正文预览，不能让 Worker transfer 将它 detach。
    const input = isLegacyOfficePreviewExt(ext) || !(bytes.buffer instanceof ArrayBuffer)
      || bytes.byteOffset !== 0 || bytes.byteLength !== bytes.buffer.byteLength
      ? bytes.slice().buffer : bytes.buffer;
    const cancelled = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
    signal?.addEventListener("abort", onAbort, { once: true });
    await Promise.race([viewer.load(input), cancelled]);
    if (runtimeFailure && !signal?.aborted) throw runtimeFailure.error;
    if (destroyed || signal?.aborted) throw aborted();
    callbacks.onPositionChange(viewer.getPosition());
    return {
      destroy,
      resize: () => { if (!destroyed) viewer?.resize(); },
      getPosition: () => viewer!.getPosition(),
      goTo: async (index) => {
        if (destroyed || signal?.aborted) throw aborted();
        const total = viewer!.getPosition().total;
        const bounded = Math.max(0, Math.min(total - 1, Number.isFinite(index) ? Math.trunc(index) : 0));
        await viewer!.goTo(bounded);
        if (runtimeFailure && !signal?.aborted) throw runtimeFailure.error;
        if (destroyed || signal?.aborted) throw aborted();
        if (!destroyed) callbacks.onPositionChange(viewer!.getPosition());
      },
    };
  } catch (error) {
    destroy();
    if (runtimeFailure && !signal?.aborted) throw runtimeFailure.error;
    throw error;
  }
}
