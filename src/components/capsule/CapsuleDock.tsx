//! 分类胶囊外壳：轨道 + 功能面板。
//!
//! 结构（与 Win32 区域一一对应，见 `lib/capsuleLayout.ts`）：
//!   [ 轨道 56×446 ][ 间隙 8 ][ 面板 340×440 ]
//!
//! 关键约束（v0.7）：
//! - **窗口在停靠期间不移动、不缩放**，展开/收起只切 Win32 区域；
//!   因此这里不做任何定位计算，轨道与面板用固定尺寸 + flex 顺序排列即可。
//! - 轨道永远在停靠边一侧（left→左、right→右、top→上、bottom→下），
//!   面板永远朝屏幕内部展开；`cap-h` 时二者上下排列。
//! - 折叠态只挂载轨道（面板不渲染，也就没有多余的可聚焦元素）。
//! - 极简吸附态（`docked-tab`）只挂载 `EdgeTab`；形态过渡期间轨道与标签
//!   同时存在，由 `styles.css` 的 `.is-to-tab` / `.is-from-tab` 做交叉过渡。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type RefObject,
} from "react";
import CapsuleRail, { CATEGORY_LABELS } from "./CapsuleRail";
import CapsuleLeaveGuard from "./CapsuleLeaveGuard";
import CapsuleSearchLite from "./CapsuleSearchLite";
import EdgeTab from "./EdgeTab";
import PanelResizeHandle from "./PanelResizeHandle";
import TasksLite from "./TasksLite";
import { PanelHead } from "./PanelKit";
import AgentsLite from "./AgentsLite";
import ClipboardLite from "./ClipboardLite";
import InboxLite from "./InboxLite";
import AppsLite from "./AppsLite";
import PlanningLite from "./PlanningLite";
import FilesLite from "./FilesLite";
import MobileLite from "./MobileLite";
import WorkspaceLite from "./WorkspaceLite";
import DesktopLite from "./DesktopLite";
import FocusCapsuleBadge from "../focus/FocusCapsuleBadge";
import { PanelCloseProvider } from "./panelClose";
import { PanelSearchProvider } from "./panelSearch";
import { railStatus, railAriaLabel } from "../../lib/capsuleModel";
import type { CapsuleCategory } from "../../lib/capsuleModel";
import { capsuleSlotPlan, type CapsuleSlot } from "../../lib/capsuleSlots";
import { useNavigationLayout } from "../../lib/navigationLayout";
import { useEdgeSnapStore } from "../../store/useEdgeSnapStore";
import { useCapsuleStore } from "../../store/useCapsuleStore";
import { useTasksStore } from "../../store/useTasksStore";
import { useAgentsStore } from "../../store/useAgentsStore";
import { useCaptureStore } from "../../store/useCaptureStore";
import { registerOverlay } from "../../lib/overlayStack";
import { openWorkbenchHome } from "../../lib/workbenchNav";
import { t } from "../../i18n";
import { bootSplashHintFor, writeBootSplashHint } from "../../boot/bootSplashHint";

/**
 * 把引擎的面板宽度写到面板的 CSS 变量。
 *
 * 单独订阅 `panelWidth` 而不是让 CapsuleDock 订阅：拖拽时宽度逐帧变化，
 * 只重渲染这个返回 null 的小组件，六类面板内容（任务/剪贴板/应用…）
 * 不会跟着每帧重渲染。变量写在 DOM style 上、不受 React style prop 管控，
 * 面板因数据更新重渲染时也不会把值弹回旧宽度。
 */
function PanelWidthStyle({ panelRef }: { panelRef: RefObject<HTMLElement | null> }) {
  const width = useEdgeSnapStore((s) => s.panelWidth);
  useLayoutEffect(() => {
    panelRef.current?.style.setProperty("--cap-panel-w", `${width}px`);
  }, [panelRef, width]);
  return null;
}

/**
 * 把停靠展开态的面板矩形写进 localStorage，供预 React 的启动占位居中
 * （`src/boot/bootSplashHint.ts` + `index.html` 早期脚本）。
 *
 * 面板拖宽逐帧写入，落盘延迟 120ms 合帧；非展开态 / 解除停靠（组件卸载）时清除，
 * 避免页面重载时读到过期矩形。
 */
function BootSplashHintSync() {
  const phase = useEdgeSnapStore((s) => s.phase);
  const edge = useEdgeSnapStore((s) => s.dockedEdge);
  const panelWidth = useEdgeSnapStore((s) => s.panelWidth);
  useEffect(() => {
    const hint = bootSplashHintFor(phase, edge, panelWidth);
    if (!hint || !hint.expanded) {
      writeBootSplashHint(null);
      return;
    }
    const timer = window.setTimeout(() => writeBootSplashHint(hint), 120);
    return () => window.clearTimeout(timer);
  }, [phase, edge, panelWidth]);
  useEffect(() => () => writeBootSplashHint(null), []);
  return null;
}

/** 面板映射：轨道五类 + Agent（仅顶部状态球入口，仍打开 AgentsLite）。 */
const PANELS: Record<CapsuleCategory, ComponentType> = {
  tasks: TasksLite,
  inbox: InboxLite,
  agents: AgentsLite,
  clipboard: ClipboardLite,
  apps: AppsLite,
  roadmap: PlanningLite,
  files: FilesLite,
  mobile: MobileLite,
  workspace: WorkspaceLite,
  desktop: DesktopLite,
};

/**
 * 「更多入口」列表（路线 C 的溢出层）。
 *
 * 为什么不做成悬浮气泡：胶囊窗口是 Win32 `SetWindowRgn` 裁剪窗口，画在翼片
 * 之外的浮层不会被绘制；折叠态可见区只剩 56px 厚的一条翼片，根本放不下菜单。
 * 因此溢出入口直接复用**面板区**（已有几何、已有 Escape/关闭/自动收起语义），
 * 只是面板内容换成一个入口列表——不新增窗口区域、不改动任何几何常量。
 */
function MorePanel({
  slots,
  onOpen,
}: {
  slots: readonly CapsuleSlot[];
  onOpen: (slot: CapsuleSlot) => void;
}) {
  return (
    <>
      <PanelHead title={t("capsule.morePanelTitle")} sub={t("capsule.morePanelSub")} />
      <div className="cap-more-list">
        {slots.map((slot) => {
          const Icon = slot.entry.icon;
          const label = slot.entry.labelKey ? t(slot.entry.labelKey) : slot.entry.label;
          return (
            <button
              key={slot.id}
              type="button"
              className="cap-card cap-more-item"
              data-slot-id={slot.id}
              onClick={() => onOpen(slot)}
            >
              <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
              <span className="cap-more-item-label">{label}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}

export default function CapsuleDock() {
  const phase = useEdgeSnapStore((s) => s.phase);
  const edge = useEdgeSnapStore((s) => s.dockedEdge);
  const reveal = useEdgeSnapStore((s) => s.reveal);
  const collapse = useEdgeSnapStore((s) => s.collapse);
  const collapseToTab = useEdgeSnapStore((s) => s.collapseToTab);
  const tabTransition = useEdgeSnapStore((s) => s.tabTransition);
  const panelExiting = useEdgeSnapStore((s) => s.panelExiting);
  const feedback = useEdgeSnapStore((s) => s.feedback);
  const active = useCapsuleStore((s) => s.active);
  const setActive = useCapsuleStore((s) => s.setActive);
  const stats = useTasksStore((s) => s.stats);
  const snapshot = useAgentsStore((s) => s.snapshot);
  const inboxCount = useCaptureStore((s) => s.inboxCount);
  const inboxCountLoaded = useCaptureStore((s) => s.inboxCountLoaded);
  /** 「更多入口」面板：轨道槽位放不下的入口在里面列出（路线 C）。 */
  const [moreOpen, setMoreOpen] = useState(false);
  /** 全局搜索二级视图：与「更多」同口径复用面板区（不弹浮层，避免被区域裁切）。 */
  const [searchOpen, setSearchOpen] = useState(false);
  /** 退出搜索视图（返回 / Esc / 快捷键）后是否把焦点还给面板头部的搜索入口。 */
  const returnFocusRef = useRef(false);
  const layout = useNavigationLayout();
  const overflowSlots = useMemo(() => capsuleSlotPlan(layout.capsule).overflow, [layout.capsule]);

  const expanded = phase === "docked-revealed";
  // 稳定形态：docked-tab 且没有过渡 → 只画标签；过渡中同时保留轨道与标签做交叉淡入淡出。
  const stableTab = phase === "docked-tab" && tabTransition === null;
  const transitioning = tabTransition !== null;
  // 未加载（false）传 null：徽标显示中性，不把未知伪装成 0
  const status = railStatus(stats, snapshot, Date.now(), inboxCountLoaded ? inboxCount : null);
  const [pulse, setPulse] = useState(0);
  /** 面板根节点：PanelWidthStyle 把引擎宽度写到它的 CSS 变量上。 */
  const panelRef = useRef<HTMLElement | null>(null);
  /**
   * 挂载即写入初始宽度：子组件的 layout effect 可能早于父级 host ref 的挂载
   * （挂载首帧 `panelRef.current` 仍为 null），回调 ref 负责补上这一帧，避免
   * 面板先按 CSS 默认 340 画一帧再跳到真实宽度。
   */
  const attachPanel = useCallback((node: HTMLElement | null) => {
    panelRef.current = node;
    if (node) {
      node.style.setProperty(
        "--cap-panel-w",
        `${useEdgeSnapStore.getState().panelWidth}px`,
      );
    }
  }, []);

  // 极简标签右键菜单的动作桥已上移到 `App` 常驻挂载（形态收敛后同一通道还
  // 承载托盘「打开完整工作台」动作；托盘触发时主窗可能不在胶囊形态，
  // 挂载在胶囊组件会让托盘动作失去监听者）。

  // 异常提示音（waiting/failed）已统一由 audioNotification 服务接管：它订阅后端
  // `audio-event`（真实事件 ID），负责去重、冷却、队列与 TTS，不再从胶囊状态派生第二套规则。

  // 吸附成功反馈：短促脉冲（只动一次，不循环）
  useEffect(() => {
    if (!feedback) return;
    setPulse(feedback.seq);
    const t = window.setTimeout(() => setPulse(0), 620);
    return () => window.clearTimeout(t);
  }, [feedback]);

  // 收起只切相位，不改分类：`active` 恒有值，「哪个分类」与「面板是否可见」
  // 不再由同一个字段兼职，因此不会出现「相位已展开、分类已清空」的中间帧。
  const closePanel = useCallback(() => {
    returnFocusRef.current = false;
    collapse?.();
  }, [collapse]);

  /** 退出搜索视图回到当前分类面板（返回按钮 / Esc / 快捷键再按共用同一出口）。 */
  const exitSearch = useCallback(() => {
    returnFocusRef.current = true;
    setSearchOpen(false);
  }, []);

  // Escape：作为最低优先级弹层注册，一次 Esc 只退一层：
  // 搜索二级视图在场时先退回当前分类面板（与「返回面板」同一出口），再按一次才收面板、
  // 不隐藏窗口；输入法组合取消候选由分发器的 isComposing 守卫先行放行。
  // blocksAutoHide=false：本层不阻止引擎的「光标离开 450ms 自动收起」——
  // 它只是 Esc 归属，不代表用户正在菜单/对话框里交互。
  useEffect(() => {
    if (!expanded) return;
    return registerOverlay({
      kind: "drawer",
      onEscape: searchOpen ? exitSearch : closePanel,
      blocksAutoHide: false,
    });
  }, [expanded, searchOpen, exitSearch, closePanel]);

  const onSelect = (c: CapsuleCategory) => {
    setMoreOpen(false);
    setSearchOpen(false);
    returnFocusRef.current = false;
    if (expanded) {
      // 再次点击当前分类 = 收起面板；点其他分类只换内容，不重新展开
      if (active === c) closePanel();
      else setActive(c);
      return;
    }
    // 折叠态：先记住分类，由引擎在区域写入成功后推进相位
    setActive(c);
    reveal?.();
  };

  /**
   * 打开全局搜索视图（面板头部搜索按钮 / Ctrl+Shift+F 共用）：
   * 折叠态先展开面板（与「更多」入口同一套 reveal 语义），展开态直接替换面板内容。
   */
  const openSearch = () => {
    setMoreOpen(false);
    returnFocusRef.current = false;
    setSearchOpen(true);
    if (!expanded) reveal?.();
  };

  /**
   * 「更多」入口：折叠态先展开面板（溢出列表必须落在面板可见区，翼片上画不下），
   * 展开态直接替换面板内容。不新增窗口/区域状态，只切一个面板视图。
   *
   * 展开态再次点击 = **关闭面板**（与「再点当前分类 = 收起」同一套语义）：
   * 只把 `moreOpen` 置回 false 会让面板跳回当前分类，用户感觉「点了没关掉」。
   */
  const openMore = () => {
    setSearchOpen(false);
    if (!expanded) {
      reveal?.();
      setMoreOpen(true);
      return;
    }
    if (moreOpen) {
      setMoreOpen(false);
      closePanel();
      return;
    }
    setMoreOpen(true);
  };

  // 胶囊窗口内的全局搜索快捷键（Ctrl+F，兼容工作台顶栏同源的 Ctrl+Shift+F）。
  // 工作台的 GlobalSearchDialog 只在工作台窗口挂载，胶囊窗口需自己承接；
  // 再按一次退出搜索视图回到当前分类面板。按住不放的自动重复不来回翻转视图。
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.code !== "KeyF") return;
      e.preventDefault();
      if (e.repeat) return;
      if (searchOpen) {
        exitSearch();
        return;
      }
      setMoreOpen(false);
      returnFocusRef.current = false;
      setSearchOpen(true);
      if (!expanded) reveal?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, searchOpen, reveal, exitSearch]);

  /** 溢出列表点击：一律切到对应分类面板（路线 C 后没有「直达页面」的槽位）。 */
  const onOverflowPick = (slot: CapsuleSlot) => {
    setMoreOpen(false);
    if (expanded && active === slot.category) return; // 已是当前分类：收起由轨道按钮负责
    setActive(slot.category);
    if (!expanded) reveal?.();
  };

  // 面板收起/切标签时清掉二级视图：下一次展开必须回到正常分类面板，
  // 否则用户会看到「上次点开的更多列表 / 搜索」而不是自己选中的分类。
  useEffect(() => {
    if (!expanded) {
      setMoreOpen(false);
      setSearchOpen(false);
      returnFocusRef.current = false;
    }
  }, [expanded]);

  // 退出搜索视图（返回 / Esc / 快捷键）后把焦点还给面板头部的搜索入口：
  // 键盘操作不丢落点；走轨道切分类 / 收起面板时不抢焦点。
  useEffect(() => {
    if (searchOpen || !expanded || !returnFocusRef.current) return;
    returnFocusRef.current = false;
    const trigger = panelRef.current?.querySelector<HTMLElement>("[data-cap-search-trigger]");
    trigger?.focus({ preventScroll: true });
  }, [searchOpen, expanded]);

  if (!edge) return null;
  const vertical = edge === "left" || edge === "right";
  // 面板可见性：展开态恒有内容；离场阶段（phase 已推进）仍保留挂载做收合动画，
  // 否则「展开 → 收为标签」会在动画开始前面板瞬间消失。
  const panelMounted = (expanded || panelExiting) && !transitioning;
  // 全局搜索与「更多」同为二级视图：共用面板区与同一套区域/动画/关闭语义，
  // 搜索视图优先于溢出列表，二者都优先于当前分类面板。
  const showSearch = searchOpen && panelMounted;
  const showMore = moreOpen && panelMounted && !showSearch;
  const activeCategory: CapsuleCategory | null = panelMounted && !showMore && !showSearch ? active : null;
  const Panel = activeCategory ? PANELS[activeCategory] : null;
  const panelKey = showSearch ? "search" : showMore ? "more" : activeCategory;

  return (
    <div
      className={[
        "capsule-dock",
        vertical ? "dock-v" : "dock-h",
        `edge-${edge}`,
        expanded ? "is-expanded" : "is-collapsed",
        stableTab ? "is-tab" : "",
        transitioning ? `is-${tabTransition}` : "",
        pulse ? "is-snap" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-pulse={pulse || undefined}
      role="region"
      aria-label={railAriaLabel(edge, status)}
    >
      <BootSplashHintSync />
      {!stableTab && (
        <CapsuleRail
          edge={edge}
          status={status}
          active={active}
          expanded={expanded}
          onSelect={onSelect}
          onCollapse={closePanel}
          onForm={() => { void openWorkbenchHome(); }}
          onTab={collapseToTab ?? undefined}
          onMore={openMore}
          moreOpen={showMore}
        />
      )}
      {panelKey && (
        <section
          key={panelKey}
          ref={attachPanel}
          className={`capsule-panel panel-${edge}${panelExiting ? " is-closing" : ""}`}
          aria-label={
            showSearch
              ? t("capsule.search.title")
              : showMore
                ? t("capsule.morePanelTitle")
                : `${CATEGORY_LABELS[activeCategory as CapsuleCategory]}面板`
          }
          /* 仅供样式层做容器查询（应用网格列数按面板实际宽度收敛）：
             data 值不参与任何业务判断，不落库、不经 IPC。 */
          data-panel={panelKey}
          /* 离场阶段只剩 160ms 的收合动画且 pointer-events:none：同步置 inert，
             键盘/读屏也不再进入一块已经不可交互、正在消失的面板。 */
          inert={panelExiting}
        >
          {/* 面板宽度 → CSS 变量（拖拽时只重渲染这个空组件，不重渲染面板内容） */}
          <PanelWidthStyle panelRef={panelRef} />
          {showMore || showSearch ? null : (
            <>
              {/* 专注状态徽标：无活动会话时返回 null，不占位、不新增轮询 */}
              <FocusCapsuleBadge className="capsule-focus-slot" showControls={activeCategory === "tasks"} />
              {/* 胶囊内的未保存草稿确认：全局确认条在 inert 的完整窗口里，面板内必须
                  有一份可见入口，否则拦截后的导航看起来像没反应。 */}
              <CapsuleLeaveGuard />
            </>
          )}
          {/* 统一的右上角关闭入口：所有面板与二级视图共用同一个收起动作
              （closePanel），不新增第二套关闭状态机；provider 只作用于面板子树。 */}
          <PanelCloseProvider
            onClose={() => {
              setMoreOpen(false);
              setSearchOpen(false);
              closePanel();
            }}
          >
            <PanelSearchProvider value={{ open: openSearch, active: showSearch }}>
              {showSearch ? (
                <CapsuleSearchLite onBack={exitSearch} />
              ) : showMore ? (
                <MorePanel slots={overflowSlots} onOpen={onOverflowPick} />
              ) : Panel ? (
                <Panel />
              ) : null}
            </PanelSearchProvider>
          </PanelCloseProvider>
          {/* 面板宽度拖拽手柄：只在展开态、且引擎已注入 resizePanel 时渲染
              （面板收起/离场时不留下可聚焦的死控件）。 */}
          {expanded && !panelExiting && <PanelResizeHandle edge={edge} />}
        </section>
      )}
      {(stableTab || transitioning) && (
        <EdgeTab
          edge={edge}
          tone={status.agentsLoaded ? status.agentTone : "unknown"}
          appear={
            tabTransition === "to-tab" ? "in" : tabTransition === "from-tab" ? "out" : "idle"
          }
        />
      )}
    </div>
  );
}
