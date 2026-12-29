import { useLayoutEffect, useRef, useState } from "react";
import type { EntityRef } from "../../../../lib/developmentLifecycle";

const prefix = "development.issue.draft.v1.";
export const changedElsewhere = "另一窗口已更新此草稿。请复制当前输入，重新打开后核对。";
export const storageError = "无法更新本机草稿，请检查存储权限或剩余空间。当前输入仍在表单中。";
const invalidDraft = "本机草稿格式异常，未加载或覆盖。可移除异常副本后继续。";

export function issueDraftKey(ref: EntityRef, action: string) {
  if (ref.kind !== "issue" || !ref.workspaceProjectId || !ref.planningProjectId || !ref.id) return null;
  return prefix + JSON.stringify([ref.workspaceProjectId, ref.planningProjectId, ref.id, action]);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Compare the exact previously observed bytes on every write, including a late receipt's cleanup.
export function replaceDraft(key: string, expected: string | null, next: string | null) {
  if (localStorage.getItem(key) !== expected) return false;
  if (next === null) localStorage.removeItem(key);
  else localStorage.setItem(key, next);
  return localStorage.getItem(key) === next;
}

type Guard<T> = (data: unknown) => data is T;
function read<T>(key: string | null, valid: Guard<T>) {
  let raw: string | null = null;
  try {
    raw = key ? localStorage.getItem(key) : null;
    if (raw !== null) {
      const record: unknown = JSON.parse(raw);
      if (isRecord(record) && record.scope === key && valid(record.value)) {
        return { raw, value: record.value, error: "" };
      }
      return { raw, value: null, error: invalidDraft };
    }
    return { raw, value: null, error: "" };
  } catch {
    return { raw, value: null, error: raw === null ? storageError : invalidDraft };
  }
}

/** The form is keyed by project / plan / issue / action. Never write from an unmount cleanup. */
export function useDraftSlot<T>(key: string | null, valid: Guard<T>) {
  const [initial] = useState(() => read(key, valid));
  const originalKey = useRef(key);
  const observed = useRef(initial.raw);
  const [error, setError] = useState(initial.error);
  const [saved, setSaved] = useState(initial.value);
  const [restored, setRestored] = useState(!!initial.value);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function write(value: T | null) {
    if (!key) return true;
    if (key !== originalKey.current || (value !== null && error === invalidDraft)) return false;
    try {
      const next = value === null ? null : JSON.stringify({ scope: key, value });
      if (!replaceDraft(key, observed.current, next)) {
        if (mounted.current) setError(changedElsewhere);
        return false;
      }
      observed.current = next;
      if (mounted.current) {
        setSaved(value);
        setError("");
        if (!value) setRestored(false);
      }
      return true;
    } catch {
      if (mounted.current) setError(storageError);
      return false;
    }
  }

  // The callback captures the bytes that actually went with this particular submission.
  function receipt() {
    const expected = observed.current;
    return () => {
      if (key && expected !== null && observed.current === expected) write(null);
    };
  }

  return { initial: initial.value, saved, restored, error, write, receipt, active: () => mounted.current };
}

export type DraftSlot<T> = ReturnType<typeof useDraftSlot<T>>;

/** Save committed input immediately. A timer or an unload handler alone can lose the last edit. */
export function useAutosave<T>(slot: DraftSlot<T>, value: T | null) {
  const serialized = JSON.stringify(value);
  const previous = useRef(serialized);
  useLayoutEffect(() => {
    if (previous.current === serialized) return;
    previous.current = serialized;
    slot.write(value);
  }, [serialized, slot, value]);
}

export function DraftNotice<T>({ slot, busy, value }: { slot: DraftSlot<T>; busy: boolean; value: T | null }) {
  if (!slot.saved && !slot.error) return null;
  return <div className="lifecycle-actions lifecycle-meta">
    {slot.error ? <span role="alert">{slot.error}</span>
      : <span>{slot.restored ? "已恢复本机草稿，请核对后提交。" : "输入已暂存到本机。"}</span>}
    {slot.error === storageError && value && <button type="button" className="btn small" disabled={busy}
      onClick={() => slot.write(value)}>重试暂存</button>}
    {slot.error !== changedElsewhere && (slot.saved || slot.error === invalidDraft) &&
      <button type="button" className="btn small" disabled={busy} onClick={() => slot.write(null)}>
        {slot.error === invalidDraft ? "移除异常草稿" : "移除本机草稿并保留输入"}
      </button>}
  </div>;
}
