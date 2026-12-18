//! 弹层栈：全局 Escape 关闭优先级。
//!
//! 一次 Escape 只做**当前最高优先级**的一次关闭动作，优先级与真实 z 序一致：
//!
//!   确认框(dialog) → 下拉菜单(menu) → 顶层模态(modalTop) → 子弹层(sublayer)
//!     → 模态(modal) → 临时抽屉(drawer) → 主窗口
//!
//! 弹层(menu) 的 z 是 --z-menu(900)，高于普通模态的 --z-modal(70)：
//! 任务编辑器里展开日期选择器时，Escape 必须先关日期选择器而不是编辑器。
//!
//! modalTop 对应 --z-modal-top(80)：图片灯箱这类盖在抽屉子视图之上的全屏查看层。
//! 它的 z 高于子弹层所在的抽屉(--z-drawer 60)，所以 Escape 必须先关它；
//! 若按 modal(1) 注册，「详情子视图 + 灯箱」同时在场时一次按键会把两层一起关掉。
//!
//! 只要栈里还有任何一层，主窗口就不会收到 Escape（不会被顺手藏进托盘）。
//! 关键点：Escape 分发只有一个入口（capture 阶段），不依赖各组件监听器的注册顺序，
//! 因此不会出现「菜单关掉了，窗口也跟着隐藏了」的双重消费。
//!
//! 嵌套弹层按 DOM 包含关系判定，内层优先——不能只看注册顺序，React 的 effect 是
//! 子先于父执行的。该规则跨种类生效：对话框内的下拉菜单会被 portal 进对话框遮罩，
//! 虽然种类优先级 dialog(5) > menu(4)，但它是对话框的子层，Escape 必须先关菜单；
//! 反过来，确认框是独立的 body 级遮罩，不会被这里的包含关系降级，仍高于菜单。

export type OverlayKind = "dialog" | "menu" | "modalTop" | "sublayer" | "modal" | "drawer";

export interface OverlayEntry {
  kind: OverlayKind;
  /** Escape 命中这一层时执行的动作（只执行一次） */
  onEscape: () => void;
  /** 受控弹窗可能需要确认才能关闭，由实际关闭时的清理函数退栈。 */
  releaseOnClose?: boolean;
  /** 该层对应的 DOM 根节点；用于判定嵌套深度（内层优先于外层）。 */
  root?: HTMLElement | null;
  /**
   * 是否阻止胶囊的「光标离开自动收起」（默认 true）。
   *
   * 胶囊面板自己也注册一层（为了 Esc 只收面板、不隐藏窗口），但它**不是**
   * 「用户正在菜单/对话框里交互」——若不区分，`topOverlay()` 恒有值，
   * 自动收起永远不触发，展开后的面板会一直停在轨道上方。
   */
  blocksAutoHide?: boolean;
}

const stack: OverlayEntry[] = [];
const overlayListeners = new Set<() => void>();

function notifyOverlayListeners(): void {
  for (const listener of [...overlayListeners]) {
    try {
      listener();
    } catch {
      // 单个订阅回调失败不能影响其他订阅者（例如原生子 WebView 的显隐同步）。
    }
  }
}

/**
 * 订阅弹层栈变化（供原生子 WebView 在弹层覆盖时隐藏/恢复）。
 *
 * 快照读取 `overlayStack()`；`useSyncExternalStore` 的 getSnapshot 需返回稳定值，
 * 调用方用 `overlayStack().length` 等原始值。返回取消订阅函数。
 */
export function subscribeOverlayStack(listener: () => void): () => void {
  overlayListeners.add(listener);
  return () => {
    overlayListeners.delete(listener);
  };
}

/**
 * 层级优先级：确认框 > 下拉菜单 > 顶层模态 > 子弹层 > 模态 > 临时抽屉。
 *
 * 优先级**按种类**判定而不是纯 LIFO，否则 React 的 effect 执行顺序
 * （子先于父）会让抽屉反超它内部的确认框，Escape 就会关错层。
 *
 * 数字与 CSS 的 z 序对齐：dialog(--z-dialog 940) 在最上，
 * menu(--z-menu 900) 高于顶层模态(--z-modal-top 80)，
 * 顶层模态高于普通模态(--z-modal 70)，模态高于抽屉(--z-drawer 60)，
 * 子弹层是抽屉内部的子视图（必须先于外层模态关闭）。
 */
const KIND_PRIORITY: Record<OverlayKind, number> = {
  dialog: 5,
  menu: 4,
  modalTop: 3,
  sublayer: 2,
  modal: 1,
  drawer: 0,
};

export function registerOverlay(entry: OverlayEntry): () => void {
  stack.push(entry);
  notifyOverlayListeners();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const i = stack.indexOf(entry);
    if (i >= 0) {
      stack.splice(i, 1);
      notifyOverlayListeners();
    }
  };
}

export function overlayStack(): readonly OverlayEntry[] {
  return stack;
}

/** entry 的 DOM 根是否位于 other 的根内部（即 entry 是 other 的子层）。 */
function isNestedIn(entry: OverlayEntry, other: OverlayEntry): boolean {
  return Boolean(
    entry.root && other.root && other.root !== entry.root && other.root.contains(entry.root),
  );
}

function topmost(entries: readonly OverlayEntry[]): OverlayEntry | undefined {
  let best: OverlayEntry | undefined;
  for (const entry of entries) {
    // React 子 effect 先注册。DOM 包含关系让内层先于父层响应。
    if (entries.some((other) => isNestedIn(other, entry))) continue;
    if (!best || KIND_PRIORITY[entry.kind] >= KIND_PRIORITY[best.kind]) best = entry;
  }
  return best;
}

export function topDialogOverlay(): OverlayEntry | undefined {
  return topmost(stack.filter((entry) => entry.kind === "dialog"));
}

/** 先选最上层对话框，再在其内部按 DOM 嵌套关系和种类分发。 */
export function topOverlay(): OverlayEntry | undefined {
  const dialog = topDialogOverlay();
  if (!dialog) return topmost(stack);
  return topmost(stack.filter((entry) => entry === dialog || isNestedIn(entry, dialog)));
}

export function hasOverlay(kind?: OverlayKind): boolean {
  return kind ? stack.some((e) => e.kind === kind) : stack.length > 0;
}

/**
 * 是否有**会阻止胶囊自动收起**的弹层（菜单 / 对话框 / 模态等）。
 *
 * 与 `topOverlay()` 的区别：胶囊面板自己注册的 Escape 层
 * （`blocksAutoHide: false`）不算「用户正在弹层里交互」，不得阻止自动收起。
 * 任一其他层在场都阻止——此时用户可能正在菜单/对话框里操作胶囊内容。
 */
export function hasAutoHideBlockingOverlay(): boolean {
  return stack.some((e) => e.blocksAutoHide !== false);
}

/** 测试用：清空弹层栈。 */
export function resetOverlayStack(): void {
  stack.length = 0;
  notifyOverlayListeners();
}

let windowEscapeHandler: (() => void) | null = null;

/**
 * 设置「栈里没有弹层时，Escape 要做的事」——通常是隐藏窗口到托盘。
 * 由 App 启动时挂上。
 */
export function setWindowEscapeHandler(fn: (() => void) | null): void {
  windowEscapeHandler = fn;
}

/**
 * 安装 Escape 分发器。
 *
 * - capture 阶段：有弹层时吃掉 Escape 并只关闭最上层（同时阻断 React 与其它监听器）。
 * - bubble 阶段：没有任何弹层、且事件未被内层 `preventDefault` 消费时，
 *   才把 Escape 交给窗口级动作（隐藏到托盘）。
 *
 * 返回卸载函数。
 */
export function installEscapeDispatcher(win: Window = window): () => void {
  const capture = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    // 输入法组合中按 Escape 只取消候选词，不得关闭弹层
    if (e.isComposing || e.keyCode === 229) return;
    const top = topOverlay();
    if (!top) return;
    if (!top.releaseOnClose) {
      const i = stack.indexOf(top);
      if (i >= 0) {
        stack.splice(i, 1);
        notifyOverlayListeners();
      }
    }
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    top.onEscape();
  };
  const bubble = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    // 同上：组合态的 Escape 不能把主窗口藏进托盘
    if (e.isComposing || e.keyCode === 229) return;
    if (e.defaultPrevented) return; // 内层（输入框等）已自行消费
    if (topOverlay()) return;
    windowEscapeHandler?.();
  };
  win.addEventListener("keydown", capture, true);
  win.addEventListener("keydown", bubble);
  return () => {
    win.removeEventListener("keydown", capture, true);
    win.removeEventListener("keydown", bubble);
  };
}

let dispatcherInstalled = false;

/**
 * 模块加载即安装分发器：保证任何弹层（哪怕出现在孤立的组件测试里）
 * 都遵守同一套 Escape 优先级，不会因为挂载顺序不同而行为不一致。
 */
export function ensureEscapeDispatcher(win: Window = window): void {
  if (dispatcherInstalled) return;
  dispatcherInstalled = true;
  installEscapeDispatcher(win);
}

if (typeof window !== "undefined") {
  ensureEscapeDispatcher(window);
}
