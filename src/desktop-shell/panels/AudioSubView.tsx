//! 快速设置「声音输出」子页：展示真实 Core Audio 活动播放设备与默认输出，
//! 点击设备切换系统默认输出；不可用或为空时如实提示并提供系统设置入口。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellAudioState,
  desktopShellSetAudioOutput,
  type DesktopShellAudioState,
} from "../../lib/bridge";
import ShellIcon from "../shellIcons";
import { SubHeader } from "./QuickSubViews";

interface AudioSubViewProps {
  onBack: () => void;
  onSettings: () => void;
  errorText: string | null;
}

export default function AudioSubView({ onBack, onSettings, errorText }: AudioSubViewProps) {
  const [state, setState] = useState<DesktopShellAudioState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const aliveRef = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await desktopShellAudioState();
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
    return () => {
      aliveRef.current = false;
    };
  }, [refresh]);

  const choose = (id: string) => {
    if (busyId) return;
    setError(null);
    setBusyId(id);
    void desktopShellSetAudioOutput(id)
      .then((next) => {
        if (aliveRef.current) setState(next);
      })
      .catch((cause) => {
        if (aliveRef.current) setError(String(cause));
      })
      .finally(() => {
        if (aliveRef.current) setBusyId(null);
      });
  };

  const outputs = state?.outputs ?? [];
  const current = outputs.find((output) => output.is_default);
  const subtitle = loading && !state
    ? "正在读取系统输出设备…"
    : current
      ? `当前：${current.name}`
      : state?.available
        ? "选择默认播放设备"
        : "打开系统设置";
  const shownError = error ?? errorText;

  return (
    <div className="ds-qs-sub" aria-label="声音输出">
      <SubHeader title="声音输出" subtitle={subtitle} onBack={onBack} />
      <div className="ds-qs-subbody">
        {loading && !state ? (
          <div className="ds-panel-empty">正在读取系统声音输出设备…</div>
        ) : outputs.length > 0 ? (
          <>
            <div className="ds-qs-sec">
              <span>输出设备</span>
              <span>{outputs.length}</span>
            </div>
            <div className="ds-dev-list" role="group" aria-label="声音输出设备">
              {outputs.map((output) => (
                <button
                  key={output.id}
                  type="button"
                  className={`ds-dev-row ds-choice${output.is_default ? " is-active" : ""}`}
                  aria-label={output.name}
                  aria-pressed={output.is_default}
                  disabled={busyId !== null && busyId !== output.id}
                  onClick={() => choose(output.id)}
                >
                  <span className="ds-dev-ic">
                    <ShellIcon name="volume" size={18} />
                  </span>
                  <span className="ds-dev-info">
                    <b data-tip={output.name}>{output.name}</b>
                    <small>
                      {output.is_default
                        ? "当前默认输出"
                        : busyId === output.id
                          ? "正在切换…"
                          : "点击切换默认输出"}
                    </small>
                  </span>
                  {output.is_default ? (
                    <span className="ds-choice-check" aria-hidden="true" />
                  ) : (
                    <span className="ds-choice-hint">
                      {busyId === output.id ? "切换中…" : "切换"}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </>
        ) : (
          <div className="ds-panel-empty ds-bt-empty">
            <strong>未发现可用的声音输出设备</strong>
            <span>
              {state?.message ||
                "请确认扬声器或耳机已连接并在 Windows 声音设置中启用，然后刷新。"}
            </span>
          </div>
        )}
      </div>
      <footer className="ds-qs-subfoot">
        <button type="button" className="ds-qs-link" onClick={onSettings}>
          声音设置
        </button>
        <button type="button" className="ds-qs-link" onClick={() => void refresh()}>
          刷新
        </button>
      </footer>
      {shownError ? (
        <div className="ds-panel-error" role="alert">
          {shownError}
        </div>
      ) : null}
    </div>
  );
}