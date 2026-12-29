import { useEffect, useRef, useState } from "react";
import { Dialog, Select } from "../../../components/ui";
import { registerModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps } from "../types";
import { BetaReadReviewRoundDialog } from "./BetaReadReviewRoundDialog";
import { ContinuityReviewEvidence } from "./ContinuityReviewEvidence";
import type { NovelContinuityFinding } from "./continuity";
import {
  novelContinuityReviewConvert, novelContinuityReviewPreview, novelContinuityReviewSource,
  type ContinuityReviewConversion, type ContinuityReviewPreview, type ContinuityReviewSource,
} from "./continuityReviewIpc";
import { novelReviewRoundSave, novelReviewSnapshot } from "./reviewIpc";
import { REVIEW_ROUND_SCOPE_LABELS, REVIEW_ROUND_STATUS_LABELS, type NovelReviewRound, type NovelReviewRoundDraft } from "./revisionsReview";
import { errorText, Field } from "./shared";
import type { NovelChapterSummary } from "./types";
import { useNovelWriteSession } from "./useNovelWriteSession";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { CONTINUITY_REVIEW_SOURCE_KINDS, matchesContinuityReviewSource } from "./continuityReviewSourceContract";

type Props = {
  finding: NovelContinuityFinding;
  chapters: NovelChapterSummary[];
  archived: boolean;
  busy: boolean;
  blocked: boolean;
  navigateTo?: CreativeModuleProps["navigateTo"];
  onBusyChange?: (busy: boolean) => void;
};

export function ContinuityReviewLink(props: Props) {
  return <ContinuityReviewContent key={JSON.stringify([props.finding.projectId, props.finding.id, props.finding.revision])} {...props} />;
}

function ContinuityReviewContent({ finding, chapters, archived, busy, blocked, navigateTo, onBusyChange }: Props) {
  const projectId = finding.projectId;
  const [source, setSource] = useState<ContinuityReviewSource | null>(null);
  const knownSource = useRef<ContinuityReviewSource | null>(null);
  const [sourceLoading, setSourceLoading] = useState(true);
  const [sourceError, setSourceError] = useState("");
  const [rounds, setRounds] = useState<NovelReviewRound[]>([]);
  const [roundLoading, setRoundLoading] = useState(true);
  const [roundError, setRoundError] = useState("");
  const [roundId, setRoundId] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<ContinuityReviewPreview | null>(null);
  const [roundDialog, setRoundDialog] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [conversion, setConversion] = useState<ContinuityReviewConversion | null>(null);
  const alive = useRef(true);
  const locked = useRef(false);
  const busyCallback = useRef(onBusyChange);
  busyCallback.current = onBusyChange;
  const session = useNovelWriteSession(projectId, archived);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; busyCallback.current?.(false); };
  }, []);

  useEffect(() => {
    let active = true;
    setSourceLoading(true); setSourceError("");
    setRoundLoading(true); setRoundError("");
    // 旧关联独立读取；归档、轮次失败或轮次为空均不能遮蔽不可变来源。
    void novelContinuityReviewSource(projectId, { findingId: finding.id }).then(value => {
      if (!active) return;
      if (value === null) {
        if (knownSource.current) throw new Error("此前的来源凭证未返回，请重新核验");
        setSource(null);
      } else {
        if (!value || !matchesContinuityReviewSource(value, projectId, { findingId: finding.id })) throw new Error("来源凭证与当前发现不一致");
        knownSource.current = value; setSource(value);
      }
    }).catch(cause => { if (active) setSourceError(errorText(cause)); })
      .finally(() => { if (active) setSourceLoading(false); });
    void novelReviewSnapshot(projectId).then(value => {
      if (!active) return;
      if (!Array.isArray(value?.rounds) || value.rounds.some(row => row.projectId !== projectId)) throw new Error("轮次列表不属于当前项目");
      const available = value.rounds.filter(row => row.scopeValid && ["planned", "active"].includes(row.status));
      setRounds(available);
      // 只在未选择轮次时默认首项，CLI 删除明确选中的轮次不会偷偷改选。
      setRoundId(current => current || available[0]?.id || "");
    }).catch(cause => { if (active) setRoundError(errorText(cause)); })
      .finally(() => { if (active) setRoundLoading(false); });
    return () => { active = false; };
  }, [projectId, finding.id, attempt]);

  useEffect(() => {
    if (!preview && !roundDialog && !working) return;
    return registerModuleGuard({ id: `continuity-review:${projectId}:${finding.id}`, label: () => "连续性转审校确认",
      isDirty: () => true, discard: () => { if (!locked.current) { setPreview(null); setRoundDialog(false); } } });
  }, [projectId, finding.id, preview, roundDialog, working]);

  const selectedRound = rounds.find(row => row.id === roundId);
  useProjectOperationRefresh(projectId, CONTINUITY_REVIEW_SOURCE_KINDS, () => setAttempt(value => value + 1), working || busy);
  const chapter = chapters.find(row => row.projectId === projectId && row.id === finding.scopeChapterId) ?? null;
  const linkedIssueId = source?.issueId ?? conversion?.issueId;
  const issueAvailable = source ? source.issueAvailable && source.reviewRoundAvailable : Boolean(conversion);
  const canWrite = !archived && !busy && !blocked && !sourceLoading && !sourceError && !roundLoading && !roundError && !linkedIssueId;
  const previewFresh = Boolean(preview && selectedRound && selectedRound.id === preview.reviewRound.id &&
    selectedRound.revision === preview.reviewRound.revision);

  function finishWorking() {
    locked.current = false;
    if (alive.current) { setWorking(false); busyCallback.current?.(false); }
  }
  async function readPreview() {
    if (!canWrite || !selectedRound || locked.current) return;
    locked.current = true; setWorking(true); setError(""); busyCallback.current?.(true);
    try {
      const value = await novelContinuityReviewPreview(projectId, finding.id, selectedRound.id);
      if (!alive.current) return;
      if (value.projectId !== projectId || value.finding.id !== finding.id || value.reviewRound.id !== selectedRound.id) {
        throw new Error("预览不属于当前发现与轮次，请重新读取后再试");
      }
      if (value.existing) {
        if (!matchesContinuityReviewSource(value.existing, projectId, { findingId: finding.id })) throw new Error("预览返回的来源凭证与当前发现不一致");
        knownSource.current = value.existing; setSource(value.existing); return;
      }
      if (value.finding.revision !== finding.revision) throw new Error("连续性发现已更新，请刷新检查结果后重新预览，当前证据不会用于转换");
      if (value.reviewRound.revision !== selectedRound.revision) {
        setAttempt(version => version + 1);
        throw new Error("审校轮次已更新，请重新预览");
      }
      setPreview(value);
    } catch (cause) { if (alive.current) setError(errorText(cause)); }
    finally { finishWorking(); }
  }
  async function createRound(draft: NovelReviewRoundDraft) {
    if (locked.current) return;
    if (!canWrite) { setError("关联或轮次尚未核验，请等待刷新或取消后重试"); return; }
    const ticket = session.begin(); if (!ticket) return;
    locked.current = true; setWorking(true); setError(""); busyCallback.current?.(true);
    try {
      const saved = await novelReviewRoundSave(projectId, draft);
      if (!ticket.current()) return;
      setRounds(rows => [...rows.filter(row => row.id !== saved.id), saved]);
      setRoundId(saved.id); setRoundDialog(false);
    } catch (cause) { if (ticket.current()) setError(errorText(cause)); }
    finally { if (ticket.finish()) finishWorking(); }
  }
  async function confirmConversion() {
    if (!canWrite || !previewFresh || !preview?.canConvert || !preview.previewHash || locked.current) return;
    const ticket = session.begin(); if (!ticket) return;
    locked.current = true; setWorking(true); setError(""); busyCallback.current?.(true);
    try {
      const result = await novelContinuityReviewConvert(projectId, {
        findingId: preview.finding.id, reviewRoundId: preview.reviewRound.id,
        expectedFindingRevision: preview.finding.revision, expectedRoundRevision: preview.reviewRound.revision,
        previewHash: preview.previewHash, confirm: true,
      });
      if (!ticket.current()) return;
      setConversion(result); setPreview(null); setAttempt(value => value + 1);
    } catch (cause) {
      if (ticket.current()) { setError(errorText(cause)); setPreview(null); setAttempt(value => value + 1); }
    } finally { if (ticket.finish()) finishWorking(); }
  }

  return <section className="novel-cnt-section" aria-label="连续性发现转审校">
    <header className="novel-cnt-section-head"><h4>审校关联</h4></header>
    {sourceLoading && !linkedIssueId && <p className="novel-meta">正在核验已有审校关联…</p>}
    {sourceError && <p className="novel-field-error" aria-live="polite">审校关联读取失败：{sourceError}。{linkedIssueId
      ? "已确认的转换结果仍保留，可重新读取来源凭证。" : "重新核验后才能转换。"}</p>}
    {linkedIssueId ? <>
      <p role="status">{conversion?.created ? "已转为审校问题，原发现与证据凭证均已保留。" : "此发现已关联审校问题，转换时的来源凭证仍保留。"}</p>
      {sourceLoading ? <p className="novel-meta">正在核验关联是否仍可打开…</p> : sourceError ? null : issueAvailable && navigateTo ? <button type="button" className="novel-btn" disabled={busy || blocked}
        onClick={() => navigateTo({ moduleId: "review", issueId: linkedIssueId })}>打开关联审校问题</button>
        : <p className="novel-meta">{issueAvailable ? "当前无法定位审校页，请稍后重试。" : "原审校问题或轮次已删除；已有来源凭证保留，不会再次转换。"}</p>}
      {source && <details><summary>查看转换时的来源凭证</summary>
        <ContinuityReviewEvidence finding={source.snapshot.finding} baseline={source.snapshot.chapterBaseline} />
      </details>}
    </> : archived ? <p className="novel-meta">项目已归档，不能新增审校问题；已有的审校关联仍可回查。</p> : <>
      <p className="novel-meta">先选择审校轮次并核对发现证据；确认后才会创建问题并保留来源，不改写正文。</p>
      {blocked && <p className="novel-meta">请先提交或放弃当前处理备注，并确认发现仍可用，再转为审校问题。</p>}
      {roundError && <p className="novel-field-error" aria-live="polite">审校轮次读取失败：{roundError}</p>}
      {roundLoading ? <p className="novel-meta">正在读取可用审校轮次…</p> : rounds.length ? <Field label="目标审校轮次">
        <Select ariaLabel="连续性目标审校轮次" value={selectedRound?.id ?? ""} block disabled={!canWrite || working}
          options={rounds.map(row => ({ value: row.id, label: `${row.name} · ${REVIEW_ROUND_SCOPE_LABELS[row.scopeKind]}` }))}
          onChange={value => { setRoundId(value); setPreview(null); setError(""); }} />
      </Field> : !roundError && <p className="novel-meta">还没有可用的审校轮次，可以在此新建；已完成或已取消的轮次不能接收新问题。</p>}
      {roundId && !selectedRound && !roundLoading && !roundError && <p className="novel-meta" role="status">原选轮次已不可用，请重新选择。</p>}
      <div className="novel-form-actions">
        <button type="button" className="novel-btn" disabled={!canWrite || working || roundLoading || !selectedRound}
          onClick={() => void readPreview()}>{working && !roundDialog ? "正在核对…" : "预览转为审校问题"}</button>
        <button type="button" className="novel-btn" disabled={!canWrite || working || roundLoading || Boolean(roundError)}
          onClick={() => { setError(""); setRoundDialog(true); }}>新建审校轮次</button>
      </div>
    </>}
    <button type="button" className="novel-btn-ghost" disabled={working || busy || sourceLoading || roundLoading}
      onClick={() => { setError(""); setAttempt(value => value + 1); }}>重新读取审校关联与轮次</button>
    {error && !roundDialog && <p className="novel-field-error" aria-live="polite">{error}</p>}
    {roundDialog && <BetaReadReviewRoundDialog chapter={chapter} busy={working || busy} error={error}
      onClose={() => { if (!locked.current) { setRoundDialog(false); setError(""); } }} onSave={draft => void createRound(draft)} />}
    {preview && <Dialog open title="核对连续性转审校" size="lg" dismissOnScrim={!working}
      onClose={() => { if (!locked.current) setPreview(null); }} footer={<>
        <button type="button" className="btn primary" disabled={!canWrite || !previewFresh || working || !preview.canConvert || !preview.previewHash}
          onClick={() => void confirmConversion()}>{working ? "正在转换…" : "确认转为审校问题"}</button>
        <button type="button" className="btn" disabled={working} onClick={() => setPreview(null)}>取消</button>
      </>}>
      <div className="novel-review-reference-content">
        <p>目标轮次：{preview.reviewRound.name} · {REVIEW_ROUND_SCOPE_LABELS[preview.reviewRound.scopeKind]} · {REVIEW_ROUND_STATUS_LABELS[preview.reviewRound.status]}</p>
        <ContinuityReviewEvidence finding={finding} baseline={preview.chapterBaseline}
          chapterTitle={chapters.find(row => row.id === preview.chapterBaseline?.chapterId)?.title} />
        <p>{preview.chapterBaseline ? preview.chapterBaseline.willCreateSnapshot
          ? "确认后将为关联章节生成审校基线快照，保留当前正文。"
          : "将关联已有正文快照作为审校基线。"
          : "本次保留发现及其证据，暂无可绑定的章节版本。"}</p>
        {(!previewFresh || linkedIssueId) && !roundLoading && !sourceLoading && <p className="novel-field-error" role="status">轮次或关联已变化，请取消后重新核验。</p>}
        {!preview.canConvert && <p className="novel-field-error" aria-live="polite">{preview.blockedReason || "当前发现或轮次不可转换，请重新核对。"}</p>}
      </div>
    </Dialog>}
  </section>;
}
