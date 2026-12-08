import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Combobox, Dialog, Select } from "../../../components/ui";
import type { NovelChapterSummary, NovelVolume } from "../../../lib/bridge";
import { matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";
import {
  novelChapterMergeApply, novelChapterMergePreview,
  type ManuscriptChapterMergeChapter, type ManuscriptChapterMergeInput,
  type ManuscriptChapterMergePreview, type ManuscriptChapterMergeResult,
} from "./manuscriptChapterMergeIpc";
import { errorText, Field } from "./shared";
import "./novel.css";

export type ManuscriptChapterMergeDialogProps = {
  projectId: string;
  chapter: NovelChapterSummary;
  chapters: readonly NovelChapterSummary[];
  volumes: readonly NovelVolume[];
  archived?: boolean;
  onClose: () => void;
  onMerged: (result: ManuscriptChapterMergeResult) => void;
};

/** 对象或只读状态变化时重建会话，旧预览和提交回调不能落到新对象。 */
export function ManuscriptChapterMergeDialog(props: ManuscriptChapterMergeDialogProps) {
  return <ChapterMergeForm key={JSON.stringify([props.projectId, props.chapter.id, props.archived])} {...props} />;
}

function ChapterMergeForm({ projectId, chapter, chapters, volumes, archived = false, onClose, onMerged }: ManuscriptChapterMergeDialogProps) {
  const formId = useId();
  const [volumeFilter, setVolumeFilter] = useState("");
  const [sourceChapterId, setSourceChapterId] = useState("");
  const [preview, setPreview] = useState<{ key: string; value: ManuscriptChapterMergePreview } | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const lock = useRef(false);
  const mounted = useRef(true);
  const candidates = chapters.filter(item => item.projectId === projectId && item.id !== chapter.id);
  const source = candidates.find(item => item.id === sourceChapterId);
  const projectVolumes = volumes.filter(item => item.projectId === projectId);
  const volumeName = (volumeId: string | null) => volumeId === null ? "未分卷"
    : projectVolumes.find(item => item.id === volumeId)?.title ?? "所属卷暂不可用";
  const input = useMemo<ManuscriptChapterMergeInput>(() => ({ targetChapterId: chapter.id, sourceChapterId }), [chapter.id, sourceChapterId]);
  const previewKey = JSON.stringify([input, chapter.updatedAt, chapter.contentSha256, source?.updatedAt, source?.contentSha256]);
  const canPreview = !archived && chapter.projectId === projectId && !!source;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const current = ++generation.current;
    setError(""); setPreview(null); setChecking(canPreview);
    if (canPreview) void novelChapterMergePreview(projectId, input).then(result => {
      if (current !== generation.current) return;
      if (!result.previewHash || result.target.id !== input.targetChapterId || result.source.id !== input.sourceChapterId) {
        throw new Error("合章预览与所选章节不一致，请重新预览。");
      }
      setPreview({ key: previewKey, value: result });
    }).catch(cause => {
      if (current === generation.current) setError(`无法读取合章预览：${errorText(cause)}`);
    }).finally(() => {
      if (current === generation.current) setChecking(false);
    });
    return () => { ++generation.current; };
  }, [projectId, input, previewKey, canPreview, refresh]);

  const currentPreview = preview?.key === previewKey && canPreview ? preview.value : null;
  const canApply = !busy && !checking && !!currentPreview;
  const close = () => { if (!lock.current) onClose(); };
  async function apply() {
    if (lock.current || !canApply || !currentPreview) return;
    lock.current = true; setBusy(true); setError("");
    const current = ++generation.current;
    let result: ManuscriptChapterMergeResult | undefined;
    try {
      result = await novelChapterMergeApply(projectId, input, currentPreview.previewHash);
    } catch (cause) {
      if (current === generation.current) {
        setPreview(null);
        setError(`合章失败：${errorText(cause)}。来源选择已保留，请重新预览后再确认。`);
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
    if (current === generation.current && result) onMerged(result);
  }

  const filtered = candidates.filter(item => !volumeFilter || (item.volumeId ?? "__unassigned__") === volumeFilter);
  const options = filtered.map(item => ({ value: item.id, label: item.title, hint: `${volumeName(item.volumeId)} · ${item.wordCount} 字` }));
  const impact = currentPreview?.impact;
  return <Dialog open title="合并章节" size="md" dismissOnScrim={false} onClose={close} footer={<>
    <button type="submit" form={formId} className="novel-btn" disabled={!canApply}>{busy ? "正在合章…" : "确认合章"}</button>
    <button type="button" className="novel-btn-ghost" disabled={busy} onClick={close}>取消</button>
  </>}>
    <form id={formId} className="novel-form" style={{ overflowWrap: "anywhere" }} aria-label="章节合并确认"
      aria-busy={checking || busy} onSubmit={event => { event.preventDefault(); void apply(); }}>
      <p>将来源章的原文追加到「{currentPreview?.target.title ?? chapter.title}」末尾，保留目标章。</p>
      {archived && <p role="status">项目已归档，不能合章。恢复为进行中后再操作。</p>}
      <Field label="来源卷" htmlFor={`${formId}-volume`}>
        <Select id={`${formId}-volume`} ariaLabel="来源卷" block value={volumeFilter} disabled={busy || archived}
          options={[{ value: "", label: "全部卷" }, ...projectVolumes.map(item => ({ value: item.id, label: item.title })), { value: "__unassigned__", label: "未分卷" }]}
          onChange={value => { setVolumeFilter(value); setSourceChapterId(""); }} />
      </Field>
      <Field label="来源章" htmlFor={`${formId}-source`}>
        <Combobox id={`${formId}-source`} ariaLabel="来源章" value={sourceChapterId} options={options}
          disabled={busy || archived} onChange={setSourceChapterId} placeholder="选择要追加的章节"
          searchPlaceholder="输入章号或名称" emptyText="没有匹配的来源章"
          filter={(option, query) => matchesChapterSearch(option.label, normalizeChapterSearch(query))} />
      </Field>
      {!candidates.length && <p role="status">本书没有其他现行章可供合并。</p>}
      {!sourceChapterId && candidates.length > 0 && <p className="novel-meta">先按卷筛选，或输入章号、名称查找来源；方向键选择，Enter 确认。</p>}
      {sourceChapterId && !source && <p role="status">所选来源章已不在当前目录，请重新选择。</p>}
      {checking && <p role="status">正在核对两章原文、位置与关联影响…</p>}
      {error && <>
        <p role="alert" className="novel-field-error">{error}</p>
        <button type="button" className="novel-btn-ghost" disabled={busy || checking || !canPreview}
          onClick={() => setRefresh(value => value + 1)}>重新预览</button>
      </>}
      {currentPreview && <>
        <MergeChapter label="目标章（保留）" chapter={currentPreview.target} />
        <MergeChapter label="来源章（合后只读保留）" chapter={currentPreview.source} />
        <p><strong>合章后 {currentPreview.resultWordCount} 字</strong> · 段间分隔：{currentPreview.separator === "\n\n" ? "空一行"
          : currentPreview.separator === "\n" ? "换行" : currentPreview.separator ? `「${currentPreview.separator}」` : "无（直接衔接）"}</p>
        {impact && <section className="novel-form-section" aria-label="合章影响">
          <header className="novel-form-section-head"><h3>关联与历史保全</h3></header>
          <p>{impact.scenes} 个场景、{impact.outlineNodes} 个大纲节点将转到目标章。</p>
          <p>{impact.entityRefs} 条人物或设定引用、{impact.threadLinks} 条章节伏笔关联将转到目标章。</p>
          <p>{impact.reviewIssues} 条审校问题保留原记录与证据，不自动改为已解决。</p>
          <p>{impact.sourceFiles} 个来源文件将停止同步，避免旧分节覆盖合章稿。</p>
          <p>{impact.historicalExports} 份历史交付保留当时的目录、章节与版本。</p>
        </section>}
        <p className="novel-meta">来源章将退出当前目录，原文与版本只读保留。目标章 ID 不变；合章后可在目标章的「合章记录」查看来源原文、目标合章前与合章后版本。</p>
      </>}
    </form>
  </Dialog>;
}

function MergeChapter({ label, chapter }: { label: string; chapter: ManuscriptChapterMergeChapter }) {
  return <section className="novel-form-section" aria-label={label}>
    <header className="novel-form-section-head"><h3>{label}</h3></header>
    <p>{chapter.volumeTitle || "未分卷"} / {chapter.title}</p>
    <p className="novel-meta">{chapter.wordCount} 字</p>
  </section>;
}
