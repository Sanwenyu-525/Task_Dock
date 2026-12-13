import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

/** HTML 拖放的瞬时会话。业务决定落点及如何提交数据。 */
export function useGroupDragSession<T>() {
  const payload = useRef<T | null>(null);
  const [source, setSource] = useState<T | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);

  const cancel = useCallback(() => {
    payload.current = null;
    setSource(null);
    setOverKey(null);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", cancel);
    };
  }, [cancel]);

  const start = useCallback((event: DragEvent<HTMLElement>, value: T, type: string, data: string) => {
    payload.current = value;
    setSource(() => value);
    setOverKey(null);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(type, data);
  }, []);

  const over = useCallback((event: DragEvent<HTMLElement>, key: string) => {
    if (payload.current === null) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setOverKey(key);
  }, []);

  const leave = useCallback((event: DragEvent<HTMLElement>, key: string) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setOverKey((current) => current === key ? null : current);
  }, []);

  const take = useCallback((event: DragEvent<HTMLElement>) => {
    const value = payload.current;
    if (value === null) return null;
    event.preventDefault();
    event.stopPropagation();
    cancel();
    return value;
  }, [cancel]);

  const current = useCallback(() => payload.current, []);
  return { source, overKey, current, start, over, leave, take, cancel };
}
