import { itemStatusLabel } from "../common";
import type { GameContentLink } from "../types";

export function linkStatusText(link: GameContentLink): string {
  if (link.targetKind === "item") return itemStatusLabel(link.targetStatus);
  if (link.targetStatus === "available") return "文件存在";
  if (link.targetStatus === "missing") return "文件缺失";
  return "文件状态未知";
}

export function implementationStatusText(targetStatus: string): string {
  if (targetStatus === "available") return "文件存在";
  if (targetStatus === "missing") return "文件缺失";
  return "文件状态未知";
}
