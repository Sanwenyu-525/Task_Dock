import { legacyDraftPayloadHash, type LegacyDraftReceiptEvidence } from "../db/legacyDraftReceipts";
import type { NovelDraftOutboxRecord } from "./novelDraftOutbox";
import { validNovelDraftDestination } from "./sync/novelDraftDestination";

export type DraftReceiptRemote = {
  status: "pending" | "applied" | "rejected" | "superseded";
  resolvedAt: number | null;
  merged: boolean;
  verifiedAt: number;
};
/** Display only evidence returned by the actual persisted receipt reader. */
export type DraftReceiptUiEvidence = LegacyDraftReceiptEvidence & { remote?: DraftReceiptRemote; remoteAvailability?: "verified" | "unavailable" };
export type DraftReceiptRead =
  | { state: "loading" | "unverified" | "unavailable" | "none" }
  | { state: "ready"; evidence: DraftReceiptUiEvidence };

/** The editor keeps private draft text and an observed outbox snapshot. The
 * persisted receipt reader binds its raw current slot, while this check
 * separately binds the observed slot to the same canonical submitted payload. */
export function matchesDraftReceipt(
  receipt: DraftReceiptUiEvidence, record: NovelDraftOutboxRecord,
  pairingId: string | undefined,
): boolean {
  return !record.held && record.status === "pending" &&
    !!pairingId && receipt.pairingId === pairingId &&
    !!validNovelDraftDestination(record.destination) && receipt.destination === record.destination &&
    receipt.projectId === record.projectId && receipt.chapterId === record.chapterId &&
    receipt.sentAt === record.sentAt && receipt.draftSavedAt === record.draftSavedAt &&
    legacyDraftPayloadHash(receipt.opId, {
      projectId: record.projectId, chapterId: record.chapterId, title: record.title, content: record.content,
      draftSavedAt: record.draftSavedAt, baseUpdatedAt: record.baseUpdatedAt, sentAt: record.sentAt,
      baseContent: record.baseContent, reviewIssueIds: record.reviewIssueIds,
    }) === receipt.payloadHash;
}

export function draftReceiptLabel(read: DraftReceiptRead): string {
  switch (read.state) {
    case "loading": return "正在核验发送状态";
    case "none": return "本章暂无可核验提交";
    case "unavailable": return "回执暂不可读取";
    case "unverified": return "原提交无法核验";
    case "ready": {
      const receipt = read.evidence;
      const remote = receipt.remote;
      const ackSuffix = receipt.acknowledged ? "" : " · 本机ACK未确认";
      if (!remote) return receipt.acknowledged ? "传输已确认 · 电脑处理待核验" : "本机已提交 · 传输待确认";
      let status: string;
      switch (remote.status) {
        case "pending": status = "电脑已收件 · 待处理"; break;
        case "applied": status = remote.merged ? "电脑已采纳原提交（合并）" : "电脑已采纳原提交"; break;
        case "rejected": status = "电脑已退回原提交"; break;
        case "superseded": status = "原提交已被后续稿替代"; break;
        default: return "电脑处理待核验" + ackSuffix;
      }
      return (receipt.remoteAvailability === "verified" ? status : "上次确认：" + status + " · 当前未核验") + ackSuffix;
    }
  }
}

/** Semantic status tone; unavailable/cached evidence never masquerades as success. */
export function draftReceiptTone(read: DraftReceiptRead): "muted" | "textSoft" | "info" | "ok" | "warn" | "danger" {
  if (read.state === "unavailable" || read.state === "unverified") return "warn";
  if (read.state !== "ready") return "muted";
  const evidence = read.evidence;
  if (!evidence.remote || evidence.remoteAvailability !== "verified") return "warn";
  switch (evidence.remote.status) {
    case "pending": return "info";
    case "applied": return "ok";
    case "rejected": return "danger";
    case "superseded": return "textSoft";
    default: return "warn";
  }
}

export function draftReceiptDetail(read: DraftReceiptRead): string {
  if (read.state !== "ready") {
    switch (read.state) {
      case "loading": return "正在读取原提交回执。";
      case "unverified": return "缺少可验证的原提交身份或快照已变化，不能据此判断电脑已处理。旧记录仍保留。";
      case "unavailable": return "当前无法核验电脑处理结果，原提交和本机草稿均保留。";
      case "none": return "未找到有精确绑定的原提交。";
    }
  }
  const { evidence } = read;
  if (!evidence.remote) return evidence.acknowledged
    ? "传输确认不等于收件或采纳。旧版电脑或尚未取得处理回执时，状态保持待核验。"
    : "仅证明本机入队。没有原提交的电脑回执，不显示电脑处理结论。";
  const ackNote = evidence.acknowledged ? "" : " 本机传输ACK未确认；处理回执是另一独立证据。";
  return (evidence.remoteAvailability === "verified"
    ? "处理结果仅对应以下原提交，不代表当前私稿或审校意见已解决。"
    : "保留最后一次确认的处理结果；当前查询尚不可核验。该记录不代表当前私稿已采纳。") + ackNote;
}
