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
import { X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { useWorkbenchPageActive } from "../../lib/windowHost";
import { overlayStack, subscribeOverlayStack } from "../../lib/overlayStack";
import { subscribeBrowserEvents, type BrowserBounds } from "../../lib/browser";
import {
  consumeEmbeddedBrowserOpen,
  subscribeEmbeddedBrowserOpen,
} from "../../lib/embeddedBrowserOpen";
import { useNavigationStore } from "../../store/useNavigationStore";
import {
  flushBrowserSession,
  useBrowserStore,
} from "./browserStore";
import BrowserTabStrip from "./BrowserTabStrip";
import BrowserToolbar from "./BrowserToolbar";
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

  // 离开页面时立即落库会话；卸载时额外隐藏原生视图。
  useEffect(() => {
    if (!visible) void flushBrowserSession();
  }, [visible]);
  useEffect(() => {
    const onPageHide = () => {
      void flushBrowserSession();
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
      void useBrowserStore.getState().hideNative();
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