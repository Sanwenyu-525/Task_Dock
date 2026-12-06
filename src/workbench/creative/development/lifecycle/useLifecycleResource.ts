import { useEffect, useRef, useState } from "react";
import { createRequestId, emptyRequestIdState, resolveRequestId } from "../../../../lib/projectHub/requestId";
import { normalizeError, type AppError } from "../../../../lib/errors";

/** 按作用域失效，刷新失败保留同作用域快照；隐藏和切换后不接收迟到结果。 */
export function useLifecycleResource<T>(key: string, load: () => Promise<T>, active = true, revision = 0) {
  const read = useRef(load);
  read.current = load;
  const [state, setState] = useState<{ key: string; data: T | null; busy: boolean; error: AppError | null }>(
    { key, data: null, busy: true, error: null });
  useEffect(() => {
    if (!active) return;
    let current = true;
    setState((previous) => ({ key, data: previous.key === key ? previous.data : null, busy: true, error: null }));
    void read.current().then((data) => {
      if (current) setState({ key, data, busy: false, error: null });
    }).catch((error: unknown) => {
      if (current) setState((previous) => ({ ...previous, busy: false, error: normalizeError(error) }));
    });
    return () => { current = false; };
  }, [key, active, revision]);
  return state.key === key ? state : { key, data: null, busy: true, error: null };
}

/** 同一内容重试保留幂等键；内容改变使用新键，卸载后不投送旧操作结果。 */
export function useLifecycleMutation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const working = useRef(false);
  const alive = useRef(false);
  const identity = useRef(emptyRequestIdState());
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function run<T>(payload: unknown, write: (operationId: string) => Promise<T>, onDone: (value: T) => void) {
    if (working.current) return;
    const next = resolveRequestId(identity.current, JSON.stringify(payload), createRequestId);
    identity.current = next.state;
    working.current = true; setBusy(true); setError(null);
    try { const value = await write(next.id); if (alive.current) onDone(value); }
    catch (cause) { if (alive.current) setError(normalizeError(cause)); }
    finally { working.current = false; if (alive.current) setBusy(false); }
  }
  return { busy, error, run };
}
