//! 工作台一级模块「浏览器」页面：标签栏、工具栏、起始页、下载侧栏与原生子 WebView 编排。
//!
//! 原生子 WebView 始终位于主 WebView 之上，因此本页面负责：
//! - 用占位元素测量内容区矩形（CSS px = 逻辑像素），经 `browser_set_bounds` 同步；
//! - 页面不可见（切到其他模块 / 隐藏）或任一全局弹层打开时隐藏全部子 WebView；
//! - 恢复可见且无弹层时显示活动标签并重新同步边界；
//! - 首次可见时加载会话（不提前创建 WebView），卸载/隐藏时立即落库会话。

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Info, RotateCw, X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { useWorkbenchPageActive } from "../../lib/windowHost";
import { overlayStack, subscribeOverlayStack } from "../../lib/overlayStack";
import { subscribeBrowserEvents, type BrowserBounds } from "../../lib/browser";
import {
  consumeEmbeddedBrowserOpen,
  subscribeEmbeddedBrowserOpen,
} from "../../services/embeddedBrowserOpen";
import { useNavigationStore } from "../../store/useNavigationStore";
import {
  flushBrowserSession,
  useBrowserStore,
} from "./browserStore";
import { domEventToShortcut } from "./browserShortcuts";
import BrowserTabStrip from "./BrowserTabStrip";
import BrowserToolbar from "./BrowserToolbar";
import BrowserFindBar from "./BrowserFindBar";
import BrowserNewTab from "./BrowserNewTab";
import BrowserDownloadsPanel from "./BrowserDownloadsPanel";
import "./browser.css";

function getOverlayCount(): number {
  return overlayStack().length;
}

export default function BrowserPanel() {
  const { t } = useLocale();
  const pageActive = useWorkbenchPageActive();
  const visible = pageActive !== false;
  const initialized = useBrowserStore((s) => s.initialized);
  const tabs = useBrowserStore((s) => s.tabs);
  const activeId = useBrowserStore((s) => s.activeId);
  const resyncToken = useBrowserStore((s) => s.resyncToken);
  const notice = useBrowserStore((s) => s.notice);
  const findOpen = useBrowserStore((s) => s.findOpen);
  const overlayCount = useSyncExternalStore(
    subscribeOverlayStack,
    getOverlayCount,
    getOverlayCount,
  );

  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [bounds, setBounds] = useState<BrowserBounds | null>(null);
  const boundsRef = useRef<BrowserBounds | null>(null);
  boundsRef.current = bounds;
  const viewportRef = useRef<HTMLDivElement>(null);

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null;
  const activeHasWebview = activeTab?.hasWebview === true;
  const boundsReady = bounds !== null;

  // 首次可见才加载会话（不在应用启动时读取或预建 WebView）。
  useEffect(() => {
    if (visible) void useBrowserStore.getState().init();
  }, [visible]);

  // 网址库（收藏/分组）按需读取：会话就绪后取一次，供收藏星标与书签菜单使用。
  useEffect(() => {
    if (!initialized) return;
    const nav = useNavigationStore.getState();
    void nav.loadTargets();
    void nav.loadBrowserGroups();
  }, [initialized]);

  // 其他模块（如「应用与网址」）请求在内嵌浏览器打开网址：会话就绪后消费一次。
  useEffect(() => {
    if (!visible || !initialized) return;
    const consume = () => {
      const request = consumeEmbeddedBrowserOpen();
      if (request) useBrowserStore.getState().openRequestedTab(request.url);
    };
    consume();
    return subscribeEmbeddedBrowserOpen(consume);
  }, [visible, initialized]);

  // 后端事件：标签状态、新窗口请求转应用内标签、下载记录变化。
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void subscribeBrowserEvents({
      onTabUpdated: (payload) => useBrowserStore.getState().applyTabUpdated(payload),
      onNewTabRequested: (payload) => useBrowserStore.getState().openRequestedTab(payload.url),
      onDownloadsChanged: (records) => useBrowserStore.getState().setDownloads(records),
      onHistoryChanged: (entries) => useBrowserStore.getState().setHistory(entries),
      onPageBlank: (payload) => useBrowserStore.getState().applyPageBlank(payload),
      // 子 WebView 聚焦时的浏览器快捷键：与宿主 keydown 共用 handleShortcut。
      onShortcutRequested: (payload) => useBrowserStore.getState().handleShortcut(payload),
      // 页面内右键菜单动作（v23）：交给 store 复用快捷键/新标签/受控剪贴板路径。
      onContextMenuAction: (payload) => {
        void useBrowserStore.getState().handleContextMenuAction(payload);
      },
      // 被 Google 官方拦截的账号登录导航：后端已交给系统浏览器打开，这里提示用户。
      onExternalOpen: (payload) => useBrowserStore.getState().applyExternalOpen(payload),
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // 宿主侧浏览器快捷键（焦点在工具栏/标签栏/空白起始页时）：映射规则与 Rust 子 WebView
  // 拦截一致（见 browserShortcuts.ts），统一交给 store.handleShortcut 分发；弹层打开时不抢键。
  useEffect(() => {
    if (!visible || overlayCount > 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const request = domEventToShortcut(event);
      if (!request) return;
      const activeId = useBrowserStore.getState().activeId;
      if (!activeId) return;
      event.preventDefault();
      event.stopPropagation();
      useBrowserStore.getState().handleShortcut({ ...request, tabId: activeId });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [visible, overlayCount]);

  // 离开页面时立即落库会话；卸载时额外隐藏原生视图。
  useEffect(() => {
    if (!visible) void flushBrowserSession();
  }, [visible]);
  useEffect(() => {
    const onPageHide = () => {
      void flushBrowserSession();
      // 整页重载/关闭时 React 卸载清理不会执行：立即让 Rust 隐藏原生子 WebView，
      // 否则旧子 WebView 会继续盖在重载后的启动占位上（Rust 侧工作台 page-load 另有兜底回收）。
      void useBrowserStore.getState().hideNative();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      void useBrowserStore.getState().hideNative();
      void flushBrowserSession();
    };
  }, []);

  // 测量内容区占位矩形（ResizeObserver + 窗口变化，rAF 节流）。
  useEffect(() => {
    if (!visible) return;
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const next: BrowserBounds = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.floor(rect.width),
        height: Math.floor(rect.height),
      };
      if (next.width <= 0 || next.height <= 0) return;
      setBounds((prev) =>
        prev &&
        prev.x === next.x &&
        prev.y === next.y &&
        prev.width === next.width &&
        prev.height === next.height
          ? prev
          : next,
      );
    };
    measure();
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    observer?.observe(el);
    window.addEventListener("resize", schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [visible, downloadsOpen]);

  // 原生视图显隐与活动标签同步：不可见/有弹层/无尺寸 → 全部隐藏。
  useEffect(() => {
    if (!initialized) return;
    const current = boundsRef.current;
    if (!visible || overlayCount > 0 || !current) {
      // 离开浏览器模块（含窗口不可见）时连活动标签一并挂起释放内存；
      // 仅弹层遮挡或尚未量到尺寸时只隐藏不挂起，避免地址建议/书签菜单反复开关触发挂起-恢复抖动。
      void useBrowserStore.getState().hideNative(!visible);
      return;
    }
    const hostFieldFocused =
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement.closest(".browser-address-form, .browser-newtab-search") !== null;
    void useBrowserStore
      .getState()
      .ensureActiveNative(current, { preserveHostFocus: hostFieldFocused });
    // bounds 只读取最新值；尺寸变化由下方独立 effect 同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialized, visible, overlayCount, activeId, activeHasWebview, resyncToken, boundsReady]);

  // 恢复会话后的后台预热：把活动标签之外的已恢复站点标签按「由近到远」预建隐藏子 WebView，
  // 首次切过去只需激活/恢复，不再等 WebView2 冷创建（实测 0.7–1.3s/个）。
  // 离开模块、被弹层遮挡或尺寸未就绪时停止，避免后台继续创建或留下无人使用的隐藏视图。
  useEffect(() => {
    if (!initialized || !visible || overlayCount > 0 || !boundsReady) return;
    const current = boundsRef.current;
    if (!current) return;
    void useBrowserStore.getState().prewarmRestoredTabs(current);
    return () => {
      useBrowserStore.getState().stopPrewarm();
    };
  }, [initialized, visible, overlayCount, boundsReady]);

  // 内容区尺寸/位置变化：仅同步活动标签的子 WebView 边界。
  useEffect(() => {
    if (!initialized || !visible || overlayCount > 0 || !bounds) return;
    void useBrowserStore.getState().setActiveBounds(bounds);
  }, [bounds, initialized, visible, overlayCount, activeId, activeHasWebview]);

  return (
    <div className="browser-panel" data-browser-panel>
      <BrowserTabStrip />
      <BrowserToolbar
        downloadsOpen={downloadsOpen}
        onToggleDownloads={() => {
          setDownloadsOpen((open) => {
            const next = !open;
            if (next) void useBrowserStore.getState().refreshDownloads();
            return next;
          });
        }}
      />
      {/* 页面内查找条（v17）：正常文档流的行，显示时内容区高度变小 → 子 WebView 边界自动收缩 */}
      {findOpen && activeHasWebview && <BrowserFindBar />}
      {activeTab?.url && activeTab.blank && (
        <div className="browser-blank-hint" role="status">
          <Info size={14} className="browser-blank-hint-icon" aria-hidden="true" />
          <span className="browser-blank-hint-text">{t("browser.blankPageHint")}</span>
          <button
            type="button"
            className="browser-blank-hint-reload"
            onClick={() => void useBrowserStore.getState().reload()}
          >
            <RotateCw size={12} aria-hidden="true" />
            <span>{t("browser.blankPageReload")}</span>
          </button>
          <button
            type="button"
            className="browser-blank-hint-close"
            aria-label={t("browser.dismiss")}
            title={t("browser.dismiss")}
            onClick={() => useBrowserStore.getState().dismissBlank(activeTab.id)}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}
      {notice && (
        <div className="browser-notice" role="alert">
          <span className="browser-notice-text">{notice}</span>
          <button
            type="button"
            className="browser-notice-close"
            aria-label={t("browser.dismiss")}
            title={t("browser.dismiss")}
            onClick={() => useBrowserStore.getState().setNotice(null)}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}
      <div className="browser-body">
        <div className="browser-viewport" ref={viewportRef}>
          {activeTab && !activeTab.url ? <BrowserNewTab key={activeTab.id} /> : null}
        </div>
        {downloadsOpen && <BrowserDownloadsPanel onClose={() => setDownloadsOpen(false)} />}
      </div>
    </div>
  );
}