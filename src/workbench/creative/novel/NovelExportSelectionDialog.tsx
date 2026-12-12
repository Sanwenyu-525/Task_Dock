import { useEffect, useId, useMemo, useState } from "react";
import { Checkbox, Dialog } from "../../../components/ui";
import { matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";
import { novelChapterList, novelVolumeList } from "./ipc";
import type { NovelExportDetail } from "./exportIpc";
import { errorText } from "./shared";
import type { NovelChapterSummary } from "./types";
import { readNovelDirectory } from "./readNovelDirectory";
import "./novelExportSelection.css";

type Volume = Awaited<ReturnType<typeof novelVolumeList>>["volumes"][number];
const PAGE_SIZE = 100;

/** 仅读取摘要；卷顺序沿用后端目录，点击顺序不改变交付顺序。 */
export function NovelExportSelectionDialog({ projectId, open, busy, error, repeatFrom, onClose, onExport }: {
  projectId: string; open: boolean; busy: boolean; error: string;
  repeatFrom?: NovelExportDetail;
  onClose: () => void; onExport: (chapterIds: string[]) => Promise<boolean>;
}) {
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [confirmedMissing, setConfirmedMissing] = useState(false);
  const source = repeatFrom?.record.projectId === projectId && repeatFrom.record.scopeKind === "selection"
    ? repeatFrom : undefined;
  const missing = useMemo(() => {
    if (!source) return [];
    const current = new Set(chapters.map(row => row.id));
    return source.chapters.filter(row => !current.has(row.chapterId));
  }, [chapters, source]);
  const formId = useId();

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true); setLoadError(""); setPage(0); setSearch("");
    setConfirmedMissing(false); setSelectedOnly(Boolean(source));
    setSelected(new Set(source?.chapters.map(row => row.chapterId)));
    void readNovelDirectory(projectId, novelChapterList, novelVolumeList, () => active).then(directory => {
      if (!active) return;
      setVolumes(directory.volumes); setChapters(directory.chapters);
    }).catch(cause => { if (active) setLoadError(errorText(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, projectId, refresh, source]);

  const chosen = useMemo(() => chapters.filter(row => selected.has(row.id)), [chapters, selected]);
  const selectionTooLarge = useMemo(() =>
    new TextEncoder().encode(JSON.stringify(chosen.map(row => row.id))).byteLength > 256 * 1024, [chosen]);
  const emptyCount = chosen.filter(row => !row.wordCount).length;
  const groups = [...volumes.map(volume => ({ id: volume.id, title: volume.title })), { id: null, title: "未分卷" }];
  const query = normalizeChapterSearch(search);
  const matchingGroups = new Set(groups.filter(group => matchesChapterSearch(group.title, query)).map(group => group.id));
  const matchingChapters = query ? chapters.filter(row => matchingGroups.has(row.volumeId) || matchesChapterSearch(row.title, query)) : chapters;
  const displayed = selectedOnly ? chosen : matchingChapters;
  const currentPage = Math.min(page, Math.max(0, Math.ceil(displayed.length / PAGE_SIZE) - 1));
  const visible = displayed.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const disabled = busy || loading || selectionTooLarge || Boolean(loadError) || (missing.length > 0 && !confirmedMissing);
  const toggle = (id: string, checked: boolean) => setSelected(old => {
    const next = new Set(old);
    if (checked) next.add(id); else next.delete(id);
    return next;
  });
  const close = () => { if (!busy) onClose(); };

  return <Dialog open={open} onClose={close} title="选择章节导出" size="lg" dismissOnScrim={!busy}
    panelClassName="novel-export-selection-dialog"
    footer={<div className="novel-text-export-tools">
      <button type="submit" form={formId} className="novel-btn"
        disabled={disabled || !chosen.length}>{busy ? "正在导出…" : "导出所选章节 TXT"}</button>
      <button type="button" className="novel-btn-ghost" disabled={busy} onClick={close}>取消</button>
    </div>}>
    <form id={formId} aria-label="确认选章交付" className="novel-export-selection"
      onSubmit={event => { event.preventDefault(); if (!disabled && chosen.length) void onExport(chosen.map(row => row.id)); }}>
      {source
        ? <p>沿用「{source.record.fileName}」的选章范围，按当前目录和已保存正文生成新文件。原稿保留，可返回章节目录调整选择。</p>
        : <p>只导出勾选章节的已保存正文，按卷章目录顺序排列；空章会保留标题。未保存的编辑不会进入交付稿。</p>}
      {loading && <p role="status">正在读取卷章目录…</p>}
      {loadError && <p role="alert">{loadError} <button type="button" className="novel-pub-link"
        onClick={() => setRefresh(n => n + 1)}>重试读取目录</button></p>}
      {error && <p role="alert">{error} 当前选择已保留，可重试导出。</p>}
      {!loading && !loadError && <>
        {missing.length > 0 && <>
          <p role="alert">原稿中有 {missing.length} 章已不在当前目录，未自动替换。</p>
          <ul className="novel-export-missing" aria-label="缺失的原稿章节" tabIndex={0}>
            {missing.map(row => <li key={row.chapterId}>{row.volumeTitle || "未分卷"} / {row.chapterTitle}</li>)}
          </ul>
          <Checkbox checked={confirmedMissing} disabled={busy} onChange={setConfirmedMissing}
            label="已确认缺失章节，仅导出本次勾选的章节" />
        </>}
        {!selectedOnly && chapters.length > 0 && <label className="novel-export-selection-search">
          <span className="novel-meta">搜索卷名或章节名</span>
          <input type="search" className="ws-input" value={search} disabled={busy}
            onChange={event => { setSearch(event.target.value); setPage(0); }}
            onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />
        </label>}
        <div className="novel-text-export-tools">
          {!selectedOnly && <button type="button" className="novel-btn-ghost" disabled={busy || !matchingChapters.length}
            onClick={() => setSelected(old => new Set([...old, ...matchingChapters.map(row => row.id)]))}>
            {query ? "选择匹配章节" : "选择全部章节"}
          </button>}
          <button type="button" className="novel-btn-ghost" disabled={busy || !chosen.length}
            onClick={() => setSelected(new Set())}>清空选择</button>
          <button type="button" className="novel-btn-ghost" disabled={busy} aria-pressed={selectedOnly}
            onClick={() => { setSelectedOnly(value => !value); setPage(0); }}>{selectedOnly ? "返回章节目录" : "查看待交付清单"}</button>
          <strong role="status">已选 {chosen.length} 章{emptyCount ? `，含 ${emptyCount} 个空章` : ""}</strong>
        </div>
        {!chapters.length && <p>还没有章节，请先到正文写作创建章节。</p>}
        {!selectedOnly && query && matchingChapters.length === 0 && <p role="status">
          没有匹配的卷或章节。
        </p>}
        {selectionTooLarge && <p role="alert">所选章节清单超过单批上限，请减少选择或分批导出。整本交付可使用全书导出。</p>}
        {selectedOnly && <h4>待交付清单（按卷章目录顺序）</h4>}
        {selectedOnly && !chosen.length && <p>尚未选择章节，请返回章节目录勾选。</p>}
        <div className="novel-export-selection-chapters">
          {groups.map(group => {
            const rows = visible.filter(row => row.volumeId === group.id);
            return rows.length ? <fieldset key={group.id ?? "unassigned"} disabled={busy}>
              <legend>{group.title}</legend>
              {rows.map(chapter => <div key={chapter.id} data-export-chapter-id={chapter.id}>
                <Checkbox checked={selected.has(chapter.id)} onChange={checked => toggle(chapter.id, checked)}
                  label={<><span>{chapter.title}</span><span className="novel-meta"> · {chapter.wordCount ? `${chapter.wordCount} 字` : "空章（0 字）"}</span></>} />
              </div>)}
            </fieldset> : null;
          })}
        </div>
        {displayed.length > PAGE_SIZE && <div className="novel-text-export-tools">
          <span>当前显示 {currentPage * PAGE_SIZE + 1}–{Math.min((currentPage + 1) * PAGE_SIZE, displayed.length)} / {selectedOnly ? "已选" : query ? "匹配" : "全书"} {displayed.length} 章</span>
          <button type="button" className="novel-btn-ghost" disabled={busy || !currentPage} onClick={() => setPage(currentPage - 1)}>上一页章节</button>
          <button type="button" className="novel-btn-ghost" disabled={busy || (currentPage + 1) * PAGE_SIZE >= displayed.length}
            onClick={() => setPage(currentPage + 1)}>下一页章节</button>
        </div>}
        <p className="novel-meta">确认后将生成这 {chosen.length} 章的独立交付稿，并显示实际章节清单和逐章版本。清单中的稿内序号只表示本次交付顺序，原章名保持不变。</p>
      </>}
    </form>
  </Dialog>;
}
