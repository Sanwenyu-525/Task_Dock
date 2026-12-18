//! 组件库消费全局搜索的 components 定位意图：切回完整资产页签并选中目标来源，
//! 输出给目录工作台用于定位资产（内置取 asset key，外部按来源前缀拼目录 key）。

import { useCallback, useEffect, useRef, useState } from "react";

import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";

export interface ComponentLibraryLocateActions {
  showComponentsTab: () => void;
  selectSource: (sourceId: string) => void;
}

function locateKeyFor(id: string, kind: string, parentId: string | null): string {
  if (!parentId) return id;
  return kind === "token" ? `token:${parentId}:${id}` : `scan:${parentId}:${id}`;
}

export function useComponentLibraryLocate(actions: ComponentLibraryLocateActions) {
  const pendingLocate = useGlobalSearchStore((s) => s.pendingLocate);
  const consumeLocate = useGlobalSearchStore((s) => s.consumeLocate);
  const [target, setTarget] = useState<{ key: string; nonce: number } | null>(null);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    if (!pendingLocate || pendingLocate.category !== "components") return;
    const intent = pendingLocate;
    consumeLocate();
    actionsRef.current.showComponentsTab();
    actionsRef.current.selectSource(intent.parentId ?? "builtin");
    setTarget({
      key: locateKeyFor(intent.id, intent.kind, intent.parentId),
      nonce: intent.token,
    });
  }, [pendingLocate, consumeLocate]);

  const clear = useCallback(() => setTarget(null), []);
  return { locateKey: target?.key ?? null, locateNonce: target?.nonce ?? 0, clear };
}