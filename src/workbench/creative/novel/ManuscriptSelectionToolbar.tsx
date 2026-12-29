import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Copy, MessageSquareText, Quote } from "lucide-react";
import Popover from "../../../components/ui/Popover";
import { copyText } from "../../../lib/clipboard";
import { inspectAnnotationSelection, type AnnotationCapture } from "./ManuscriptAnnotations";
import { readManuscriptTextSelection } from "./ManuscriptSelectionBackdrop";

type Owner = { scope: string };
type Snapshot = { owner: Owner; draft: string; manuscript: string; start: number; end: number; x: number; y: number;
  capture: AnnotationCapture | null; unavailableReason: string | null };
type Props = { editor: RefObject<HTMLTextAreaElement | null>; scope: string; draft: string; disabled: boolean; readOnly: boolean;
  onOpenAnnotations: (capture: AnnotationCapture) => void; onNotice: (kind: "ok" | "error", message: string) => void };

/** Actual native selection remains visible during drag. Only a completed pointer
 * selection opens the public non-modal popover, and only explicit actions act. */
export function ManuscriptSelectionToolbar({ editor, scope, draft, disabled, readOnly, onOpenAnnotations, onNotice }: Props) {
  // 项目/章切走再回来也是不同会话，不能接受前一轮复制或拖选回执。
  const owner = useMemo<Owner>(() => ({ scope }), [scope]);
  const [selection, setSelection] = useState<Snapshot | null>(null);
  const selectedRef = useRef<Snapshot | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const current = useRef({ owner, draft, disabled, readOnly });
  current.current = { owner, draft, disabled, readOnly };

  const close = useCallback(() => {
    selectedRef.current = null;
    setSelection(null);
  }, []);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; selectedRef.current = null; };
  }, []);

  useLayoutEffect(() => {
    close();
    const input = editor.current;
    if (!input || disabled) return;
    let down = false, frame = 0;
    const cancel = () => { down = false; if (frame) cancelAnimationFrame(frame); frame = 0; };
    const changed = () => { cancel(); close(); };
    const start = (event: MouseEvent) => {
      if (event.button !== 0) return;
      changed();
      down = true;
    };
    const finish = (event: MouseEvent) => {
      if (!down || event.button !== 0) return;
      down = false;
      const { clientX: x, clientY: y } = event;
      // Native selection may finish on mouseup; wait until browser applies it.
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!mounted.current || editor.current !== input || document.activeElement !== input ||
            current.current.disabled || current.current.owner !== owner || current.current.draft !== draft) return;
        const range = readManuscriptTextSelection(input, input.value.length);
        if (!range || input.value !== draft.replace(/\r\n?/g, "\n") || !input.value.slice(range.start, range.end).trim()) return;
        const rect = input.getBoundingClientRect();
        const result = inspectAnnotationSelection(input);
        const snapshot: Snapshot = { owner, draft, manuscript: input.value, ...range,
          x: Math.max(rect.left, Math.min(rect.right, x)), y: Math.max(rect.top, Math.min(rect.bottom, y)),
          capture: result.capture, unavailableReason: result.reason };
        selectedRef.current = snapshot;
        setSelection(snapshot);
      });
    };
    const reconcileSelection = () => {
      // 拖选过程中保留原生选择，不因 select 事件取消正常鼠标手势。
      if (down || frame) return;
      const active = selectedRef.current;
      if (active && (input.value !== active.manuscript || input.selectionStart !== active.start ||
          input.selectionEnd !== active.end)) close();
    };
    const outsideStart = (event: PointerEvent) => {
      // Shared Popover owns dismissal once mounted. Before mount, an interrupted
      // gesture must not treat a later, unrelated mouseup as its completion.
      if ((down || frame) && event.target !== input) changed();
    };
    const blur = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (!down && !frame && next instanceof Node && popup.current?.contains(next)) return;
      changed();
    };
    // Native keyboard/programmatic selection does not reopen a mouse-only menu.
    input.addEventListener("mousedown", start);
    document.addEventListener("mouseup", finish);
    input.addEventListener("input", changed);
    input.addEventListener("keydown", changed);
    input.addEventListener("select", reconcileSelection);
    input.addEventListener("selectionchange", reconcileSelection);
    input.addEventListener("blur", blur);
    input.addEventListener("pointercancel", changed);
    document.addEventListener("pointerdown", outsideStart, true);
    document.addEventListener("selectionchange", reconcileSelection);
    window.addEventListener("blur", changed);
    window.addEventListener("resize", changed);
    return () => {
      cancel();
      input.removeEventListener("mousedown", start);
      document.removeEventListener("mouseup", finish);
      input.removeEventListener("input", changed);
      input.removeEventListener("keydown", changed);
      input.removeEventListener("select", reconcileSelection);
      input.removeEventListener("selectionchange", reconcileSelection);
      input.removeEventListener("blur", blur);
      input.removeEventListener("pointercancel", changed);
      document.removeEventListener("pointerdown", outsideStart, true);
      document.removeEventListener("selectionchange", reconcileSelection);
      window.removeEventListener("blur", changed);
      window.removeEventListener("resize", changed);
    };
  }, [editor, owner, draft, disabled, close]);

  const chosen = selection?.owner === owner && selection.draft === draft && !disabled ? selection : null;
  const stillSelected = () => {
    const input = editor.current;
    return chosen && selectedRef.current === chosen && input && current.current.owner === chosen.owner &&
      current.current.draft === chosen.draft && !current.current.disabled &&
      input.value === chosen.manuscript && input.selectionStart === chosen.start && input.selectionEnd === chosen.end;
  };
  const copy = async () => {
    if (!stillSelected() || !chosen) { close(); return; }
    const text = chosen.manuscript.slice(chosen.start, chosen.end);
    close(); // 同一份选区同步消费，防止二次点击或两种动作同时生效。
    const live = () => mounted.current && current.current.owner === chosen.owner;
    try {
      const ok = await copyText(text);
      if (live()) onNotice(ok ? "ok" : "error", ok ? "已复制选中文字" : "复制失败，请重试。");
    } catch { if (live()) onNotice("error", "复制失败，请重试。"); }
  };
  const open = (intent: "excerpt" | "annotation") => {
    if (!stillSelected() || !chosen?.capture || current.current.readOnly) { close(); return; }
    close();
    onOpenAnnotations({ ...chosen.capture, intent });
  };
  if (!chosen) return null;
  const reason = readOnly ? "只读正文" : chosen.unavailableReason ?? "同一段正文，最多 120 字";
  return <>{createPortal(<span ref={anchor} aria-hidden="true" style={{ position: "fixed", left: chosen.x, top: chosen.y, width: 1, height: 1, pointerEvents: "none" }} />, document.body)}
    <Popover open onOpenChange={next => { if (!next) close(); }} anchorRef={anchor} floatingRef={popup}
      side="top" alignment="center" offsetPx={8} restoreFocus={false} ariaLabel="选中文字操作" role="group" className="manuscript-selection-toolbar">
      <div className="manuscript-selection-toolbar-actions">
        <button type="button" className="btn ghost sm" onMouseDown={event => event.preventDefault()} onClick={() => void copy()}><Copy size={14} aria-hidden="true" />复制</button>
        <button type="button" className="btn ghost sm" disabled={readOnly || !chosen.capture} data-tip={reason} onMouseDown={event => event.preventDefault()} onClick={() => open("excerpt")}><Quote size={14} aria-hidden="true" />摘录</button>
        <button type="button" className="btn ghost sm" disabled={readOnly || !chosen.capture} data-tip={reason} onMouseDown={event => event.preventDefault()} onClick={() => open("annotation")}><MessageSquareText size={14} aria-hidden="true" />批注</button>
      </div>
      {!readOnly && chosen.unavailableReason && <p role="status" className="novel-meta manuscript-selection-hint">{chosen.unavailableReason}</p>}
    </Popover></>;
}
