import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BookOpenText, ListTree, RefreshCw } from "lucide-react";
import { SearchField, Select, WorkspaceState } from "../../../components/ui";
import { useFullViewVisible } from "../../../hooks/useMainUiVisible";
import { OUTLINE_NODE_KIND_LABELS, OUTLINE_NODE_STATUS_LABELS, type NovelStoryPlanningSnapshot } from "./storyPlanning";
import { novelOutlineProgressRead, type OutlineProgressSnapshot } from "./outlineProgressIpc";
import { deriveOutlineProgress, filterOutlineProgress, OUTLINE_PROGRESS_LABELS, type OutlineProgressKind, type OutlineProgressView, type OutlineProgressRow } from "./outlineProgress";
import { errorText } from "./shared";
import "./outlineProgress.css";

const PAGE_SIZE = 50;
export function OutlineProgressPanel({ projectId, snapshot, pausedAt, initialView, onReadChapter, blocked, archived, onOpenNode, onPlanChapter, openManuscriptChapter, refreshPlanning }: {
  projectId: string;
  snapshot: NovelStoryPlanningSnapshot;
  pausedAt?: string | null;
  initialView?: OutlineProgressView;
  onReadChapter?: (chapterId: string, view: OutlineProgressView) => void;
  blocked: boolean;
  archived: boolean;
  onOpenNode: (nodeId: string) => void;
  onPlanChapter?: (chapterId: string) => void;
  openManuscriptChapter?: (chapterId: string | null) => void;
  refreshPlanning: () => Promise<void>;
}) {
  const [data, setData] = useState<OutlineProgressSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(initialView?.query ?? "");
  const [kind, setKind] = useState<OutlineProgressKind | "all">(initialView?.kind ?? "all");
  const [volume, setVolume] = useState(initialView?.volume ?? "all");
  const [onlyIssues, setOnlyIssues] = useState(initialView?.onlyIssues ?? false);
  const [page, setPage] = useState(0);
  const resultsRef = useRef<HTMLUListElement>(null);
  const returnRow = useRef<{ rowId: string; page?: number } | null>(initialView ?? null);
  const request = useRef(0);
  const visible = useFullViewVisible();
  async function read() {
    const sequence = ++request.current;
    setLoading(true); setError(null);
    try {
      const result = await novelOutlineProgressRead(projectId);
      if (sequence !== request.current) return;
      if (result?.projectId !== projectId || !Number.isInteger(result.outlineRevision)
        || !Array.isArray(result.nodes) || !Array.isArray(result.chapters) || !Array.isArray(result.volumes)) {
        throw new Error("未取得完整的进度对照快照");
      }
      setData(result);
    } catch (cause) {
      if (sequence === request.current) setError(errorText(cause));
    } finally {
      if (sequence === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (pausedAt) {
      returnRow.current = { rowId: pausedAt };
      setLoading(true);
    } else if (visible) void read();
    return () => { request.current += 1; };
    // 父页已订阅大纲/正文/卷的外部提交，快照更新时补读同一事务的对照事实。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, snapshot, visible, pausedAt]);
  useEffect(() => { setPage(0); }, [projectId, query, kind, volume, onlyIssues]);
  const current = data?.projectId === projectId ? data : null;
  const progress = useMemo(() => current ? deriveOutlineProgress(current) : null, [current]);
  const filtered = useMemo(() => filterOutlineProgress(progress?.rows ?? [], { query, kind, volume, onlyIssues }),
    [progress, query, kind, volume, onlyIssues]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const activePage = Math.min(page, pages - 1);
  // 回退也要写回状态；否则数据恢复时会无操作地跳回已经离开的旧页。
  useEffect(() => {
    setPage((currentPage) => Math.min(currentPage, pages - 1));
  }, [pages]);
  // 补写后行 ID 由章节变为节点，按原章节找回；已不匹配筛选时留在最近的有效页。
  useLayoutEffect(() => {
    const origin = returnRow.current?.rowId;
    if (!origin || pausedAt || loading || error || !progress) return;
    const index = filtered.findIndex(row => row.id === origin ||
      (row.chapter && `chapter:${row.chapter.id}` === origin) ||
      row.droppedNodes.some(node => `node:${node.id}` === origin));
    const next = index < 0 ? Math.min(returnRow.current?.page ?? activePage, pages - 1) : Math.floor(index / PAGE_SIZE);
    if (page !== next) { setPage(next); return; }
    returnRow.current = null;
    const list = resultsRef.current;
    const target = index < 0 ? list?.firstElementChild : list?.children[index % PAGE_SIZE];
    target?.scrollIntoView?.({ block: "center", inline: "nearest" });
    list?.focus({ preventScroll: true });
  }, [pausedAt, loading, error, progress, filtered, activePage, page, pages]);
  const versionMismatch = current && current.outlineRevision !== snapshot.outlineRevision;
  const jumpBlocked = blocked || loading || Boolean(error) || Boolean(versionMismatch);
  function resetFilters() { setQuery(""); setKind("all"); setVolume("all"); setOnlyIssues(false); }
  function openPage(index: number) {
    setPage(index);
    resultsRef.current?.scrollIntoView?.({ block: "start", inline: "nearest" });
    resultsRef.current?.focus({ preventScroll: true });
  }
  if (pausedAt) return null;
  const volumeOptions = [
    { value: "all", label: "全部分卷与未绑定计划" },
    ...(current?.volumes ?? []).map((item) => ({ value: `volume:${item.id}`, label: item.title })),
    { value: "unfiled", label: "未分卷章节" }, { value: "unbound", label: "尚未绑定正文的计划" },
  ];
  return <section className="outline-progress" aria-label="大纲与正文进度对照" aria-busy={loading}>
    <header className="novel-planning-lead novel-planning-lead-row">
      <h2>进度对照</h2>
      <button type="button" className="novel-btn-ghost" disabled={loading || blocked}
        onClick={() => void read()}><RefreshCw size={14} />刷新进度对照</button>
    </header>
    {error && <WorkspaceState kind={current ? "stale-error" : "error"} title={current ? "更新失败，正在显示上次进度" : "进度对照读取失败"}
      hint={error} action={<button type="button" className="novel-btn" disabled={loading} onClick={() => void read()}>重新读取进度对照</button>} />}
    {loading && <WorkspaceState kind={current ? "refreshing" : "loading"} density="inline" title="正在读取进度对照…" />}
    {versionMismatch && <WorkspaceState kind="stale-error" title="大纲版本已变化，请更新故事规划后再定位"
      action={<button type="button" className="novel-btn" disabled={blocked} onClick={() => void refreshPlanning()}>更新故事规划</button>} />}
    {progress && <>
      <div className="outline-progress-statistics">
        <p className="outline-progress-summary" data-testid="outline-progress-summary">
          全书 {progress.totalChapters} 章 · {progress.writtenChapters} 章有正文 · {progress.totalWords.toLocaleString()} 字 · {progress.activePlans} 项当前大纲计划
        </p>
        <p className="novel-meta">{progress.counts.unbound} 项未绑定 · {progress.counts.empty} 项绑定空稿 · {progress.counts.written} 项已有正文 · {progress.counts.unplanned} 章无当前大纲关联</p>
      </div>
      <div role="search" className="outline-progress-filters" aria-label="筛选进度对照">
        <div className="outline-progress-field"><span>搜索章号、标题或大纲路径</span>
          <SearchField value={query} onChange={setQuery} ariaLabel="搜索进度对照" placeholder="如：全书12 / 卷内1 / 第十二章" />
        </div>
        <label className="outline-progress-field"><span>分卷</span>
          <Select value={volume} options={volumeOptions} onChange={setVolume} ariaLabel="进度对照分卷" block />
        </label>
        <label className="outline-progress-field"><span>正文关联情况</span>
          <Select value={kind} onChange={setKind} ariaLabel="进度对照类型" block options={[
            { value: "all", label: `全部（${progress.rows.length} 项）` },
            ...Object.entries(OUTLINE_PROGRESS_LABELS).map(([value, label]) => ({ value: value as OutlineProgressKind, label: `${label}（${progress.counts[value as OutlineProgressKind]}）` })),
          ]} />
        </label>
        <label className="outline-progress-check"><input type="checkbox" name="progress-issues" checked={onlyIssues} onChange={(event) => setOnlyIssues(event.target.checked)} />仅看状态待核对（{progress.issueCount}）</label>
      </div>
      <p className="novel-meta" role="status">符合筛选 {filtered.length} 项，当前显示 {filtered.length ? activePage * PAGE_SIZE + 1 : 0}–{Math.min((activePage + 1) * PAGE_SIZE, filtered.length)} 项。</p>
      {filtered.length > 0 ? <ul ref={resultsRef} className="outline-progress-list" aria-label="进度对照结果" tabIndex={-1}>
        {filtered.slice(activePage * PAGE_SIZE, (activePage + 1) * PAGE_SIZE).map((row) => <ProgressRow key={row.id} row={row}
          blocked={jumpBlocked} onOpenNode={onOpenNode} onPlanChapter={archived ? undefined : onPlanChapter}
          openManuscriptChapter={onReadChapter && row.chapter
            ? () => onReadChapter(row.chapter!.id, { rowId: row.id, query, kind, volume, onlyIssues, page: activePage })
            : openManuscriptChapter} />)}
      </ul> : <WorkspaceState kind={progress.rows.length ? "no-results" : "no-data"} title={progress.rows.length ? "没有符合筛选条件的记录" : "还没有章节计划或正文"}
        hint={progress.rows.length ? "可清除筛选，或更换章号、标题和分卷。" : "在大纲中创建章节引用，或进入正文建立章节后，这里会显示对照。"}
        action={progress.rows.length ? <button type="button" className="novel-btn-ghost" onClick={resetFilters}>清除进度筛选</button>
          : <button type="button" className="novel-btn" disabled={jumpBlocked} onClick={() => onOpenNode("")}>查看大纲</button>} />}
      {pages > 1 && <nav className="outline-progress-pagination" aria-label="进度对照分页">
        <button type="button" className="novel-btn-ghost" disabled={activePage === 0} onClick={() => openPage(activePage - 1)}>上一页</button>
        <span className="novel-meta">第 {activePage + 1} / {pages} 页</span>
        <button type="button" className="novel-btn-ghost" disabled={activePage === pages - 1} onClick={() => openPage(activePage + 1)}>下一页</button>
      </nav>}
      <p className="novel-meta">全书统计按实际章去重。另有 {progress.structuralNodes} 个无正文关联的结构节点、{progress.droppedPlans} 个舍弃节点。计划状态和定稿由作者确认。</p>
      {blocked && <p className="novel-meta" role="status">请先保存或取消故事规划修改，再跳转。</p>}
      {archived && <p className="novel-meta">归档项目可查阅进度和正文。</p>}
    </>}
  </section>;
}

function ProgressRow({ row, blocked, onOpenNode, onPlanChapter, openManuscriptChapter }: {
  row: OutlineProgressRow;
  blocked: boolean;
  onOpenNode: (nodeId: string) => void;
  onPlanChapter?: (chapterId: string) => void;
  openManuscriptChapter?: (chapterId: string | null) => void;
}) {
  const title = row.node?.title ?? row.chapter!.title;
  const chapterPath = row.chapter && [
    `全书${row.chapter.bookNumber}`, row.chapter.volumeTitle ?? "未分卷",
    row.chapter.volumeNumber !== null && `卷内${row.chapter.volumeNumber}`, row.node && row.chapter.title,
  ].filter(Boolean).join(" / ");
  return <li className="outline-progress-row" data-testid={row.id}>
    <div className="outline-progress-copy">
      {row.path.length > 0 && <p className="novel-meta">{row.path.join(" / ")}</p>}
      <h3>{title}</h3>
      {row.node && <p className="novel-meta">{`${OUTLINE_NODE_KIND_LABELS[row.node.nodeKind]} · 计划标记：${OUTLINE_NODE_STATUS_LABELS[row.node.status]}`}</p>}
      <p><strong>{OUTLINE_PROGRESS_LABELS[row.kind]}</strong>{row.chapter
        ? ` · ${chapterPath} · ${row.chapter.wordCount.toLocaleString()} 字`
        : " · 可在大纲中绑定已有章节或新建章节"}</p>
      {row.droppedNodes.length > 0 && <p className="novel-meta">仅关联已舍弃计划：{row.droppedNodes.map((node) => node.title).join("、")}。{onPlanChapter ? "补写章纲会新建计划，不会恢复已舍弃的计划。" : "恢复或重新关联后才计入当前计划。"}</p>}
      {row.issues.map((issue) => <p key={issue} className="outline-progress-issue">待核对：{issue}</p>)}
    </div>
    <div className="outline-progress-actions">
      {row.node && <button type="button" className="novel-btn-ghost" disabled={blocked} onClick={() => onOpenNode(row.node!.id)} aria-label={`查看大纲节点：${row.node.title}`}><ListTree size={14} />查看大纲</button>}
      {row.kind === "unplanned" && row.chapter && onPlanChapter && <button type="button" className="novel-btn-ghost" disabled={blocked}
        onClick={() => onPlanChapter(row.chapter!.id)} aria-description={chapterPath ?? undefined} aria-label={`补写章纲：${row.chapter.title}`}><ListTree size={14} />补写章纲</button>}
      {row.chapter && openManuscriptChapter && <button type="button" className="novel-btn-ghost" disabled={blocked} onClick={() => openManuscriptChapter(row.chapter!.id)} aria-description={chapterPath ?? undefined} aria-label={`查看正文：${row.chapter.title}`}><BookOpenText size={14} />查看正文</button>}
      {row.droppedNodes.map((node) => <button key={node.id} type="button" className="novel-btn-ghost" disabled={blocked} onClick={() => onOpenNode(node.id)} aria-label={`查看已舍弃大纲节点：${node.title}`}>查看舍弃计划</button>)}
    </div>
  </li>;
}
