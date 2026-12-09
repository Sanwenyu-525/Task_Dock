import { useEffect, useRef, useState } from "react";
import { errorText } from "./shared";
import { isTimelineVersionConflict } from "./timelinePreview";
export interface TimelineGuardState { dirty: boolean; pending: boolean; waiting?: boolean; discard: () => void }
export type TimelineGuardChange = (form: "links" | "relation" | "presentation", guard: TimelineGuardState | null) => void;
/** 四类时间线表单共享起始版本与异步生命周期；界面决定各自的草稿形状。 */
export function useTimelineDraft<T>({ scopeKey, initialDraft, revision, archived, onGuardChange, onError, refresh }: {
  scopeKey: string; initialDraft: T; revision: number | undefined; archived: boolean;
  onGuardChange?: (guard: TimelineGuardState | null) => void;
  onError?: (message: string) => void;
  refresh?: () => Promise<void>;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [baseline, setBaseline] = useState(() => JSON.stringify(initialDraft));
  const [baseRevision, setBaseRevision] = useState(revision);
  const [saving, setSaving] = useState(false);
  const [writeConfirmed, setWriteConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const written = useRef(0);
  const scopeRef = useRef({ key: scopeKey, active: true });
  if (scopeRef.current.key !== scopeKey) scopeRef.current = { key: scopeKey, active: true };
  const initial = useRef({ draft: initialDraft, revision }); initial.current = { draft: initialDraft, revision };
  const dirty = JSON.stringify(draft) !== baseline;
  const latest = useRef({ dirty, discard: () => {} });
  const initialKey = JSON.stringify(initialDraft);
  useEffect(() => {
    const scope = scopeRef.current; scope.active = true; pending.current = false; written.current = 0;
    setDraft(initial.current.draft); setBaseline(JSON.stringify(initial.current.draft)); setBaseRevision(initial.current.revision); setSaving(false); setWriteConfirmed(false); setError(null);
    return () => { scope.active = false; };
  }, [scopeKey]);
  useEffect(() => {
    if (pending.current || latest.current.dirty || written.current > (revision ?? 0)) return;
    setDraft(initial.current.draft); setBaseline(initialKey); setBaseRevision(revision);
  }, [revision, initialKey, saving]);
  const missingVersion = !Number.isSafeInteger(revision) || revision! < 0;
  const behind = written.current > (revision ?? 0);
  const conflict = behind || baseRevision !== revision;
  function discard() {
    if (pending.current || behind) return;
    setDraft(initial.current.draft); setBaseline(JSON.stringify(initial.current.draft)); setBaseRevision(initial.current.revision); setError(null);
  }
  function acceptDraft(value: T, acceptedRevision = written.current) {
    setDraft(value); setBaseline(JSON.stringify(value)); setBaseRevision(acceptedRevision);
    // 调用方已校验写入响应；后续刷新仍保持 busy，但不再把已落库的 clean 草稿当作未保存。
    setWriteConfirmed(true);
  }
  latest.current = { dirty, discard };
  useEffect(() => {
    onGuardChange?.({ dirty, pending: saving && !writeConfirmed, waiting: behind, discard: () => latest.current.discard() });
  }, [dirty, saving, writeConfirmed, behind, onGuardChange]);
  useEffect(() => () => onGuardChange?.(null), [onGuardChange]);
  async function run<R>(call: (expected: number) => Promise<R>, success: (value: R, acceptedRevision: number) => void | Promise<void>, committed = true) {
    const scope = scopeRef.current;
    if (archived || missingVersion || conflict || pending.current || !scope.active) return;
    const valid = () => scopeRef.current === scope && scope.active;
    pending.current = true; setSaving(true); setWriteConfirmed(false); setError(null);
    try {
      const value = await call(baseRevision!);
      if (!valid()) return;
      const accepted = committed ? baseRevision! + 1 : baseRevision!;
      if (committed) written.current = accepted;
      await success(value, accepted);
    } catch (reason) {
      if (valid()) {
        const message = errorText(reason);
        setError(message);
        onError?.(message);
        if (refresh && isTimelineVersionConflict(reason, message)) await refresh().catch((readError) => {
          if (valid()) setError(`${message}。读取失败：${errorText(readError)}`);
        });
      }
    }
    finally { if (valid()) { pending.current = false; setSaving(false); } }
  }
  return { draft, setDraft, dirty, saving, error, setError, baseRevision, missingVersion, conflict, behind, discard, acceptDraft, run };
}
