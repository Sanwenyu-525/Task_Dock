import { useEffect, useRef, useState } from "react";
import { errorText } from "./shared";
import {
  novelTextSearchIndexStatus,
  novelTextSearchRebuildIndex,
  type NovelTextSearchIndexStatus,
} from "./NovelTextSearchIpc";

const MAX_REBUILD_ROUNDS = 500;

function stateLabel(status: NovelTextSearchIndexStatus) {
  if (status.state === "current") return "已同步";
  if (status.indexedDocuments === 0) return "尚未建立";
  return "待更新";
}

function pendingReasons(status: NovelTextSearchIndexStatus) {
  return [
    status.staleDocuments > 0 ? `已变化 ${status.staleDocuments}` : "",
    status.missingDocuments > 0 ? `未索引 ${status.missingDocuments}` : "",
    status.removedDocuments > 0 ? `已移除 ${status.removedDocuments}` : "",
  ].filter(Boolean).join("，");
}

function statusSummary(status: NovelTextSearchIndexStatus) {
  if (status.state === "current") {
    return `已索引 ${status.upToDateDocuments} / ${status.currentDocuments} 份正文与资料，可直接搜索。`;
  }
  if (status.indexedDocuments === 0) {
    return `尚未建立索引，共 ${status.currentDocuments} 份正文与资料。首次搜索会自动补齐，也可以现在手动分批建立。`;
  }
  const reasons = pendingReasons(status);
  return `当前 ${status.currentDocuments} 份正文与资料中有 ${status.pendingDocuments} 份待处理${reasons ? `（${reasons}）` : ""}；首次搜索也会自动补齐变化内容。`;
}

export interface NovelTextSearchIndexPanelProps {
  projectId: string;
  active: boolean;
  disabled?: boolean;
  onRebuildingChange?: (rebuilding: boolean) => void;
}

/** 显式展示本书正文/资料的全文索引状态，并按后端游标分批重建。 */
export function NovelTextSearchIndexPanel({
  projectId,
  active,
  disabled = false,
  onRebuildingChange,
}: NovelTextSearchIndexPanelProps) {
  const [status, setStatus] = useState<NovelTextSearchIndexStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [progress, setProgress] = useState<{ processed: number; total: number } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const alive = useRef(true);
  const loadRequest = useRef(0);
  const rebuildRequest = useRef(0);
  const stopRef = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      ++loadRequest.current;
      ++rebuildRequest.current;
    };
  }, []);

  async function refreshStatus() {
    const generation = ++loadRequest.current;
    setLoading(true);
    setError("");
    try {
      const next = await novelTextSearchIndexStatus(projectId);
      if (generation !== loadRequest.current || !alive.current) return;
      if (next.projectId !== projectId) {
        throw new Error("索引状态与当前小说不一致，请重新打开全文搜索。");
      }
      setStatus(next);
    } catch (cause) {
      if (generation === loadRequest.current && alive.current) setError(errorText(cause));
    } finally {
      if (generation === loadRequest.current && alive.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (!active) return;
    void refreshStatus();
  }, [projectId, active]);

  async function applyRebuiltStatus(generation: number) {
    const next = await novelTextSearchIndexStatus(projectId);
    if (generation !== rebuildRequest.current || !alive.current) return false;
    if (next.projectId !== projectId) {
      throw new Error("索引状态与当前小说不一致，请重新打开全文搜索。");
    }
    setStatus(next);
    return true;
  }

  async function rebuild() {
    if (disabled || loading || rebuilding) return;
    const generation = ++rebuildRequest.current;
    stopRef.current = false;
    setRebuilding(true);
    setStopping(false);
    setError("");
    setNotice("");
    setProgress(null);
    onRebuildingChange?.(true);
    let processed = 0;
    let total = 0;
    try {
      let cursor: string | null = null;
      for (let round = 0; round < MAX_REBUILD_ROUNDS; round += 1) {
        if (stopRef.current) {
          await applyRebuiltStatus(generation);
          if (generation !== rebuildRequest.current || !alive.current) return;
          setProgress(null);
          setNotice(`已停止重建：已完成 ${processed}${total > 0 ? ` / ${total}` : ""} 份，已完成的批次会保留。`);
          return;
        }
        const page = await novelTextSearchRebuildIndex(projectId, cursor);
        if (generation !== rebuildRequest.current || !alive.current) return;
        if (page.projectId !== projectId) {
          throw new Error("索引重建结果与当前小说不一致，请重试。");
        }
        processed += page.processedDocuments;
        total = page.totalDocuments;
        setProgress({ processed, total });
        if (page.done) {
          if (processed !== total) {
            throw new Error("索引重建进度与内容数量不一致，请重新开始。");
          }
          if (!await applyRebuiltStatus(generation)) return;
          setProgress(null);
          setNotice(`索引已重建：共 ${total} 份正文与资料。`);
          return;
        }
        if (stopRef.current) {
          await applyRebuiltStatus(generation);
          if (generation !== rebuildRequest.current || !alive.current) return;
          setProgress(null);
          setNotice(`已停止重建：已完成 ${processed} / ${total} 份，已完成的批次会保留。`);
          return;
        }
        if (!page.nextCursor || page.nextCursor === cursor) {
          throw new Error("索引重建分页标记未推进，请重新开始。");
        }
        cursor = page.nextCursor;
      }
      throw new Error("索引重建批次过多，请重新开始。");
    } catch (cause) {
      if (generation === rebuildRequest.current && alive.current) {
        setProgress(null);
        setError(errorText(cause));
        if (processed > 0) {
          setNotice(`已完成 ${processed}${total > 0 ? ` / ${total}` : ""} 份，已完成的批次会保留；可重新开始重建。`);
        }
      }
    } finally {
      if (generation === rebuildRequest.current && alive.current) {
        setRebuilding(false);
        setStopping(false);
        onRebuildingChange?.(false);
      }
    }
  }

  if (!active) {
    return <section className="novel-text-search-index-panel" aria-label="全文索引管理">
      <p className="novel-meta">外部文件按「外部资料」的扫描结果检索，不写入全文索引；切换到「全部 / 正文 / 本书资料」可查看或重建正文与资料索引。</p>
    </section>;
  }

  return <section className="novel-text-search-index-panel" aria-label="全文索引管理" aria-busy={loading || rebuilding}>
    <div className="novel-text-search-index-head">
      <h3>全文索引</h3>
      {status && <span className={`novel-text-search-index-badge is-${status.state}`}>{stateLabel(status)}</span>}
      {loading && !status && <span className="novel-meta">正在检查索引状态…</span>}
    </div>
    {status && <>
      <p className="novel-meta" role="status">{statusSummary(status)}</p>
      {status.indexedDocuments > 0 && <p className="novel-meta">
        索引构成：正文 {status.indexedChapters} 份 · 关联笔记 {status.indexedNotes} 份 · 知识文档 {status.indexedKnowledgeDocuments} 份
      </p>}
    </>}
    {progress && <p className="novel-meta" role="status">
      {progress.total > 0
        ? `正在分批重建：已完成 ${progress.processed} / ${progress.total} 份`
        : "正在准备分批重建…"}
    </p>}
    {notice && <p className="novel-meta" role="status">{notice}</p>}
    {error && <p role="alert" className="novel-text-search-error">{error}</p>}
    <p className="novel-meta">
      重建只写入独立的全文索引，不改动正文、笔记或知识文档；已完成批次会保留，关闭窗口或停止后再次开始需从头处理。外部文件不在此索引内。
    </p>
    <div className="novel-text-search-index-actions">
      <button type="button" className="ws-btn" disabled={loading || rebuilding || disabled}
        onClick={() => void refreshStatus()}>{loading ? "检查中…" : "刷新状态"}</button>
      {rebuilding
        ? <button type="button" className="ws-btn" disabled={stopping}
          onClick={() => { stopRef.current = true; setStopping(true); }}>
          {stopping ? "正在停止…" : "停止重建"}
        </button>
        : <button type="button" className="ws-btn ws-btn-primary" disabled={loading || disabled}
          onClick={() => void rebuild()}>重建索引</button>}
    </div>
  </section>;
}
