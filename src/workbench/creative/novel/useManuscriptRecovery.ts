import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { novelChapterGet, type NovelChapter } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { clearManuscriptRecovery, clearSavedManuscriptRecovery, getManuscriptRecovery,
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
  canApply?: () => boolean;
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
  const listGeneration = useRef(0);
  const listReading = useRef(false);
  const listMutation = useRef(0);
  const busyRef = useRef(false);
  const queues = useRef(new Map<string, ManuscriptRecoveryQueue>());
  const adopted = useRef(new Map<string, ManuscriptRecoveryRecord>());
  const clearing = useRef(new Set<string>());
  const selection = useRef<{ key: string; start: number; end: number; scrollTop: number } | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [items, setItems] = useState<ManuscriptRecoveryMeta[]>([]);
  const [listStatus, setListStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [listError, setListError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ManuscriptRecoveryPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkpointError, setCheckpointError] = useState<string | null>(null);
  const [checkpointPending, setCheckpointPending] = useState(false);
  const [retainedNotice, setRetainedNotice] = useState<{ id: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const current = (projectId: string, chapterId: string) => mounted.current &&
    latest.current.ready && latest.current.projectId === projectId && latest.current.chapterId === chapterId &&
    latest.current.project.current === projectId && latest.current.selected.current === chapterId;

  function queueFor(projectId: string, chapterId: string) {
    const key = keyOf(projectId, chapterId);
    let queue = queues.current.get(key);
    if (!queue) {
      queue = new ManuscriptRecoveryQueue(projectId, chapterId, status => {
        if (!current(projectId, chapterId) || queues.current.get(key) !== queue) return;
        setCheckpointPending(status.pending);
        setCheckpointError(status.error ? `恢复副本未确认写入：${errorMessage(status.error)}` : null);
        if (status.retained) {
          const retained = status.retained;
          listMutation.current++;
          if (retained.item) setItems(previous => [...previous.filter(item => item.id !== retained.id), retained.item!]);
          setRetainedNotice({ id: retained.id, message: retained.item
            ? "正文已保存；另一版本的恢复副本仍保留，可重新核对。"
            : "正文已保存；旧恢复副本清理结果待核对，未再次删除。" });
        }
      });
      queues.current.set(key, queue);
    }
    return queue;
  }

  async function refresh() {
    const { projectId, chapterId } = latest.current;
    if (!chapterId || !current(projectId, chapterId) || busyRef.current || listReading.current) return;
    const token = ++listGeneration.current;
    const expectedMutation = listMutation.current;
    const live = () => current(projectId, chapterId) && token === listGeneration.current;
    listReading.current = true;
    setListStatus("loading"); setError(null);
    // 列表重新读取后，旧序号的候选必须重新预览；不关闭独立的正文冲突审阅。
    setPreview(previous => previous?.record ? null : previous);
    try {
      const queue = queueFor(projectId, chapterId);
      const result = await queue.read();
      if (!live()) return;
      if (listMutation.current !== expectedMutation) throw new Error("读取期间恢复副本状态已变化，请重新读取。");
      const ids = new Set<string>();
      for (const item of result.items) {
        if (item.projectId !== projectId || item.chapterId !== chapterId || !item.id || ids.has(item.id) ||
            !Number.isSafeInteger(item.sequence) || item.sequence < 1 || !item.baseSha256 || !item.contentSha256) {
          throw new Error("返回的恢复稿列表身份不一致，请重新读取。");
        }
        ids.add(item.id);
      }
      setItems(result.items.filter(item => item.id !== queue.id));
      setRetainedNotice(previous => previous && !ids.has(previous.id) ? null : previous);
      setListError(null); setListStatus("ready");
    } catch (e) {
      if (live()) {
        setListError(`恢复副本读取失败：${errorMessage(e)}`);
        setListStatus("error");
      }
    } finally {
      if (live()) listReading.current = false;
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false; generation.current++; listGeneration.current++; listReading.current = false;
      queues.current.forEach(queue => queue.detach()); queues.current.clear();
    };
  }, []);

  useEffect(() => {
    generation.current++; listGeneration.current++;
    busyRef.current = false; listReading.current = false;
    setOwner(scope.ready && scope.chapterId ? keyOf(scope.projectId, scope.chapterId) : null);
    setBusy(false); setItems([]); setListStatus("idle"); setListError(null);
    setPreview(null); setError(null); setCheckpointError(null); setCheckpointPending(false); setRetainedNotice(null);
    if (scope.ready) void refresh();
    const key = scope.chapterId ? keyOf(scope.projectId, scope.chapterId) : null;
    const queue = key ? queues.current.get(key) : null;
    return () => {
      generation.current++; listGeneration.current++; listReading.current = false;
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
    if (record.content !== content) {
      adopted.current.delete(key);
      if (current(projectId, chapterId)) {
        listMutation.current++;
        setRetainedNotice({ id: record.id, message: "正文已保存；原恢复副本与本次正文不同，仍保留待核对。" });
      }
      return;
    }
    clearing.current.add(key);
    // record 是已经核对的实际恢复内容；相同字符串的服务端 SHA 即本次成功保存内容的预期 SHA。
    void clearSavedManuscriptRecovery({ projectId, chapterId, id: record.id, editorId: queues.current.get(key)?.id,
      expectedSequence: record.sequence, expectedFormalSha256: record.contentSha256,
      expectedRecoverySha256: record.contentSha256 }).then(() => {
      if (adopted.current.get(key) === record) adopted.current.delete(key);
      if (current(projectId, chapterId)) {
        listMutation.current++;
        setItems(previous => previous.filter(item => item.id !== record.id || item.sequence !== record.sequence));
        setRetainedNotice(previous => previous?.id === record.id ? null : previous);
      }
    }).catch(() => {
      if (adopted.current.get(key) === record) adopted.current.delete(key);
      if (current(projectId, chapterId)) {
        listMutation.current++;
        setRetainedNotice({ id: record.id, message: "正文已保存；原恢复副本未确认可清理，仍待核对。" });
      }
    }).finally(() => clearing.current.delete(key));
  }

  async function review(item?: ManuscriptRecoveryMeta) {
    const s = latest.current;
    if (busyRef.current || (item && (listReading.current || listStatus !== "ready")) ||
        !s.chapterId || !current(s.projectId, s.chapterId)) return;
    if (item && (item.projectId !== s.projectId || item.chapterId !== s.chapterId)) {
      setError("所选恢复稿不属于当前章节，请重新读取恢复稿列表。"); return;
    }
    const projectId = s.projectId; const chapterId = s.chapterId;
    const editorContent = s.draft.current;
    const position = s.editor.current;
    const token = ++generation.current;
    busyRef.current = true; setBusy(true); setError(null); setPreview(null);
    try {
      const [record, result] = await Promise.all([
        item ? getManuscriptRecovery({ projectId, chapterId, id: item.id, expectedSequence: item.sequence }) : Promise.resolve(null),
        novelChapterGet(chapterId, projectId),
      ]);
      if (!current(projectId, chapterId) || token !== generation.current) return;
      const fresh = result.chapter;
      if (fresh.projectId !== projectId || fresh.id !== chapterId || !fresh.contentSha256 ||
        (item && (!record || record.projectId !== projectId || record.chapterId !== chapterId || record.id !== item.id ||
          record.sequence !== item.sequence || record.contentSha256 !== item.contentSha256 || record.baseSha256 !== item.baseSha256))) {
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
      !current(p.current.projectId, p.current.id) || (s.canApply && !s.canApply())) return false;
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
    if (!p || busyRef.current || latest.current.archived || p.record?.ownerActive ||
      (p.record && (listReading.current || listStatus !== "ready")) ||
      (latest.current.canApply && !latest.current.canApply())) return false;
    // 列表与预览之后，草稿可能又被另一活跃编辑器接续；接管前再次核对同一版本。
    if (!p.record && p.content !== p.current.content) return commitPreview(p);
    const token = ++generation.current;
    busyRef.current = true; setBusy(true);
    try {
      // 冲突审阅时两稿相同会走无写入分支，并没有保存事务的 CAS。
      // 点击确认时重新核对，不能把预览之后已变化的正式稿当作已同步。
      if (!p.record) {
        const { chapter: fresh } = await novelChapterGet(p.current.id, p.current.projectId);
        if (!current(p.current.projectId, p.current.id) || token !== generation.current) return false;
        if (fresh.id !== p.current.id || fresh.projectId !== p.current.projectId ||
            fresh.contentSha256 !== p.current.contentSha256 || fresh.content !== p.content) {
          setError("正式稿在审阅后已变化。请重新审阅，本地草稿仍保留。");
          return false;
        }
        busyRef.current = false;
        return commitPreview({ ...p, current: fresh });
      }
      const record = await getManuscriptRecovery({ projectId: p.current.projectId, chapterId: p.current.id,
        id: p.record.id, expectedSequence: p.record.sequence });
      if (!current(p.current.projectId, p.current.id) || token !== generation.current) return false;
      if (record.ownerActive || record.projectId !== p.current.projectId || record.chapterId !== p.current.id ||
        record.id !== p.record.id || record.sequence !== p.record.sequence ||
        record.contentSha256 !== p.record.contentSha256) throw new Error("这份恢复稿正在被使用或版本已变化，请重新预览。");
      // “两稿相同”只代表预览时的事实。清理前必须再核对当前正式稿，
      // 否则另一窗口的新保存会使无正文 CAS 的清理删掉旧恢复副本。
      if (p.content === p.current.content) {
        const { chapter: fresh } = await novelChapterGet(p.current.id, p.current.projectId);
        if (!current(p.current.projectId, p.current.id) || token !== generation.current) return false;
        if (fresh.projectId !== p.current.projectId || fresh.id !== p.current.id ||
            !fresh.contentSha256 || fresh.contentSha256 !== p.current.contentSha256 ||
            fresh.content !== p.content) {
          setError("正式稿已变化，请重新审阅后再确认；恢复副本仍保留。");
          return false;
        }
        const s = latest.current;
        if (s.archived || (s.canApply && !s.canApply()) || s.saving.current || s.draft.current !== p.editorContent || s.draft.current !== s.saved.current) {
          setError("编辑器还有未保存修改或内容已变化，请先保留当前稿，再重新审阅。");
          return false;
        }
        // 清理单个相同候选不是一次正文保存。消费 backend 同事务 SHA + recovery sequence 守卫，
        // 不能通过 onApply/saved 重置当前编辑器，也不能只依赖上面的读取（它与删除之间仍有竞态）。
        await clearSavedManuscriptRecovery({ projectId: p.current.projectId, chapterId: p.current.id,
          id: record.id, editorId: queueFor(p.current.projectId, p.current.id).id,
          expectedSequence: record.sequence, expectedFormalSha256: fresh.contentSha256,
          expectedRecoverySha256: record.contentSha256 });
        if (!current(p.current.projectId, p.current.id) || token !== generation.current) return false;
        const key = keyOf(p.current.projectId, p.current.id);
        const previousAdoption = adopted.current.get(key);
        if (previousAdoption?.id === record.id && previousAdoption.sequence === record.sequence) adopted.current.delete(key);
        setItems(previous => previous.filter(item => item.id !== record.id || item.sequence !== record.sequence));
        setRetainedNotice(previous => previous?.id === record.id ? null : previous);
        setPreview(null); setError(null);
        return true;
      }
      busyRef.current = false;
      return commitPreview(p);
    } catch (e) {
      if (current(p.current.projectId, p.current.id) && token === generation.current) {
        if (!p.record) setError(`正式稿未确认，本地草稿仍保留：${errorMessage(e)}`);
        else if (p.content === p.current.content) setError(`恢复稿未确认清理，请重新审阅；恢复副本仍保留：${errorMessage(e)}`);
        else setError(`恢复稿未采用：${errorMessage(e)}`);
      }
      return false;
    } finally {
      if (current(p.current.projectId, p.current.id) && token === generation.current) { busyRef.current = false; setBusy(false); }
    }
  }

  async function discard(item: ManuscriptRecoveryMeta) {
    if (busyRef.current || listReading.current || listStatus !== "ready" ||
      latest.current.archived || item.ownerActive || !current(item.projectId, item.chapterId)) return;
    const token = ++generation.current;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      await clearManuscriptRecovery({ projectId: item.projectId, chapterId: item.chapterId, id: item.id,
        editorId: queueFor(item.projectId, item.chapterId).id, expectedSequence: item.sequence });
      if (current(item.projectId, item.chapterId) && token === generation.current) {
        setItems(previous => previous.filter(row => row.id !== item.id || row.sequence !== item.sequence));
        setRetainedNotice(previous => previous?.id === item.id ? null : previous); setPreview(null);
      }
    } catch (e) {
      if (current(item.projectId, item.chapterId) && token === generation.current) {
        setPreview(null);
        setError(`恢复稿丢弃结果未确认，请重新读取恢复稿列表：${errorMessage(e)}`);
      }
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

  const ownsScope = scope.ready && !!scope.chapterId && owner === keyOf(scope.projectId, scope.chapterId);
  return {
    items: ownsScope ? items : [],
    listStatus: ownsScope ? listStatus : "idle" as const,
    listError: ownsScope ? listError : null,
    preview: ownsScope ? preview : null,
    error: ownsScope ? error : null,
    checkpointError: ownsScope ? checkpointError : null,
    checkpointPending: ownsScope && checkpointPending,
    retainedNotice: ownsScope ? retainedNotice : null,
    busy: ownsScope && busy,
    capture, saved, refresh, review, apply, discard,
    discardOwn: () => {
      if (!scope.chapterId) return;
      const key = keyOf(scope.projectId, scope.chapterId);
      queues.current.get(key)?.discard(); adopted.current.delete(key);
    },
    close: () => { generation.current++; busyRef.current = false; setBusy(false); setPreview(null); },
    retryCheckpoint: () => { if (scope.chapterId && !scope.archived) queues.current.get(keyOf(scope.projectId, scope.chapterId))?.retry(); } };
}

export type ManuscriptRecoveryController = ReturnType<typeof useManuscriptRecovery>;
