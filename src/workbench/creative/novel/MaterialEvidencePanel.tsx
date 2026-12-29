import { useEffect, useState } from "react";
import { novelMaterialEvidencePreview, type MaterialEvidencePreview } from "./materialEvidenceIpc";
import type { NovelManuscriptRevision } from "./manuscriptTypes";
import { errorText } from "./shared";
import { MaterialReviewHistory, matchesMaterialEvidenceReview, type MaterialHistoryState } from "./MaterialReviewHistory";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { MaterialReviewAction } from "./MaterialReviewAction";
import { MaterialProposalPanel } from "./MaterialProposalPanel";
import "./materialEvidencePanel.css";

interface Props {
  projectId: string;
  selected: NovelManuscriptRevision;
  currentContentSha256: string;
  archived?: boolean;
}

const EVIDENCE_OPERATION_KINDS = ["novel.chapter", "novel.manuscript_revision", "novel.character", "novel.worldview"] as const;
const STATUS_LABEL = { candidate: "待核实", unknown: "身份待确认", stale: "旧版证据" } as const;

type Result = { key: string; preview?: MaterialEvidencePreview; error?: string };

// Mount this only for the selected milestone, not every autosave or every revision.
export function MaterialEvidencePanel({ projectId, selected, currentContentSha256, archived = false }: Props) {
  const { id, chapterId, contentSha256, source } = selected;
  const milestone = source === "milestone" && selected.projectId === projectId;
  const key = JSON.stringify([projectId, chapterId, id, selected.revisionNo, source, contentSha256, currentContentSha256]);
  const [result, setResult] = useState<Result>();
  const [retry, setRetry] = useState(0);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [history, setHistory] = useState<MaterialHistoryState>();
  const historyKey = JSON.stringify([projectId,chapterId,historyRefresh]);
  const historyState = history?.key === historyKey && !history.loading && !history.error ? history : undefined;
  useProjectOperationRefresh(projectId,EVIDENCE_OPERATION_KINDS,()=>{
    setResult(undefined);setRetry(value=>value+1);setHistoryRefresh(value=>value+1);
  });
  useEffect(() => {
    if (!milestone) return;
    let cancelled = false;
    novelMaterialEvidencePreview(projectId, id).then((preview) => {
      if (cancelled) return;
      if (!preview || preview.projectId !== projectId || preview.chapterId !== chapterId
        || preview.revisionId !== id || preview.revisionNo !== selected.revisionNo || preview.contentSha256 !== contentSha256
        || preview.providerStatus !== "ai_unavailable" || !Object.hasOwn(STATUS_LABEL,preview.status)
        || typeof preview.coverageComplete !== "boolean" || !Array.isArray(preview.candidates)
        || preview.candidates.length > 80 || new Set(preview.candidates.map(item=>item?.id)).size !== preview.candidates.length
        || preview.candidates.some(item=>!item || !item.id || !Object.hasOwn(STATUS_LABEL,item.status)
          || !Number.isSafeInteger(item.targetRevision) || item.targetRevision < 0 || !item.targetId || !item.quote
          || !["character","worldview"].includes(item.targetType) || !Number.isSafeInteger(item.byteStart) || !Number.isSafeInteger(item.byteEnd)
          || item.byteStart < 0 || item.byteEnd <= item.byteStart)) {
        setResult({ key, error: "返回的材料证据不属于当前快照。" });
        return;
      }
      setResult({ key, preview });
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ key, error: errorText(error) });
    });
    return () => { cancelled = true; };
  }, [milestone, projectId, chapterId, id, selected.revisionNo, contentSha256, key, retry]);

  if (selected.projectId !== projectId) return null;
  if (!milestone) return <><MaterialReviewHistory projectId={projectId} chapterId={chapterId} refresh={historyRefresh} onRead={setHistory} />
    <MaterialProposalPanel projectId={projectId} selected={selected} currentContentSha256={currentContentSha256} archived={archived} /></>;
  const current = result?.key === key ? result : undefined;
  const preview = current?.preview;
  const stale = currentContentSha256 !== contentSha256 || preview?.status === "stale";

  return (
    <>
    <article className="novel-rev-info-card novel-material-evidence" aria-label="资料维护候选">
      <header className="novel-material-evidence-head">
        <h4>资料维护候选</h4>
        <span className="novel-rev-badge">里程碑 v{selected.revisionNo}</span>
      </header>
      <p className="novel-rev-meta">仅根据正文原词命中现有人物与设定名称，不代表事实已确认。AI 分析尚未接入，不会自动修改资料。</p>
      {!current && <p role="status">正在读取当前快照证据…</p>}
      {current?.error && (
        <p role="alert">
          证据读取失败：{current.error}{" "}
          <button type="button" className="novel-btn-ghost" onClick={() => { setResult(undefined); setRetry((value) => value + 1); }}>重试</button>
        </p>
      )}
      {preview && (
        <>
          {stale && <p role="status">当前正文已变化或章节不再活动，本次仅展示历史证据。</p>}
          {!preview.coverageComplete && <p role="status">达到本轮扫描范围上限，未覆盖全部正文或全部资料。</p>}
          {!archived && preview.candidates.length > 0 && !historyState && <p className="novel-rev-meta">先核对已有审查记录，再登记新的结论。</p>}
          {!archived && historyState && historyState.cursor !== null && preview.candidates.some(item=>!historyState.rows.some(row=>matchesMaterialEvidenceReview(row,preview,item))) &&
            <p className="novel-rev-meta">部分候选尚未核对完整历史；可继续读取下方记录。</p>}
          {preview.candidates.length === 0 ? (
            <p>在本次扫描范围内没有找到可核对的名称证据。</p>
          ) : (
            <ul className="novel-material-evidence-list">
              {preview.candidates.map((item) => (
                <li key={item.id}>
                  <div className="novel-material-evidence-head">
                    <strong>{item.targetName}</strong>
                    <span className="novel-rev-badge">{STATUS_LABEL[stale ? "stale" : item.status]}</span>
                  </div>
                  <p className="novel-rev-meta">{item.targetType === "character" ? "人物" : "世界观"} · 资料修订 {item.targetRevision}</p>
                  <p>原文证据：{item.quote}</p>
                  <MaterialReviewAction preview={preview} item={item} stale={stale} archived={archived}
                    historyRows={historyState?.rows} historyChecked={!!historyState && (historyState.cursor === null || historyState.rows.some(row=>matchesMaterialEvidenceReview(row,preview,item)))}
                    onRecorded={() => setHistoryRefresh((value) => value + 1)}
                    onUncertain={() => setHistoryRefresh((value) => value + 1)} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </article>
    <MaterialProposalPanel projectId={projectId} selected={selected} currentContentSha256={currentContentSha256} archived={archived} />
    <MaterialReviewHistory projectId={projectId} chapterId={chapterId} refresh={historyRefresh} onRead={setHistory} tracked={preview} />
    </>
  );
}

