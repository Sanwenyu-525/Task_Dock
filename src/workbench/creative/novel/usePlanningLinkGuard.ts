import { useLayoutEffect, useRef } from "react";

/** 跳转前要复读关联；切换记录、开始编辑或关闭页面都会作废在途跳转。 */
export function usePlanningLinkGuard(selectedId: string | null, blocked: boolean) {
  const generation = useRef(0);
  useLayoutEffect(() => () => { generation.current++; }, [selectedId, blocked]);
  return () => {
    const request = ++generation.current;
    return () => Boolean(selectedId) && !blocked && request === generation.current;
  };
}
