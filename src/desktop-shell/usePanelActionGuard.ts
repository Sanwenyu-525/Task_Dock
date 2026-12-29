import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { desktopShellCloseMenu, desktopShellLaunch } from "../lib/bridge";
import type { PanelSessionGuard } from "./panelSession";

/** 每个面板实例只有一笔同步占位的打开操作；旧结果还可记录合法历史，但不能写新UI。 */
export function usePanelActionGuard(session: PanelSessionGuard | undefined, setBusyId: (id: string | null) => void) {
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const alive = useRef(false);
  const operationRef = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; operationRef.current = null; };
  }, []);

  const isCurrent = useCallback(() => alive.current && (sessionRef.current?.isCurrent() ?? true), []);
  const canStart = useCallback(() => isCurrent() && operationRef.current === null, [isCurrent]);

  const begin = useCallback((id: string) => {
    if (!canStart()) return null;
    const origin = sessionRef.current;
    const operation = Symbol();
    operationRef.current = operation;
    setBusyId(id);
    const current = () => alive.current && operationRef.current === operation && (origin?.isCurrent() ?? true);
    const token = origin?.sessionId;
    return {
      isCurrent: current,
      launch(targetId: string) {
        return token ? desktopShellLaunch(targetId, token) : desktopShellLaunch(targetId);
      },
      async closeAfterSuccess() {
        // 没有原生身份时不猜测当前面板；即时手动 close 仍然可用。
        if (token && current()) await desktopShellCloseMenu(token).catch(() => {});
      },
      finish() {
        if (operationRef.current !== operation) return;
        const stillCurrent = current();
        operationRef.current = null;
        if (stillCurrent) setBusyId(null);
      },
    };
  }, [canStart, setBusyId]);

  const closeManual = useCallback(() => {
    if (!isCurrent()) return;
    const token = sessionRef.current?.sessionId;
    void (token ? desktopShellCloseMenu(token) : desktopShellCloseMenu()).catch(() => {});
  }, [isCurrent]);

  // 仅兼容单独挂载的旧视图开合事件；生产 Flyout 每个新会话重新挂载。
  const invalidate = useCallback(() => {
    operationRef.current = null;
    if (alive.current) setBusyId(null);
  }, [setBusyId]);

  return useMemo(() => ({ begin, canStart, closeManual, invalidate, isCurrent }), [begin, canStart, closeManual, invalidate, isCurrent]);
}
