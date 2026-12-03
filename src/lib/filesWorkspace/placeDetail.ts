// 打开文件夹对话框「常用位置/磁盘卷」的容量与状态描述。
// 纯函数，便于单测覆盖「容量不可读时不得显示 0」的契约。

import type { FsPlace, FsVolumeStatus } from "../contracts/models/file-workspace";

export type PlaceVolumeDetail =
  | { kind: "space"; available: number; total: number }
  | { kind: "status"; status: FsVolumeStatus }
  | { kind: "capacity_unknown" }
  | null;

export function describePlaceVolume(
  place: Pick<FsPlace, "volumeStatus" | "totalBytes" | "availableBytes">,
): PlaceVolumeDetail {
  if (!place.volumeStatus) return null;
  if (place.volumeStatus !== "ready") {
    return { kind: "status", status: place.volumeStatus };
  }
  if (place.totalBytes != null && place.availableBytes != null) {
    return { kind: "space", available: place.availableBytes, total: place.totalBytes };
  }
  return { kind: "capacity_unknown" };
}
