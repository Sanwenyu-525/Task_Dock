import { creativeInvoke } from "../ipc";

export interface NovelExportRecord {
  id: string;
  projectId: string;
  projectName: string;
  fileName: string;
  filePath: string;
  relativePath: string;
  fileExists: boolean;
  format: "txt";
  encoding: "utf-8";
  /** 旧记录与旧适配器缺省时视为全书。 */
  scopeKind?: "book" | "selection";
  createdAt: string;
  createdBy: string;
  byteCount: number;
  wordCount: number;
  chapterCount: number;
  contentSha256: string;
}

export interface NovelExportDetail {
  record: NovelExportRecord;
  chapters: {
    position: number;
    volumeId: string | null;
    volumeTitle: string;
    chapterTitle: string;
    chapterId: string;
    revisionId: string;
    revisionNo: number;
    contentSha256: string;
    wordCount: number;
    charCount: number;
  }[];
}

export const novelExportCreate = (projectId: string, chapterIds?: string[]) =>
  creativeInvoke<NovelExportDetail>("novel_export_create", {
    projectId, ...(chapterIds === undefined ? {} : { chapterIds }),
  });
export const novelExportGet = (projectId: string, exportId: string) =>
  creativeInvoke<NovelExportDetail>("novel_export_get", { projectId, exportId });
export const novelExportOpen = (projectId: string, exportId: string) =>
  creativeInvoke<void>("novel_export_open", { projectId, exportId });
export const novelExportList = (projectId: string, limit: number, offset: number) =>
  creativeInvoke<{ items: NovelExportRecord[]; total: number; truncated: boolean; supportsChapterSelection?: boolean }>(
    "novel_export_list", { projectId, limit, offset },
  );
