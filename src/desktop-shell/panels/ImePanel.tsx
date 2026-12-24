//! 输入法独立面板：读取真实前台输入法与系统已安装键盘布局，点击切换前台窗口输入法。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellImeState,
  desktopShellSetImeConversion,
  desktopShellSetImeLayout,
  desktopShellSystemAction,
  type DesktopShellImeConversionToggle,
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
  const [busyMode, setBusyMode] = useState<DesktopShellImeConversionToggle | null>(null);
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

  const conversion = state?.conversion ?? null;
  const candidates = state?.candidates ?? null;

  const toggleMode = (toggle: DesktopShellImeConversionToggle) => {
    if (!conversion?.available || busyMode) return;
    setError(null);
    setBusyMode(toggle);
    void desktopShellSetImeConversion(toggle)
      .then((next) => {
        if (!aliveRef.current) return;
        setState((prev) => (prev ? { ...prev, conversion: next } : prev));
      })
      .catch((cause) => {
        if (aliveRef.current) setError(String(cause));
      })
      .finally(() => {
        if (aliveRef.current) setBusyMode(null);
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
          <b data-tip={currentName}>{currentName}</b>
          <small>{statusText}</small>
        </span>
        <span className="ds-ime-badge" aria-hidden="true">{currentShort}</span>
      </header>

      {conversion ? (
        <>
          <div className="ds-ime-sec">
            <span>输入模式</span>
            <span>{conversion.available ? "当前前台窗口" : "不可用"}</span>
          </div>
          <div
            className="ds-ime-modes"
            role="group"
            aria-label="输入模式"
            data-testid="ds-ime-modes"
          >
            <button
              type="button"
              className={`ds-ime-mode${conversion.chinese ? " is-on" : ""}`}
              data-testid="ds-ime-mode-chinese"
              aria-pressed={conversion.chinese}
              disabled={!conversion.available || busyMode !== null}
              title={conversion.chinese ? "切换到英文输入" : "切换到中文输入"}
              onClick={() => toggleMode("chinese")}
            >
              <b>{conversion.chinese ? "中" : "英"}</b>
              <small>{conversion.chinese ? "中文输入" : "英文输入"}</small>
            </button>
            <button
              type="button"
              className={`ds-ime-mode${conversion.fullshape ? " is-on" : ""}`}
              data-testid="ds-ime-mode-fullshape"
              aria-pressed={conversion.fullshape}
              disabled={!conversion.available || busyMode !== null}
              title={conversion.fullshape ? "切换到半角" : "切换到全角"}
              onClick={() => toggleMode("fullshape")}
            >
              <b>{conversion.fullshape ? "全角" : "半角"}</b>
              <small>{conversion.fullshape ? "全角字符" : "半角字符"}</small>
            </button>
            <button
              type="button"
              className={`ds-ime-mode${conversion.symbol ? " is-on" : ""}`}
              data-testid="ds-ime-mode-symbol"
              aria-pressed={conversion.symbol}
              disabled={!conversion.available || busyMode !== null}
              title={conversion.symbol ? "切换到英文标点" : "切换到中文标点"}
              onClick={() => toggleMode("symbol")}
            >
              <b>{conversion.symbol ? "中文标点" : "英文标点"}</b>
              <small>{conversion.symbol ? "，。！？" : ",.!?"}</small>
            </button>
          </div>
          {!conversion.available && conversion.message ? (
            <div className="ds-ime-mode-note" data-testid="ds-ime-mode-note">
              {conversion.message}
            </div>
          ) : null}
        </>
      ) : null}

      {candidates ? (
        <>
          <div className="ds-ime-sec">
            <span>候选词</span>
            <span>
              {candidates.available
                ? `实时读取 · ${candidates.candidates.length} 项`
                : "未提供候选列表"}
            </span>
          </div>
          {candidates.available ? (
            <div className="ds-ime-candidates" data-testid="ds-ime-candidates">
              {candidates.composition ? (
                <div className="ds-ime-pre" data-testid="ds-ime-composition">
                  {candidates.composition}
                </div>
              ) : null}
              <div className="ds-ime-cand">
                {candidates.candidates.map((word, index) => (
                  <span
                    key={`${index}-${word}`}
                    className={index === candidates.selected_index ? "on" : ""}
                  >
                    {index + 1} {word}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div
              className="ds-ime-mode-note"
              data-testid="ds-ime-candidates"
              data-available="false"
            >
              {candidates.message || "当前输入法未提供候选词列表"}
            </div>
          )}
        </>
      ) : null}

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
                  <b data-tip={layout.name}>{layout.name}</b>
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