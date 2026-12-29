//! 弹层基础设施：注册到全局 Escape 栈 + 焦点陷阱 + 焦点恢复。

import { createContext, useContext, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { overlayStack, registerOverlay, topDialogOverlay, type OverlayEntry, type OverlayKind } from "../../lib/overlayStack";

/**
 * 预览宿主的 Portal 目标。生产页面为 null，弹层仍挂到 body/对话框遮罩；
 * 预览宿主把它指向主题作用域内的节点，保证浮层继承预览主题且不污染全局。
 */
export const OverlayPortalContext = createContext<HTMLElement | null>(null);

export function useOverlayPortalTarget(): HTMLElement | null {
  return useContext(OverlayPortalContext);
}

/**
 * 弹层 Portal 宿主：锚点位于对话框内部时，弹层必须挂进该对话框的遮罩层。
 *
 * 遮罩是 `position: fixed; z-index: var(--z-dialog 940)` 的层叠上下文，而弹层外壳的
 * `--z-menu` 只有 900；若仍 portal 到 body，弹层会整块落在遮罩之下（被对话框面板挡住，
 * 只在面板边缘露出）。挂进遮罩后，弹层在遮罩内部参与层叠，z 900 足以压过 z 为 auto 的
 * 面板，同时之后打开的确认框（同 z、DOM 更靠后）仍然盖在它上面，不会穿透。
 *
 * 遮罩没有 transform/filter（只有 opacity 入场动画），不会改变 fixed 的包含块，
 * 因此 floating-ui 的 viewport 坐标无需换算；遮罩 overflow 也是 visible，不会裁剪。
 */
export function findOverlayPortal(node: Element | null | undefined): HTMLElement | null {
  return node?.closest<HTMLElement>(".ui-dialog-mask") ?? null;
}

/**
 * 浮层最终挂载点：对话框遮罩（同层叠上下文）→ 预览宿主目标 → body。
 *
 * 抽成纯函数是为了能被行为验证：三种回退都可以拿真实 DOM 节点断言，
 * 不必再去匹配 Popover 源码里的字符串（正则一改就失配，改断言又会削弱约束）。
 * 优先级不能调换：遮罩优先是为了让菜单压在面板之上；预览宿主其次是为了让
 * 组件库预览里的浮层继承预览主题。
 */
export function resolveOverlayPortal(
  anchor: Element | null | undefined,
  fallback: HTMLElement | null,
): HTMLElement {
  return findOverlayPortal(anchor) ?? fallback ?? document.body;
}

/**
 * 把当前组件注册为弹层栈的一层。
 *
 * Escape 只会命中栈顶（最高优先级、同类中最内层的那层），因此嵌套弹层天然按
 * 确认框 → 菜单 → 子弹层 → 模态 → 抽屉 的顺序逐层关闭。
 *
 * rootRef 可选：提供后按 DOM 嵌套深度判断「谁更内层」。React 的 effect 是子先于父
 * 执行的，只看注册顺序会让外层反超内层。
 */
export function useOverlayLayer(
  kind: OverlayKind,
  active: boolean,
  onEscape: () => void,
  rootRef?: RefObject<HTMLElement | null>,
) {
  const cb = useRef(onEscape);
  cb.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const entry: OverlayEntry = {
      kind,
      onEscape: () => cb.current(),
      releaseOnClose: kind === "dialog",
      get root() {
        return rootRef?.current ?? null;
      },
    };
    return registerOverlay(entry);
  }, [active, kind, rootRef]);
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => !el.closest("[hidden]"));
}

// 嵌套 Dialog 的遮罩可分别挂到 body。焦点已在栈顶对话框时，下层不能再抢首帧或拦截 Tab。
function hasFocusInHigherDialog(panel: HTMLElement): boolean {
  if (!panel.classList.contains("ui-dialog")) return false;
  const mask = findOverlayPortal(panel);
  const top = topDialogOverlay();
  return !!mask && !!top?.root && !top.root.contains(panel)
    && top.root.contains(document.activeElement)
    && overlayStack().some(entry => entry.kind === "dialog" && entry.root === mask);
}

/**
 * 把 Tab 焦点圈在 root 内。返回卸载函数。
 * 打开时聚焦 initial / data-autofocus 标记元素；都没有时回落到 root 面板（tabIndex=-1）。
 * 子元素若已在挂载阶段通过 autoFocus 取得焦点，则不再改派给面板——否则 rAF 的兜底聚焦
 * 会在下一帧把输入框的光标抢走（新建/重命名等「打开即可输入」的对话框会失去焦点）。
 * 关闭时把焦点还给 restoreTo。
 */
export function useFocusTrap(
  active: boolean,
  root: RefObject<HTMLElement | null>,
  opts?: { initial?: RefObject<HTMLElement | null>; restoreTo?: RefObject<HTMLElement | null> },
) {
  const restoreRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!active) return;
    restoreRef.current = (document.activeElement as HTMLElement | null) ?? null;
    // rAF：等弹层内容完成布局后再移动焦点，避免落在未渲染的节点上
    const raf = requestAnimationFrame(() => {
      const rootEl = root.current;
      if (!rootEl || hasFocusInHigherDialog(rootEl)) return;
      const explicit = opts?.initial?.current ?? rootEl.querySelector<HTMLElement>("[data-autofocus]:not([hidden] *)");
      const current = document.activeElement as HTMLElement | null;
      if (explicit) {
        // 已聚焦在同一元素时不重复调用 focus（避免收起用户刚建立的选区）。
        if (explicit !== current) explicit.focus();
        return;
      }
      if (current && current !== rootEl && rootEl.contains(current)) return;
      rootEl.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
      const back = opts?.restoreTo?.current ?? restoreRef.current;
      if (back?.isConnected) back.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const rootEl = root.current;
      if (!rootEl) return;
      // 多层对话框各有焦点守卫，底层不能抢走顶层的 Tab 焦点。
      const dialog = topDialogOverlay()?.root;
      if (dialog && !dialog.contains(rootEl)) return;
      const items = focusableWithin(rootEl);
      if (items.length === 0) {
        e.preventDefault();
        rootEl.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active2 = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active2 === first || !active2 || !rootEl.contains(active2)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active2 === last || !active2 || !rootEl.contains(active2)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, root]);
}

/** 打开时记住当前焦点，关闭时归还（用于菜单/弹层这类非模态层）。 */
export function useFocusRestore(active: boolean) {
  const restoreRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    restoreRef.current = (document.activeElement as HTMLElement | null) ?? null;
    return () => {
      const target = restoreRef.current;
      restoreRef.current = null;
      if (target?.isConnected) target.focus();
    };
  }, [active]);
}

/** 滚动容器内把子元素滚到可见位置（jsdom 下无副作用）。 */
export function scrollIntoViewIfNeeded(container: HTMLElement | null, item: HTMLElement | null | undefined) {
  if (!container || !item) return;
  const cTop = container.scrollTop;
  const cBottom = cTop + container.clientHeight;
  const iTop = item.offsetTop;
  const iBottom = iTop + item.offsetHeight;
  if (iTop < cTop) container.scrollTop = iTop;
  else if (iBottom > cBottom) container.scrollTop = Math.max(0, iBottom - container.clientHeight);
}
