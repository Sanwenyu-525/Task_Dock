import type { FsEntry } from "../../../lib/bridge";
import { extOf, isTextFileName } from "../preview/previewKind";

export function fileEditKind(entry?: Pick<FsEntry, "name" | "kind">) {
  if (entry?.kind !== "file") return null;
  const ext = extOf(entry.name);
  if (ext === "docx") return "docx";
  if (ext === "doc") return "external";
  return isTextFileName(entry.name) ? "text" : null;
}
