import { useEffect, useRef, useState } from "react";
import {
  lifecycleRefKey, queryLifecycleItems, queryLifecycleObject,
  type EntityRef, type LifecycleDetail, type LifecyclePage, type LifecycleRequest,
} from "../../../../lib/developmentLifecycle";
import { errorMessage, normalizeError } from "../../../../lib/errors";

interface QueryState<T> {
  key: string;
  data: T | null;
  busy: boolean;
  error: string | null;
}

function pending<T>(key: string, data: T | null = null): QueryState<T> {
  return { key, data, busy: true, error: null };
}

export function useLifecycleItems(request: LifecycleRequest, active: boolean, revision: number) {
  const key = JSON.stringify(request);
  const [state, setState] = useState<QueryState<LifecyclePage> & { errorAction?: "load-more" | "reload-invalid-cursor" }>(
    () => pending<LifecyclePage>(key),
  );
  const sequence = useRef(0);
  const requesting = useRef(false);
  const loaded = useRef({ key: "", pages: 0 });

  async function fetchPage(scope: LifecycleRequest, cursor?: string) {
    const requestKey = JSON.stringify(scope);
    const id = ++sequence.current;
    requesting.current = true;
    setState((previous) => {
      if (previous.key !== requestKey) return pending<LifecyclePage>(requestKey);
      const next = pending(requestKey, previous.data);
      // Visible stale rows can retain a cursor already rejected by the backend.
      return previous.errorAction === "reload-invalid-cursor"
        ? { ...next, errorAction: previous.errorAction } : next;
    });
    try {
      // 从编辑器返回或主动刷新时，重新读取用户已经翻过的页，保留原列表的可滚动范围。
      const pagesToRead = !cursor && loaded.current.key === requestKey ? Math.max(1, loaded.current.pages) : 1;
      let next = cursor;
      const rows: LifecyclePage["items"] = [];
      let page: LifecyclePage;
      let pagesRead = 0;
      do {
        page = await queryLifecycleItems({ ...scope, cursor: next });
        if (id !== sequence.current) return;
        if (page.workspaceProjectId !== scope.workspaceProjectId
            || page.items.some((item) => item.ref.workspaceProjectId !== scope.workspaceProjectId
              || (!!scope.planningProjectId && item.ref.planningProjectId !== scope.planningProjectId))) {
          throw new Error("工作项返回了不一致的项目范围");
        }
        rows.push(...page.items);
        pagesRead += 1;
        next = page.nextCursor ?? undefined;
      } while (next && pagesRead < pagesToRead);
      loaded.current = { key: requestKey, pages: cursor ? loaded.current.pages + 1 : pagesRead };
      setState((previous) => {
        const items = cursor && previous.key === requestKey ? previous.data?.items ?? [] : [];
        const merged = new Map(items.map((item) => [lifecycleRefKey(item.ref), item]));
        for (const item of rows) merged.set(lifecycleRefKey(item.ref), item);
        return { key: requestKey, data: { ...page, items: [...merged.values()] }, busy: false, error: null };
      });
    } catch (cause) {
      if (id === sequence.current) {
        // The backend reports invalid cursors as VALIDATION_ERROR, with no cursor-specific code.
        // A validation rejection is not fixed by asking for the same page again.
        const errorAction = !cursor ? undefined
          : normalizeError(cause).code === "VALIDATION_ERROR" ? "reload-invalid-cursor" : "load-more";
        setState((previous) => ({
          ...previous,
          busy: false,
          error: errorMessage(cause),
          errorAction: previous.errorAction === "reload-invalid-cursor" ? previous.errorAction : errorAction,
        }));
      }
    } finally {
      if (id === sequence.current) requesting.current = false;
    }
  }

  useEffect(() => {
    if (!active) return;
    void fetchPage(JSON.parse(key) as LifecycleRequest);
    return () => { sequence.current += 1; requesting.current = false; };
  }, [active, key, revision]);

  const visible: typeof state = state.key === key ? state : pending<LifecyclePage>(key);
  return {
    ...visible,
    loadMore: () => {
      if (active && !requesting.current && visible.errorAction !== "reload-invalid-cursor" && visible.data?.nextCursor) {
        void fetchPage(request, visible.data.nextCursor);
      }
    },
  };
}

export function useLifecycleObject(ref: EntityRef | null, revision: number) {
  const key = ref ? JSON.stringify(ref) : "";
  const [state, setState] = useState(() => pending<LifecycleDetail>(key));

  useEffect(() => {
    if (!key) return;
    const target = JSON.parse(key) as EntityRef;
    let current = true;
    setState(pending(key));
    void queryLifecycleObject(target).then((data) => {
      if (lifecycleRefKey(data.item.ref) !== lifecycleRefKey(target)
          || (target.kind !== "task" && data.item.ref.planningProjectId !== target.planningProjectId)
          || data.relations.some((link) => link.ref.workspaceProjectId !== target.workspaceProjectId)) {
        throw new Error("详情返回了不一致的工作项范围");
      }
      if (current) setState({ key, data, busy: false, error: null });
    }).catch((cause) => {
      if (current) setState({ key, data: null, busy: false, error: errorMessage(cause) });
    });
    return () => { current = false; };
  }, [key, revision]);

  return state.key === key ? state : pending<LifecycleDetail>(key);
}
