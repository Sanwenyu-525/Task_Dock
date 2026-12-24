//! 托盘面板：保留快捷面板入口，新增真实系统项 + Task Dock 托盘项，
//! 以及「临时显示原生任务栏/托盘」预览与「切回原生任务栏（停用壳层）」两个兜底入口。

import { useEffect, useState } from "react";
import {
  desktopShellRestoreNative,
  desktopShellSetNativePreview,
  desktopShellTogglePanel,
  desktopShellTrayAction,
  desktopShellTrayItems,
  type DesktopShellPanelName,
  type TrayItem,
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

export default function TrayPanelList() {
  const [items, setItems] = useState<TrayItem[]>([]);
  const [loaded, setLoaded] = useState(false);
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
          setItems(list);
          setLoaded(true);
        }
      })
      .catch((cause) => {
        if (alive) {
          setError(String(cause));
          setLoaded(true);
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

  const systemItems = items.filter((item) => item.group === "system");
  const explorerItems = items.filter((item) => item.group === "explorer");
  const taskdockItems = items.filter((item) => item.group === "taskdock");
  const totalCount = systemItems.length + explorerItems.length + taskdockItems.length;

  const renderItems = (
    list: TrayItem[],
    tones: Record<string, string>,
    fallbackTone = "linear-gradient(135deg,#64748b,#334155)",
    gridClass = "ds-hidden-grid",
  ) => (
    <div className={gridClass}>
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

  return (
    <section className="ds-panel ds-tray-panel" role="dialog" aria-label="托盘面板">
      <div className="ds-tray-panel-head">
        <span>托盘面板</span>
        <span>共 {totalCount} 项 · 含 Windows 托盘</span>
      </div>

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

      <div className="ds-tray-group-title">系统项</div>
      {systemItems.length > 0 ? (
        renderItems(systemItems, SYSTEM_TONES)
      ) : (
        <div className="ds-panel-empty">{loaded ? "暂无系统项" : "正在读取系统项…"}</div>
      )}

      <div className="ds-tray-group-title">
        Windows 托盘{explorerItems.length > 0 ? ` · ${explorerItems.length}` : ""}
      </div>
      {explorerItems.length > 0 ? (
        renderItems(
          explorerItems,
          {},
          "linear-gradient(135deg,#8b5cf6,#4338ca)",
          "ds-hidden-grid ds-tray-explorer-grid",
        )
      ) : (
        <div className="ds-panel-empty">
          {loaded ? "未发现 Windows 托盘图标" : "正在读取 Windows 托盘…"}
        </div>
      )}

      <div className="ds-tray-group-title">Task Dock</div>
      {taskdockItems.length > 0 ? (
        renderItems(taskdockItems, TASKDOCK_TONES)
      ) : (
        <div className="ds-panel-empty">{loaded ? "暂无 Task Dock 托盘项" : "正在读取 Task Dock 托盘项…"}</div>
      )}

      <div className="ds-tray-backup-actions">
        <button type="button" className="ds-tray-backup-btn" disabled={busy !== null} onClick={() => void previewNative()}>
          <ShellIcon name="windows" size={15} />
          <span>临时显示原生任务栏与托盘</span>
        </button>
        <button type="button" className="ds-tray-backup-btn is-danger" disabled={busy !== null} onClick={() => void restoreNative()}>
          <ShellIcon name="power" size={15} />
          <span>切回原生任务栏（停用壳层）</span>
        </button>
      </div>
      <div className="ds-panel-note">
        Windows 托盘项来自原生任务栏（含隐藏图标），点击由系统托盘执行；临时预览只切换显示，返回后恢复三岛任务栏。
      </div>
      {error ? <div className="ds-panel-error" role="alert">{error}</div> : null}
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