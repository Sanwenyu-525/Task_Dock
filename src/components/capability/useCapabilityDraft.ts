import { useEffect, useLayoutEffect, useRef } from "react";

export interface CapabilityEditorProps {
  active?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

/** 编辑器持有正文。父层只需知道是否保留实例，异步保存结束后按当前可见性决定是否刷新。 */
export function useCapabilityDraft(active: boolean, dirty: boolean, onDirtyChange?: (dirty: boolean) => void) {
  const state = useRef({ active, dirty });
  useLayoutEffect(() => {
    state.current = { active, dirty };
    return () => { state.current.active = false; };
  }, [active, dirty]);

  useLayoutEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // 工作台切页不触发 beforeunload，只有窗口关闭或刷新时才需要浏览器兜底。
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);
  return state;
}
