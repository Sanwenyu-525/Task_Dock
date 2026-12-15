import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { novelChapterGet, type NovelChapter } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { clearManuscriptRecovery, getManuscriptRecovery,
  type ManuscriptRecoveryMeta, type ManuscriptRecoveryRecord } from "./manuscriptRecoveryIpc";
import { ManuscriptRecoveryQueue } from "./manuscriptRecoveryQueue";

interface Scope {
  projectId: string;
  chapterId: string | null;
  ready: boolean;
  archived: boolean;
  project: RefObject<string>;
  selected: RefObject<string | null>;
  draft: RefObject<string>;
  saved: RefObject<string>;
  sha: RefObject<string | null>;
  saving: RefObject<Promise<boolean> | null>;
  flush: RefObject<() => Promise<boolean>>;
  editor: RefObject<HTMLTextAreaElement | null>;
  rememberPosition: (editor: HTMLTextAreaElement) => void;
  onApply: (content: string, current: NovelChapter) => void;
}

export interface ManuscriptRecoveryPreview {
  record: ManuscriptRecoveryRecord | null;
  content: string;
  baseSha256: string | null;
  selectionStart: number;
  selectionEnd: number;
  scrollTop: number;
  current: NovelChapter;
  editorContent: string;
}

const keyOf = (projectId: string, chapterId: string) => JSON.stringify([projectId, chapterId]);

/** 恢复副本与正式稿分离；这里只管理本地 checkpoint、候选审阅及显式接管。 */
export function useManuscriptRecovery(scope: Scope) {
  const latest = useRef(scope); latest.current = scope;
  const mounted = useRef(false);
  const generation = useRef(0);
  const busyRef = useRef(false);
  const queues = useRef(new Map<string, ManuscriptRecoveryQueue>());
  const adopted = useRef(new Map<string, ManuscriptRecoveryMeta>());
  const clearing = useRef(new Set<string>());
  const selection = useRef<{ key: string; start: number; end: number; scrollTop: number } | null>(null);
  const [items, setItems] = useState<ManuscriptRecoveryMeta[]>([]);
  const [preview, setPreview] = useState<ManuscriptRecoveryPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkpointError, setCheckpointError] = useState<string | null>(null);
  const [checkpointPending, setCheckpointPending] = useState(false);
  const [busy, setBusy] = useState(false);

  const current = (projectId: string, chapterId: string) => mounted.current &&
    latest.current.ready && latest.current.projectId === projectId && latest.current.chapterId === chapterId &&
    latest.current.project.current === projectId && latest.current.selected.current === chapterId;

  function queueFor(projectId: string, chapterId: string) {
    const key = keyOf(projectId, chapterId);
    let queue = queues.current.get(key);
    if (!queue) {
      queue = new ManuscriptRecoveryQueue(projectId, chapterId, status => {
        if (!current(projectId, chapterId)) return;
        setCheckpointPending(status.pending);
        setCheckpointError(status.error ? `恢复副本未确认写入：${errorMessage(status.error)}` : null);
      });
      queues.current.set(key, queue);
    }
    return queue;
  }

  async function refresh() {
    const { projectId, chapterId } = latest.current;
    if (!chapterId || !current(projectId, chapterId)) return;
    const token = ++generation.current;
    setError(null);
    try {
      const queue = queueFor(projectId, chapterId);
      const editorId = queue.id;
      const result = await queue.read();
      if (current(projectId, chapterId) && token === generation.current) {
        setItems(result.items.filter(item => item.projectId === projectId && item.chapterId === chapterId && item.id !== editorId));
      }
    } catch (e) {
      if (current(projectId, chapterId) && token === generation.current) setError(`恢复副本读取失败：${errorMessage(e)}`);
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false; generation.current++;
      queues.current.forEach(queue => queue.detach()); queues.current.clear();
    };
  }, []);

  useEffect(() => {
    generation.current++;
    busyRef.current = false;
    setBusy(false); setItems([]); setPreview(null); setError(null); setCheckpointError(null); setCheckpointPending(false);
    if (scope.ready) void refresh();
    const key = scope.chapterId ? keyOf(scope.projectId, scope.chapterId) : null;
    const queue = key ? queues.current.get(key) : null;
    return () => {
      generation.current++;
      if (key && queue) {
        if (queues.current.get(key) === queue) queues.current.delete(key);
        queue.detach(); adopted.current.delete(key);
      }
      if (selection.current?.key === key) selection.current = null;
    };
  }, [scope.projectId, scope.chapterId, scope.ready]);

  function capture(input: HTMLTextAreaElement) {
    const s = latest.current;
    if (!s.chapterId || s.archived || !current(s.projectId, s.chapterId)) return;
    if (!s.sha.current) { setCheckpointError("正文版本信息缺失，恢复副本尚未写入；请先完成正常保存。"); return; }
    queueFor(s.projectId, s.chapterId).capture({ content: input.value, baseSha256: s.sha.current,
      selectionStart: input.selectionStart, selectionEnd: input.selectionEnd, scrollTop: Math.max(0, input.scrollTop) });
  }

  function saved(projectId: string, chapterId: string, content: string) {
    const key = keyOf(projectId, chapterId);
    queues.current.get(key)?.saved(content);
    const record = adopted.current.get(key);
    if (!record || clearing.current.has(key)) return;
    clearing.current.add(key);
    void clearManuscriptRecovery({ projectId, chapterId, id: record.id, editorId: queues.current.get(key)?.id, expectedSequence: record.sequence }).then(() => {
      if (adopted.current.get(key) === record) adopted.current.delete(key);
      if (current(projectId, chapterId)) setItems(previous => previous.filter(item => item.id !== record.id || item.sequence !== record.sequence));
    }).catch(e => {
      if (current(projectId, chapterId)) setError(`正文已保存，原恢复副本仍保留：${errorMessage(e)}`);
    }).finally(() => clearing.current.delete(key));
  }

  async function review(item?: ManuscriptRecoveryMeta) {
    const s = latest.current;
    if (busyRef.current || !s.chapterId || !current(s.projectId, s.chapterId)) return;
    const projectId = s.projectId; const chapterId = s.chapterId;
    const editorContent = s.draft.current;
    const position = s.editor.current;
    const token = ++generation.current;
    busyRef.current = true; setBusy(true); setError(null); setPreview(null);
    try {
      const [record, result] = await Promise.all([
        item ? getManuscriptRecovery({ projectId, chapterId, id: item.id, expectedSequence: item.sequence }) : Promise.resolve(null),
        novelChapterGet(chapterId),
      ]);
      if (!current(projectId, chapterId) || token !== generation.current) return;
      const fresh = result.chapter;
      if (fresh.projectId !== projectId || fresh.id !== chapterId || !fresh.contentSha256 ||
        (record && (!item || record.projectId !== projectId || record.chapterId !== chapterId || record.id !== item.id || record.sequence !== item.sequence))) {
        throw new Error("返回的正文或恢复版本不匹配，请重新读取。");
      }
      setPreview({ record, content: record?.content ?? editorContent,
        baseSha256: record?.baseSha256 ?? s.sha.current, current: fresh, editorContent,
        selectionStart: record?.selectionStart ?? position?.selectionStart ?? 0,
        selectionEnd: record?.selectionEnd ?? position?.selectionEnd ?? 0,
        scrollTop: record?.scrollTop ?? position?.scrollTop ?? 0 });
    } catch (e) {
      if (current(projectId, chapterId) && token === generation.current) setError(`恢复稿预览失败：${errorMessage(e)}`);
    } finally {
      if (current(projectId, chapterId) && token === generation.current) { busyRef.current = false; setBusy(false); }
    }
  }

  function commitPreview(p: ManuscriptRecoveryPreview) {
    const s = latest.current;
    if (!p || busyRef.current || s.archived || p.record?.ownerActive || !s.chapterId ||
      !current(p.current.projectId, p.current.id)) return false;
    if (s.saving.current || s.draft.current !== p.editorContent || (p.record && s.draft.current !== s.saved.current)) {
      setError("编辑器还有未保存修改或内容已变化，请先保留当前稿，再重新审阅。"); return false;
    }
    const key = keyOf(s.projectId, s.chapterId);
    if (p.record) adopted.current.set(key, p.record);
    const start = Math.min(p.selectionStart, p.content.length); const end = Math.min(p.selectionEnd, p.content.length);
    selection.current = { key, start, end, scrollTop: p.scrollTop };
    s.onApply(p.content, p.current);
    if (p.content === p.current.content) saved(s.projectId, s.chapterId, p.content);
    else queueFor(s.projectId, s.chapterId).capture({ content: p.content, baseSha256: p.current.contentSha256!,
      selectionStart: start, selectionEnd: end, scrollTop: p.scrollTop });
    setPreview(null); setError(null);
    void s.flush.current();
    return true;
  }

  async function apply() {
    const p = preview;
    if (!p || busyRef.current || latest.current.archived || p.record?.ownerActive) return false;
    // 列表与预览之后，草稿可能又被另一活跃编辑器接续；接管前再次核对同一版本。
    if (!p.record) return commitPreview(p);
    const token = ++generation.current;
    busyRef.current = true; setBusy(true);
    try {
      const record = await getManuscriptRecovery({ projectId: p.current.projectId, chapterId: p.current.id,
        id: p.record.id, expectedSequence: p.record.sequence });
      if (!current(p.current.projectId, p.current.id) || token !== generation.current) return false;
      if (record.ownerActive || record.id !== p.record.id || record.sequence !== p.record.sequence ||
        record.contentSha256 !== p.record.contentSha256) throw new Error("这份恢复稿正在被使用或版本已变化，请重新预览。");
      busyRef.current = false;
      return commitPreview(p);
    } catch (e) {
      if (current(p.current.projectId, p.current.id) && token === generation.current) setError(`恢复稿未采用：${errorMessage(e)}`);
      return false;
    } finally {
      if (current(p.current.projectId, p.current.id) && token === generation.current) { busyRef.current = false; setBusy(false); }
    }
  }

  async function discard(item: ManuscriptRecoveryMeta) {
    if (busyRef.current || latest.current.archived || item.ownerActive || !current(item.projectId, item.chapterId)) return;
    const token = ++generation.current;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      await clearManuscriptRecovery({ projectId: item.projectId, chapterId: item.chapterId, id: item.id,
        editorId: queueFor(item.projectId, item.chapterId).id, expectedSequence: item.sequence });
      if (current(item.projectId, item.chapterId) && token === generation.current) {
        setItems(previous => previous.filter(row => row.id !== item.id || row.sequence !== item.sequence)); setPreview(null);
      }
    } catch (e) {
      if (current(item.projectId, item.chapterId) && token === generation.current) setError(`恢复稿未丢弃：${errorMessage(e)}`);
    } finally {
      if (current(item.projectId, item.chapterId) && token === generation.current) { busyRef.current = false; setBusy(false); }
    }
  }

  useLayoutEffect(() => {
    if (!selection.current) return;
    const frame = requestAnimationFrame(() => {
      const target = selection.current; const s = latest.current; const editor = s.editor.current;
      if (!target || !s.chapterId || !s.ready || !editor || target.key !== keyOf(s.projectId, s.chapterId)) return;
      selection.current = null;
      editor.focus({ preventScroll: true }); editor.setSelectionRange(target.start, target.end); editor.scrollTop = target.scrollTop;
      s.rememberPosition(editor);
    });
    return () => cancelAnimationFrame(frame);
  });

  return { items, preview, error, checkpointError, checkpointPending, busy, capture, saved, refresh, review, apply, discard,
    discardOwn: () => {
      if (!scope.chapterId) return;
      const key = keyOf(scope.projectId, scope.chapterId);
      queues.current.get(key)?.discard(); adopted.current.delete(key);
    },
    close: () => { generation.current++; busyRef.current = false; setBusy(false); setPreview(null); },
    retryCheckpoint: () => { if (scope.chapterId && !scope.archived) queues.current.get(keyOf(scope.projectId, scope.chapterId))?.retry(); } };
}

export type ManuscriptRecoveryController = ReturnType<typeof useManuscriptRecovery>;
