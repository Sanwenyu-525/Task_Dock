import type { NovelVolume } from "./project-content";

/** 首批可请求完整卷目录和后续摘要页指纹；旧后端不返回这两个字段。 */
export interface NovelDirectoryPageRequest {
  limit: number;
  offset: number;
  directorySnapshot?: boolean;
  expectedPageToken?: string;
}

export interface NovelDirectoryPage<C, V = Pick<NovelVolume, "id" | "projectId" | "sortOrder" | "title">> {
  chapters: C[];
  truncated: boolean;
  volumes?: V[];
  pageTokens?: string[];
}
