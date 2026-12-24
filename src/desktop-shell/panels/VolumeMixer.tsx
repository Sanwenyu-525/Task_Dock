//! 快速设置「音量混合器」：按应用展示默认输出设备上的真实音频会话，
//! 支持逐应用拖动滑杆调整音量；折叠时按需加载，展开期间定时刷新。

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  desktopShellAudioSessions,
  desktopShellSetAudioSessionVolume,
  type DesktopShellAudioMixerState,
} from "../../lib/bridge";
import ShellIcon from "../shellIcons";

function avatarTone(id: string): string {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) % 3;
  }
  return `tone-${Math.abs(hash)}`;
}

function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toUpperCase() : "♪";
}

export default function VolumeMixer({ defaultOpen = false }: { defaultOpen?: boolean } = {}) {
  const [open, setOpen] = useState(defaultOpen);
  const [state, setState] = useState<DesktopShellAudioMixerState | null>(null);
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const draftsRef = useRef<Record<string, number>>({});
  const requestSeq = useRef(0);

  const load = useCallback(() => {
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    setLoading(true);
    return desktopShellAudioSessions()
      .then((next) => {
        if (seq !== requestSeq.current) return;
        setState(next);
        setError(null);
      })
      .catch((cause) => {
        if (seq !== requestSeq.current) return;
        setError(String(cause));
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    if (!open) {
      requestSeq.current += 1;
      setLoading(false);
      draftsRef.current = {};
      setDrafts({});
      return;
    }
    void load();
    const timer = window.setInterval(() => void load(), 2500);
    return () => {
      requestSeq.current += 1;
      window.clearInterval(timer);
    };
  }, [open, load]);

  const setDraft = (id: string, value: number) => {
    draftsRef.current = { ...draftsRef.current, [id]: value };
    setDrafts(draftsRef.current);
  };

  const clearDraft = (id: string) => {
    if (!(id in draftsRef.current)) return;
    const next = { ...draftsRef.current };
    delete next[id];
    draftsRef.current = next;
    setDrafts(next);
  };

  const commit = (id: string) => {
    const value = draftsRef.current[id];
    if (value == null) return;
    void desktopShellSetAudioSessionVolume(id, value)
      .then((next) => {
        setState(next);
        setError(null);
        clearDraft(id);
      })
      .catch((cause) => {
        setError(String(cause));
        clearDraft(id);
      });
  };

  const sessions = state?.sessions ?? [];
  const unavailableText = state && !state.available ? state.message ?? "当前无法读取应用音量" : null;
  const errorText = error ?? unavailableText;

  return (
    <div className={`ds-mixer${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="ds-mixer-head"
        aria-expanded={open}
        aria-controls="ds-mixer-body"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="ds-mixer-title">
          <ShellIcon name="mixer" size={14} />
          音量混合器
          <em>按应用</em>
        </span>
        <ShellIcon name="chevDown" size={14} />
      </button>
      {open ? (
        <div className="ds-mixer-body" id="ds-mixer-body">
          {errorText ? (
            <div className="ds-mixer-error" role="alert">
              <span>{errorText}</span>
              <button type="button" onClick={() => void load()} disabled={loading}>
                重试
              </button>
            </div>
          ) : null}
          {state == null && !errorText ? (
            <div className="ds-mixer-state">正在读取应用音量…</div>
          ) : null}
          {state?.available && sessions.length === 0 && !errorText ? (
            <div className="ds-mixer-state">当前没有应用正在播放声音</div>
          ) : null}
          {state?.available && sessions.length > 0 ? (
            <div className="ds-mixer-list">
              {sessions.map((session) => {
                const volume = drafts[session.id] ?? session.volume;
                return (
                  <label
                    key={session.id}
                    className={`ds-mixer-row${volume === 0 ? " is-muted" : ""}`}
                    data-tip={session.session_count > 1 ? `${session.name} · ${session.session_count} 个会话` : session.process ?? session.name}
                  >
                    <span className={`ds-mixer-avatar ${avatarTone(session.id)}`} aria-hidden="true">
                      {initialOf(session.name)}
                    </span>
                    <span className="ds-mixer-name">{session.name}</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={volume}
                      style={{ "--fill": `${volume}%` } as CSSProperties}
                      aria-label={`${session.name} 音量`}
                      onChange={(event) => setDraft(session.id, Number(event.target.value))}
                      onPointerUp={() => commit(session.id)}
                      onKeyUp={() => commit(session.id)}
                      onBlur={() => commit(session.id)}
                    />
                    <span className="ds-mixer-val">{volume}%</span>
                  </label>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}