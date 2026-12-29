import { describe, expect, it } from "vitest";
import { legacyDraftPayloadHash } from "../../db/legacyDraftReceipts";
import { draftReceiptLabel, draftReceiptDetail, matchesDraftReceipt, type DraftReceiptUiEvidence } from "../novelDraftReceiptUi";
import type { NovelDraftOutboxRecord } from "../novelDraftOutbox";

const destination = JSON.stringify(["instance-a", "device-a", "a".repeat(64)]);
const record: NovelDraftOutboxRecord = { projectId: "p1", chapterId: "c1", title: "原提交", content: "精确原始正文",
  baseContent: "原始基线", baseUpdatedAt: 5, draftSavedAt: 100, sentAt: 101,
  reviewIssueIds: ["issue-a"], status: "pending", destination };
const opId = "op-original";
const payloadHash = legacyDraftPayloadHash(opId, {
  projectId: record.projectId, chapterId: record.chapterId, title: record.title, content: record.content,
  baseContent: record.baseContent, baseUpdatedAt: record.baseUpdatedAt, draftSavedAt: record.draftSavedAt,
  sentAt: record.sentAt, reviewIssueIds: record.reviewIssueIds,
})!;
const base: DraftReceiptUiEvidence = { v: 1, projectId: "p1", chapterId: "c1", destination, pairingId: "pair-a",
  opId, payloadHash, draftSavedAt: 100, sentAt: 101, acknowledged: false };
const show = (evidence: DraftReceiptUiEvidence) => draftReceiptLabel({ state: "ready", evidence });
describe("原稿回执展示契约（纯函数）", () => {
  it("本机入队、传输ACK、真实待处理/采纳/退回/替代是不同事实；旧电脑没有回执不猜测", () => {
    expect(show(base)).toBe("本机已提交 · 传输待确认");
    expect(show({ ...base, acknowledged: true })).toBe("传输已确认 · 电脑处理待核验");
    expect(draftReceiptLabel({ state: "unverified" })).toBe("原提交无法核验");
    for (const [status, label] of [
      ["pending", "电脑已收件 · 待处理"], ["applied", "电脑已采纳原提交"],
      ["rejected", "电脑已退回原提交"], ["superseded", "原提交已被后续稿替代"],
    ] as const) {
      const remote = { status, resolvedAt: status === "pending" ? null : 120, verifiedAt: 121, merged: false };
      expect(show({ ...base, acknowledged: true, remote, remoteAvailability: "verified" })).toBe(label);
      expect(show({ ...base, remote, remoteAvailability: "verified" })).toBe(label + " · 本机ACK未确认");
      expect(show({ ...base, acknowledged: true, remote, remoteAvailability: "unavailable" })).toBe("上次确认：" + label + " · 当前未核验");
    }
    expect(draftReceiptDetail({ state: "ready", evidence: { ...base, remoteAvailability: "verified",
      remote: { status: "applied", merged: true, resolvedAt: 120, verifiedAt: 121 } } })).toContain("另一独立证据");
  });
  it("同章/标题/保存时间并非同一原提交：完整冻结载荷、基线、意见、配对均需吻合", () => {
    expect(matchesDraftReceipt(base, record, "pair-a")).toBe(true);
    for (const changed of [
      { ...record, content: "不同正文" }, { ...record, draftSavedAt: 102 }, { ...record, sentAt: 102 },
      { ...record, chapterId: "c2" }, { ...record, baseContent: "另一基线" },
      { ...record, baseUpdatedAt: 99 }, { ...record, reviewIssueIds: ["issue-b"] },
      { ...record, held: true as const }, { ...record, destination: undefined },
    ]) expect(matchesDraftReceipt(base, changed, "pair-a")).toBe(false);
    expect(matchesDraftReceipt(base, record, "pair-b")).toBe(false);
    expect(matchesDraftReceipt({ ...base, payloadHash: "b".repeat(64) }, record, "pair-a")).toBe(false);
  });
});
