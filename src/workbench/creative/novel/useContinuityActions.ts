import { useEffect, useState } from "react";
import type { CreativeModuleProps } from "../types";
import type { ContinuityScope, ContinuityStatus, NovelContinuityFinding } from "./continuity";
import { CONTINUITY_SCOPE_LABELS, CONTINUITY_STATUS_LABELS } from "./continuity";
import { novelContinuityFindingDelete, novelContinuityFindingDeletePreview, novelContinuityFindingUpdate, novelContinuityRun } from "./ipc";
import type { ContinuityFindingDeletePreview } from "./continuityIpc";
import { errorText } from "./shared";
import { requireNovelRevision, useNovelWriteSession } from "./useNovelWriteSession";
import type { useContinuityData } from "./useContinuityData";
type Options = {
  projectId: string; archived: boolean; onNotice: CreativeModuleProps["onNotice"];
  data: ReturnType<typeof useContinuityData>;
  scopeKind: ContinuityScope; scopeId: string; selectedRules: string[];
  reasonTarget: NovelContinuityFinding | null; deleteTarget: ContinuityFindingDeletePreview | null;
  onDeletePreview: (preview: ContinuityFindingDeletePreview) => void;
  onUpdated: (id: string) => void; onDeleted: (id: string) => void;
};
/** 原因与删除确认都绑定打开时的版本；不会自动重试过期写入。 */
export function useContinuityActions(o: Options) {
  const [busy, setBusy] = useState(false), [running, setRunning] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const session = useNovelWriteSession(o.projectId, o.archived);
  useEffect(() => { setBusy(false); setRunning(false); setActionError(null); }, [o.projectId, o.data.epoch]);
  async function write(action: () => Promise<void>, run = false) {
    if (!o.data.canWriteData() || !o.data.snapshot) return;
    const ticket = session.begin(); if (!ticket) return;
    setBusy(true); setRunning(run); setActionError(null);
    try { await action(); }
    catch (error) {
      if (!ticket.current()) return;
      setActionError(errorText(error)); await o.data.loadAll(false);
    } finally { if (ticket.finish()) { setBusy(false); setRunning(false); } }
  }
  async function runCheck() {
    if (!o.data.canWriteData()) return;
    if (o.scopeKind !== "book" && !o.data.scopeReady[o.scopeKind]) return;
    if (!o.selectedRules.length) { setActionError("至少选择一条检查规则。"); return; }
    if (o.scopeKind !== "book" && !o.scopeId) { setActionError(`请选择要检查的${CONTINUITY_SCOPE_LABELS[o.scopeKind]}。`); return; }
    await write(async () => {
      const result = await novelContinuityRun(o.projectId, o.scopeKind, o.scopeKind === "book" ? null : o.scopeId,
        o.selectedRules, requireNovelRevision(o.data.snapshot?.revision));
      if (!o.data.current()) return;
      await o.data.loadAll(false);
      if (o.data.current()) {
        const changed = result.createdCount + result.refreshedCount;
        const detected = changed > 0 ? `检出 ${changed} 条，新增 ${result.createdCount} 条` : "本次所选规则未检出问题";
        o.onNotice("ok", `${detected}，${result.staleCount} 条原问题转为需复核。`);
      }
    }, true);
  }
  async function updateFinding(status: ContinuityStatus, reason: string) {
    const target = o.reasonTarget; if (!target) return;
    await write(async () => {
      if (!o.data.snapshot?.findings.some(row => row.id === target.id)) throw new Error("Finding 已删除，原因草稿已保留，请复制后放弃草稿");
      await novelContinuityFindingUpdate(o.projectId, target.id, status, reason, requireNovelRevision(target.revision));
      if (!o.data.current()) return;
      o.onUpdated(target.id); await o.data.loadAll(false);
      if (o.data.current()) o.onNotice("ok", `已更新为「${CONTINUITY_STATUS_LABELS[status]}」。`);
    });
  }
  async function previewDelete(finding: NovelContinuityFinding) {
    await write(async () => {
      const expected = requireNovelRevision(finding.revision);
      const preview = await novelContinuityFindingDeletePreview(o.projectId, finding.id);
      if (!o.data.current()) return;
      if (preview?.projectId !== o.projectId || preview.target?.id !== finding.id || preview.target.revision !== expected ||
          !preview.canDelete || !preview.previewHash || !Number.isSafeInteger(preview.impact?.evidenceDeleted) ||
          !Number.isSafeInteger(preview.impact.historyEntriesDeleted)) {
        throw new Error("未取得当前连续性问题的删除影响，请重新读取后预览");
      }
      o.onDeletePreview(preview);
    });
  }
  async function deleteFinding() {
    const preview = o.deleteTarget; if (!preview) return;
    const { target, previewHash } = preview;
    await write(async () => {
      await novelContinuityFindingDelete(o.projectId, target.id, target.revision, previewHash);
      if (!o.data.current()) return;
      o.onDeleted(target.id); await o.data.loadAll(false);
      if (o.data.current()) o.onNotice("ok", "已删除这条已处理问题及其证据与状态历史。");
    });
  }
  return { busy, running, actionError, setActionError, runCheck, updateFinding, previewDelete, deleteFinding };
}
