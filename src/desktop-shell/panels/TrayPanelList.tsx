//! 托盘面板：保留快捷面板入口，新增真实系统项 + Task Dock 托盘项，
//! 以及「临时显示原生任务栏/托盘」预览与「切回原生任务栏（停用壳层）」两个兜底入口。

import { AppWindow } from "lucide-react";
import { useEffect, useState } from "react";
import {
  desktopShellRestoreNative,
  desktopShellSetNativePreview,
  desktopShellTogglePanel,
  desktopShellTrayAction,
  desktopShellTrayItems,
  type DesktopShellPanelName,
  type TrayItem,
  type TrayItemsSnapshot,
} from "../../lib/bridge";
import { ConfirmDialog } from "../../components/ui/Dialog";
import ShellIcon, { type ShellIconName } from "../shellIcons";

interface QuickEntry {
  panel: DesktopShellPanelName;
  icon: ShellIconName;
  label: string;
  tone: string;
}

const QUICK_ENTRIES: QuickEntry[] = [
  { panel: "weather", icon: "cloudSun", label: "天气", tone: "linear-gradient(135deg,#38bdf8,#2563eb)" },
  { panel: "bt", icon: "bluetooth", label: "蓝牙设备", tone: "linear-gradient(135deg,#3b82f6,#1d4ed8)" },
  { panel: "sysmon", icon: "disk", label: "系统资源", tone: "linear-gradient(135deg,#10b981,#047857)" },
  { panel: "quick", icon: "wifi", label: "网络与声音", tone: "linear-gradient(135deg,#6366f1,#4338ca)" },
  { panel: "cal", icon: "calendar", label: "日历通知", tone: "linear-gradient(135deg,#a855f7,#6d28d9)" },
  { panel: "menu", icon: "spark", label: "开始菜单", tone: "linear-gradient(135deg,#f97316,#ea580c)" },
];

const SYSTEM_TONES: Record<string, string> = {
  task_view: "linear-gradient(135deg,#0ea5e9,#0369a1)",
  show_desktop: "linear-gradient(135deg,#64748b,#334155)",
  open_wifi_settings: "linear-gradient(135deg,#06b6d4,#0e7490)",
  open_bluetooth_settings: "linear-gradient(135deg,#3b82f6,#1d4ed8)",
  open_sound_settings: "linear-gradient(135deg,#8b5cf6,#6d28d9)",
  open_display_settings: "linear-gradient(135deg,#f59e0b,#b45309)",
  open_personalization_settings: "linear-gradient(135deg,#ec4899,#be185d)",
  lock: "linear-gradient(135deg,#64748b,#1e293b)",
  sleep: "linear-gradient(135deg,#6366f1,#312e81)",
};

const TASKDOCK_TONES: Record<string, string> = {
  taskdock_workspace: "linear-gradient(135deg,#f97316,#ea580c)",
  taskdock_quit: "linear-gradient(135deg,#ef4444,#991b1b)",
};

type TrayReadState =
  | { status: "loading" }
  | { status: "ready"; snapshot: TrayItemsSnapshot }
  | { status: "failed"; message: string };

// The flyout reports its natural dimensions to Rust. Do not base this cap on
// its own changing viewport height, which would feed back into that measurement.
function trayPanelMaxHeight(): number {
  const monitorHeight = typeof window === "undefined" ? 0 : window.screen.height;
  return monitorHeight > 0 && Number.isFinite(monitorHeight)
    ? Math.min(520, Math.max(180, monitorHeight - 112))
    : 520;
}

export default function TrayPanelList() {
  const [read, setRead] = useState<TrayReadState>({ status: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 确认统一走异步 ConfirmDialog：原生 window.confirm 会阻塞 WebView 渲染线程。
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    danger?: boolean;
    run: () => void;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    void desktopShellTrayItems()
      .then((list) => {
        if (alive) {
          // Older backends lack coverage and safe identity. Keep fixed actions only.
          const snapshot: TrayItemsSnapshot = Array.isArray(list)
            ? { items: list.filter((item) => item.group !== "explorer"), visible: "unavailable", overflow: "unavailable" }
            : list;
          setRead({ status: "ready", snapshot });
        }
      })
      .catch((cause) => {
        if (alive) {
          setRead({ status: "failed", message: String(cause) });
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  const executeItem = async (item: TrayItem) => {
    if (busy) return;
    setBusy(item.id);
    setError(null);
    try {
      await desktopShellTrayAction(item.id);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(null);
    }
  };

  const runItem = async (item: TrayItem) => {
    if (busy) return;
    if (item.confirm) {
      setPendingConfirm({
        title: `确定要执行「${item.label}」吗？`,
        run: () => void executeItem(item),
      });
      return;
    }
    await executeItem(item);
  };

  const previewNative = async () => {
    if (busy) return;
    setBusy("native-preview");
    setError(null);
    try {
      await desktopShellSetNativePreview(true);
    } catch (cause) {
      setError(String(cause));
      setBusy(null);
    }
  };

  const executeRestoreNative = async () => {
    if (busy) return;
    setBusy("restore-native");
    setError(null);
    try {
      await desktopShellRestoreNative();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(null);
    }
  };

  const restoreNative = async () => {
    if (busy) return;
    setPendingConfirm({
      title: "停用桌面壳层并切回 Windows 原生任务栏？",
      danger: true,
      run: () => void executeRestoreNative(),
    });
  };

  const items = read.status === "ready" ? read.snapshot.items : [];
  const coverage = read.status === "ready" ? read.snapshot : null;
  const complete = coverage?.visible === "read" && coverage?.overflow === "read";
  const unavailable = coverage?.visible === "unavailable" && coverage?.overflow === "unavailable";
  const systemItems = items.filter((item) => item.group === "system");
  const explorerItems = items.filter((item) => item.group === "explorer");
  const taskdockItems = items.filter((item) => item.group === "taskdock");
  const totalCount = systemItems.length + explorerItems.length + taskdockItems.length;

  const renderItems = (
    list: TrayItem[],
    tones: Record<string, string>,
    fallbackTone = "linear-gradient(135deg,#64748b,#334155)",
  ) => (
    <div className="ds-hidden-grid">
      {list.map((item) => (
        <button
          key={item.id}
          type="button"
          className="ds-hidden-item"
          data-tip={item.label}
          disabled={busy !== null}
          onClick={() => void runItem(item)}
        >
          <span className="ds-hi" style={{ background: tones[item.id] ?? fallbackTone }}>
            <ShellIcon name={item.icon as ShellIconName} size={17} />
          </span>
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );

  const countLabel = read.status === "ready"
    ? `已读取 ${totalCount} 项${complete ? " · 含 Windows 托盘" : " · Windows 托盘未完整读取"}`
    : read.status === "failed" ? "读取失败" : "读取中…";

  return (
    <section className="ds-panel ds-tray-panel" role="dialog" aria-label="托盘面板"
      style={{ maxHeight: trayPanelMaxHeight() }}>
      <header className="ds-tray-panel-head">
        <span>托盘面板</span>
        <span>{countLabel}</span>
      </header>

      <div className="ds-tray-panel-body" aria-busy={read.status === "loading"}>
        {read.status === "loading" ? (
          <div className="ds-tray-read-status" role="status">正在读取托盘项…</div>
        ) : read.status === "failed" ? (
          <div className="ds-tray-read-status is-error" role="alert">
            托盘项读取失败 · {read.message}
          </div>
        ) : totalCount === 0 && complete ? (
          <div className="ds-tray-read-status" role="status">暂无托盘项</div>
        ) : (
          <>
            {explorerItems.length > 0 ? (
              <div className="ds-tray-group" role="group" aria-label="Windows 托盘">
                <div className="ds-tray-group-title">Windows 托盘 · {explorerItems.length}</div>
                <div className="ds-hidden-grid ds-tray-explorer-grid">
                  {explorerItems.map((item) => (
                    <button key={item.id} type="button" className="ds-hidden-item ds-tray-app-item"
                      aria-label={item.label} data-tip={item.label} disabled={busy !== null}
                      onClick={() => void runItem(item)}>
                      {/* UIA supplies the accessible name, not a verified executable/icon identity. */}
                      <span className="ds-tray-app-icon" aria-hidden="true">
                        <AppWindow size={20} strokeWidth={1.8} />
                      </span>
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : complete ? <div className="ds-tray-read-status">当前可读取来源无托盘图标</div> : null}
            {!complete ? (
              <div className="ds-tray-read-status" role="status">
                {unavailable ? "Windows 托盘暂不可读取" : "仅显示已读取的 Windows 托盘项"} · 可临时预览原生任务栏查看全部图标。
              </div>
            ) : null}
          </>
        )}
        <hr className="ds-tray-application-divider" aria-label="托盘应用与快捷功能分隔线" />
        <div className="ds-tray-group">
          <div className="ds-tray-group-title">快捷面板</div>
          <div className="ds-hidden-grid">
            {QUICK_ENTRIES.map((entry) => (
              <button
                key={entry.panel}
                type="button"
                className="ds-hidden-item"
                onClick={() => void desktopShellTogglePanel(entry.panel).catch(() => {})}
              >
                <span className="ds-hi" style={{ background: entry.tone }}>
                  <ShellIcon name={entry.icon} size={17} />
                </span>
                <span>{entry.label}</span>
              </button>
            ))}
          </div>
        </div>

        {systemItems.length > 0 ? (
          <div className="ds-tray-group">
            <div className="ds-tray-group-title">系统项</div>
            {renderItems(systemItems, SYSTEM_TONES)}
          </div>
        ) : null}
        {taskdockItems.length > 0 ? (
          <div className="ds-tray-group">
            <div className="ds-tray-group-title">Task Dock</div>
            {renderItems(taskdockItems, TASKDOCK_TONES)}
          </div>
        ) : null}
        {error ? <div className="ds-panel-error" role="alert">{error}</div> : null}
      </div>

      <footer className="ds-tray-panel-foot">
        <div className="ds-tray-backup-actions">
          <button type="button" className="ds-tray-backup-btn" disabled={busy !== null}
            aria-label="临时显示原生任务栏与托盘" title="临时显示原生任务栏与托盘" onClick={() => void previewNative()}>
            <ShellIcon name="windows" size={15} />
            <span>临时预览原生任务栏</span>
          </button>
          <button type="button" className="ds-tray-backup-btn is-danger" disabled={busy !== null}
            aria-label="切回原生任务栏（停用壳层）" title="切回原生任务栏（停用壳层）" onClick={() => void restoreNative()}>
            <ShellIcon name="power" size={15} />
            <span>切回并停用壳层</span>
          </button>
        </div>
        <div className="ds-tray-foot-note">
          仅镜像当前可读取的 Windows 托盘项；临时预览返回后恢复三岛。
        </div>
      </footer>
      <ConfirmDialog
        open={pendingConfirm !== null}
        title={pendingConfirm?.title ?? ""}
        danger={pendingConfirm?.danger}
        onCancel={() => setPendingConfirm(null)}
        onConfirm={() => {
          const run = pendingConfirm?.run;
          setPendingConfirm(null);
          run?.();
        }}
      />
    </section>
  );
}