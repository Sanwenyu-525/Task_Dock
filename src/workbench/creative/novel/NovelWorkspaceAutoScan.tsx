//! 小说项目级自动扫描挂载点：仅当前打开的小说项目存在期间激活动来源登记与增量扫描。

import { useNovelSourceAutoScan } from "./useNovelSourceAutoScan";

interface Props {
  active: boolean;
  projectId?: string | null;
  archived: boolean;
  workspaceRootPath?: string | null;
}

export function NovelWorkspaceAutoScan({
  active,
  projectId = null,
  archived,
  workspaceRootPath = null,
}: Props) {
  useNovelSourceAutoScan({
    projectId: active ? projectId ?? "" : "",
    archived,
    workspaceRootPath,
  });
  return null;
}