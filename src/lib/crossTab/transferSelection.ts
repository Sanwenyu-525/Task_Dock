import type { TransferItem } from "./types";

export function needsTransferReview(code: string): boolean {
  return code === "FS_OP_UNKNOWN" || code === "FS_OP_UNVERIFIED" || code === "FS_OP_PARTIAL";
}

/** 结果待核对的记录只允许手动选中。最终是否能发送仍由 Rust 校验。 */
export function canBulkSelect(item: TransferItem): boolean {
  return item.status !== "sent" && item.status !== "sending" && !needsTransferReview(item.errorCode);
}
