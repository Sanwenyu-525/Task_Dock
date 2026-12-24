// 完整面板（工作台窗口）标题栏的「收为胶囊」入口。
//
// 背景（2026-12-15 用户反馈「完整面板少了一个变成胶囊的按钮，放在标题栏」）：
// 胶囊 → 完整面板方向一直有明确入口（胶囊轨道的「打开完整工作台」），反方向却
// 只有窗口控制簇里一枚 13px 的 `PanelRight` 图标——它和顶栏「右栏」按钮同一枚
// 图标、没有文字、还夹在「最小化」左边，用户完全认不出「它能把整个工作台收成
// 胶囊」，在完整面板里等于没有这个按钮。现在入口提到标题栏，窗口控制簇回归纯
// 窗口命令。
//
// 视觉（2026-12-15 第二轮用户反馈）：不要文字、不要描边底色，与旁边的主题/置顶
// 等图标按钮同语言（透明 30px 方块 + 悬停底 + tooltip），可访问名与 tooltip 承载
// 语义；图标换成**横向胶囊**（两端半圆的圆角条 + 中缝），不再用 lucide `Pill`
// 那种斜放的药丸——那个形状在 16px 下读不出「胶囊」。
//
// 交互契约：
// - 点击 = `show_capsule`（后端允许 main / workspace 窗口调用）→ 主窗落位成
//   屏幕边缘的胶囊 → 成功后本窗口 `minimize()` 让位；不关闭窗口，正文与编辑态
//   都留着，用户随时从任务栏 / 托盘 / 胶囊自身还原回来；
// - 常驻显示：收为胶囊是窗口形态动作，和「有没有选中项目」「当前在哪条路由」无关，
//   所以不进 `wb-topbar-mode` 那个只在选中项目时出现的分组；
// - 在途禁用 + 同一 tick 去重（按钮 disabled 生效前第二次 click 已经进来）；
// - 失败保留真实原因：tooltip 与 toast 都带后端原文，按钮恢复可点，不静默吞掉；
// - 非 Tauri 环境（jsdom / 浏览器预览）没有窗口 API：按钮仍可聚焦、名称清晰，
//   只发胶囊请求、不最小化，不抛错、不阻断渲染。
import { useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useLocale } from "../hooks/useLocale";
import { showCapsule } from "../lib/bridge";
import { logEvent } from "../lib/diagnostics";
import { errorMessage } from "../lib/errors";
import { useUiStore } from "../store/useUiStore";

/**
 * 横向胶囊图标：两端半圆的圆角条 + 一道中缝。
 *
 * 为什么自绘而不是 lucide：`Pill` 是斜放药丸、`PillBottle` 是药瓶，都不像应用里
 * 那条贴在屏幕边缘的横胶囊；这枚形状与胶囊停靠态（横向长圆角条）同构。
 */
function CapsuleIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1" y="4" width="14" height="8" rx="4" />
      <path d="M8 4v8" />
    </svg>
  );
}

/** 只声明本组件真正用到的窗口方法，便于单测注入替身。 */
export interface WorkbenchCapsuleWindow {
  minimize?: () => Promise<void>;
  /** 窗口 label（诊断用）；旧替身/非 Tauri 环境可缺省。 */
  label?: () => string;
}

function currentWorkbenchWindow(): WorkbenchCapsuleWindow | null {
  try {
    return getCurrentWindow() as unknown as WorkbenchCapsuleWindow;
  } catch {
    // 浏览器预览/单测：@tauri-apps/api 会抛「不在 Tauri 环境」。
    return null;
  }
}

export default function WorkbenchCapsuleButton({
  window: injected,
  onDock,
}: {
  /** 测试注入点；不传时取当前 WebView 窗口。 */
  window?: WorkbenchCapsuleWindow | null;
  /** 测试注入点；默认走 `show_capsule`。 */
  onDock?: () => Promise<void>;
}) {
  const { t } = useLocale();
  const win = useMemo<WorkbenchCapsuleWindow | null>(
    () => (injected !== undefined ? injected : currentWorkbenchWindow()),
    [injected],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const label = t("workbench.capsuleDock");
  const tip = busy
    ? t("workbench.capsuleDockBusy")
    : error
      ? t("workbench.capsuleDockFailed", { message: error })
      : t("workbench.capsuleDockHint");

  const windowId = (() => {
    try {
      return win?.label?.() ?? "unknown";
    } catch {
      return "unknown";
    }
  })();

  const dock = () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    logEvent({
      level: "INFO",
      module: "workbench",
      action: "dock-capsule",
      event: "requested",
      window_id: windowId,
    });
    const request = onDock ?? (() => showCapsule());
    void request()
      .then(() => {
        logEvent({
          level: "INFO",
          module: "workbench",
          action: "dock-capsule",
          event: "request-accepted",
          status: "success",
          window_id: windowId,
        });
        // 让位：胶囊在主窗贴边后，工作台最小化而不是关闭（用户随时可还原）。
        void win?.minimize?.().catch(() => {});
      })
      .catch((cause) => {
        const message = errorMessage(cause);
        setError(message);
        logEvent({
          level: "ERROR",
          module: "workbench",
          action: "dock-capsule",
          event: "failed",
          status: "failed",
          window_id: windowId,
          message,
        });
        // 标题栏按钮只有 tooltip 承载原因，鼠标移开就看不到了：同时给一条 toast。
        useUiStore
          .getState()
          .showToast(t("workbench.capsuleDockFailed", { message }), { kind: "error" });
      })
      .finally(() => {
        busyRef.current = false;
        setBusy(false);
      });
  };

  return (
    // 与主题 / 预设 / 置顶同一枚图标按钮语言：透明 30px 方块、悬停才有底、无描边，
    // 语义全交给 aria-label 与 tooltip（用户明确要求去掉文字与背景）。
    <button
      type="button"
      className="wb-icon-btn wb-capsule-btn"
      aria-label={label}
      aria-busy={busy || undefined}
      data-tip={tip}
      data-tauri-drag-region="false"
      disabled={busy}
      onClick={dock}
    >
      <CapsuleIcon />
    </button>
  );
}