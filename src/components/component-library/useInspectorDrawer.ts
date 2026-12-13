import { useLayoutEffect, useRef, useState } from "react";
import { ensureEscapeDispatcher, topOverlay } from "../../lib/overlayStack";
import { focusableWithin, useOverlayLayer } from "../ui/overlay";

/** Only the narrow overlay owns keyboard focus. Desktop inspectors stay alongside the catalog. */
export function useInspectorDrawer(open: boolean, close: () => void, focused = false, backFromPrompt: (() => void) | null = null) {
  const workbenchRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [compactCatalog, setCompactCatalog] = useState(false);
  useLayoutEffect(() => {
    const root = workbenchRef.current;
    if (!root) return;
    const measure = () => {
      const width = root.getBoundingClientRect().width || window.innerWidth;
      setNarrow(width <= 1080);
      setCompactCatalog(width <= 760);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(root);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  const modal = narrow && open && !focused;
  // Escape 会消费当前栈条目。只切换其动作，同一时间仅注册一项，不重挂外壳或焦点陷阱。
  useOverlayLayer("drawer", modal && !backFromPrompt, close, inspectorRef);
  useOverlayLayer(modal ? "drawer" : "sublayer", !!backFromPrompt, backFromPrompt ?? close, inspectorRef);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (wasOpen.current && !open && trigger.current?.isConnected &&
        (active === document.body || inspectorRef.current?.contains(active))) {
      trigger.current.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open]);
  useLayoutEffect(() => {
    const panel = inspectorRef.current;
    if (!modal || !panel) return;
    ensureEscapeDispatcher();
    const closeButton = panel.querySelector<HTMLElement>("[data-prompt-back]") ?? panel.querySelector<HTMLElement>("[data-close-inspector]");
    (closeButton ?? panel).focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || topOverlay()?.root !== panel) return;
      const controls = focusableWithin(panel).filter(el => el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.closest("[inert],[hidden]"));
      const first = controls[0], last = controls.at(-1);
      const active = document.activeElement;
      if (!first || !panel.contains(active) || (event.shiftKey ? active === first || active === panel : active === last)) {
        event.preventDefault();
        ((event.shiftKey ? last : first) ?? panel).focus();
      }
    };
    window.addEventListener("keydown", trap, true);
    return () => window.removeEventListener("keydown", trap, true);
  }, [modal]);
  const rememberTrigger = () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && workbenchRef.current?.contains(active) && !inspectorRef.current?.contains(active)) trigger.current = active;
  };
  return { workbenchRef, inspectorRef, modal, compactCatalog, rememberTrigger };
}
