//! 输入法独立面板：读取真实前台输入法与系统已安装键盘布局，点击切换前台窗口输入法。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellImeState,
  desktopShellSetImeLayout,
  desktopShellSystemAction,
  type DesktopShellImeLayout,
  type DesktopShellImeState,
} from "../../lib/bridge";
import ShellIcon from "../shellIcons";

const REFRESH_MS = 2000;
const CONFIRM_DELAY_MS = 320;

export default function ImePanel() {
  const [state, setState] = useState<DesktopShellImeState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyHkl, setBusyHkl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const aliveRef = useRef(true);
  const busyRef = useRef(false);
  const confirmTimerRef = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await desktopShellImeState();
      if (!aliveRef.current) return;
      setState(next);
      setError(null);
    } catch (cause) {
      if (aliveRef.current) setError(String(cause));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    void refresh();
    const timer = window.setInterval(() => {
      // 切换请求在途时不覆盖乐观高亮，由确认定时器回读系统状态。
      if (!busyRef.current) void refresh();
    }, REFRESH_MS);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
    };
  }, [refresh]);

  const choose = (layout: DesktopShellImeLayout) => {
    if (busyHkl || layout.active) return;
    setError(null);
    busyRef.current = true;
    setBusyHkl(layout.hkl);
    void desktopShellSetImeLayout(layout.hkl)
      .then(() => {
        if (!aliveRef.current) return;
        // 切换请求由 Windows 异步处理：先乐观更新高亮，再短暂回读系统状态确认。
        setState((prev) =>
          prev
            ? {
                ...prev,
                current_hkl: layout.hkl,
                current_name: layout.name,
                current_short: layout.short,
                layouts: prev.layouts.map((item) => ({ ...item, active: item.hkl === layout.hkl })),
              }
            : prev,
        );
        if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = window.setTimeout(() => {
          confirmTimerRef.current = null;
          void refresh();
        }, CONFIRM_DELAY_MS);
      })
      .catch((cause) => {
        if (aliveRef.current) setError(String(cause));
      })
      .finally(() => {
        busyRef.current = false;
        if (aliveRef.current) setBusyHkl(null);
      });
  };

  const layouts = state?.layouts ?? [];
  const currentName = state?.current_name || "当前输入法";
  const currentShort = state?.current_short || "文";
  const statusText = state?.available
    ? `已安装 ${layouts.length} 个输入法 · 当前前台窗口`
    : "系统输入法状态不可用";

  const openLanguageSettings = () => {
    void desktopShellSystemAction("open_language_settings").catch((cause) => {
      if (aliveRef.current) setError(String(cause));
    });
  };

  return (
    <section className="ds-panel ds-ime-panel" role="dialog" aria-label="输入法">
      <header className="ds-ime-head">
        <span className="ds-ime-head-ic" aria-hidden="true">
          <ShellIcon name="keyboard" size={18} />
        </span>
        <span className="ds-ime-head-txt">
          <b title={currentName}>{currentName}</b>
          <small>{statusText}</small>
        </span>
        <span className="ds-ime-badge" aria-hidden="true">{currentShort}</span>
      </header>

      {loading && !state ? (
        <div className="ds-panel-empty">正在读取系统输入法…</div>
      ) : layouts.length > 0 ? (
        <>
          <div className="ds-ime-sec">
            <span>已安装的输入法</span>
            <span>{layouts.length}</span>
          </div>
          <div className="ds-ime-list" role="group" aria-label="已安装的输入法">
            {layouts.map((layout) => (
              <button
                key={layout.hkl}
                type="button"
                className={`ds-ime-row${layout.active ? " is-active" : ""}`}
                aria-label={layout.name}
                aria-pressed={layout.active}
                disabled={busyHkl !== null && busyHkl !== layout.hkl}
                onClick={() => choose(layout)}
              >
                <span className="ds-ime-glyph" aria-hidden="true">{layout.short}</span>
                <span className="ds-ime-info">
                  <b title={layout.name}>{layout.name}</b>
                  <small>
                    {layout.active ? "当前输入法" : busyHkl === layout.hkl ? "正在切换…" : "点击切换到前台应用"}
                  </small>
                </span>
                <span className="ds-ime-pill">{layout.active ? "当前" : "切换"}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="ds-panel-empty">{state?.message || "未读取到系统已安装的输入法"}</div>
      )}

      {error ? <div className="ds-panel-error" role="alert">{error}</div> : null}

      <footer className="ds-ime-foot">
        <span className="ds-ime-hint">点击输入法切换当前前台窗口，Win + Space 可循环切换</span>
        <button type="button" className="ds-ime-link" onClick={openLanguageSettings}>
          语言与区域设置
        </button>
      </footer>
    </section>
  );
}