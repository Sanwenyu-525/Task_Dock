import { useEffect, useRef } from "react";

/** 项目切换、卸载和同轮重复提交的同步守卫，不自动重试任何写入。 */
export function useNovelWriteSession(projectId: string, archived: boolean) {
  const scope = useRef({ projectId, archived, generation: 0, busy: false });
  if (scope.current.projectId !== projectId) {
    scope.current = { projectId, archived, generation: scope.current.generation + 1, busy: false };
  }
  scope.current.archived = archived;
  const generation = scope.current.generation;
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return {
    begin() {
      if (!mounted.current || generation !== scope.current.generation || scope.current.archived || scope.current.busy) return null;
      scope.current.busy = true;
      const current = () => mounted.current && generation === scope.current.generation;
      return { current, finish() { if (!current()) return false; scope.current.busy = false; return true; } };
    },
  };
}

export function requireNovelRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("尚未读取对象版本，请刷新并重新选择后提交");
  }
  return value;
}
