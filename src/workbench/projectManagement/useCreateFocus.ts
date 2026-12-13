import { useLayoutEffect, useRef } from "react";

/** 空态入口随表单收起，取消时回到原入口，保存后回到始终可用的页首入口。 */
export function useCreateFocus(creating: boolean, saving: boolean) {
  const first = useRef<HTMLInputElement>(null);
  const header = useRef<HTMLButtonElement>(null);
  const empty = useRef<HTMLButtonElement>(null);
  const origin = useRef<"header" | "empty" | null>(null);

  useLayoutEffect(() => {
    if (creating) first.current?.focus();
  }, [creating]);

  useLayoutEffect(() => {
    if (creating || saving) return;
    if (origin.current) {
      (origin.current === "empty" ? empty.current ?? header.current : header.current)?.focus();
      origin.current = null;
    }
  }, [creating, saving]);

  function begin(button: HTMLButtonElement) {
    if (creating) {
      first.current?.focus();
      return false;
    }
    origin.current = button === empty.current ? "empty" : "header";
    return true;
  }

  return { first, header, empty, begin, saved: () => { origin.current = "header"; } };
}
