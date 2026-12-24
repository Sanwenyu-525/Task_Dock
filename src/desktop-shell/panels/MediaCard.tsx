//! 快速设置媒体卡（v7）：接入 Windows GSMTC 真实媒体会话。
//! 播放/暂停/上一首/下一首/跳转进度全部调用后端；进度条支持点击、拖动与键盘
//! （←/→ ±5 秒、Home/End）。没有活跃会话时不渲染，避免伪造曲目。

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  desktopShellMedia,
  desktopShellMediaAction,
  type DesktopShellMediaAction,
  type MediaSessionState,
} from "../../lib/bridge";
import ShellIcon from "../shellIcons";
import { clampMediaSeek, formatMediaTime, mediaSourceLabel } from "../shellDataModel";

const POLL_MS = 1000;
const TICK_MS = 250;
const KEY_STEP_MS = 5000;

export default function MediaCard() {
  const [media, setMedia] = useState<MediaSessionState | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [baseAt, setBaseAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [dragMs, setDragMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const busyRef = useRef(false);

  const applyServer = (next: MediaSessionState | null | undefined) => {
    if (!next || !next.available) {
      setMedia(null);
      setSelectedSessionId(null);
      return;
    }
    const stamp = Date.now();
    setMedia(next);
    setBaseAt(stamp);
    setNow(stamp);
  };

  // 轮询真实媒体会话（窗口不可见时跳过）；切换会话时立即按新会话重新读取。
  useEffect(() => {
    let alive = true;
    const load = () => {
      void desktopShellMedia(selectedSessionId ?? undefined)
        .then((next) => {
          if (alive) applyServer(next);
        })
        .catch(() => {
          // 后端不可用 / 无命令时不显示媒体卡，也不污染面板错误区。
          if (alive) {
            setMedia(null);
            setSelectedSessionId(null);
          }
        });
    };
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [selectedSessionId]);

  // 用户选中的会话已消失时回退到系统自动会话。
  useEffect(() => {
    if (!media || !selectedSessionId) return;
    const list = media.sessions ?? [];
    if (list.length === 0) return;
    if (!list.some((session) => session.id === selectedSessionId)) {
      setSelectedSessionId(null);
    }
  }, [media, selectedSessionId]);

  // 播放中每 250ms 推进一次本地插值，避免进度条整秒跳动。
  useEffect(() => {
    if (!media || media.status !== "playing") return;
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [media]);

  const playing = media?.status === "playing";
  const durationMs = media?.duration_ms ?? 0;
  const seekable = Boolean(media?.can_seek && durationMs > 0);

  const displayMs = useMemo(() => {
    if (!media) return 0;
    if (dragMs != null) return dragMs;
    if (media.status === "playing") {
      const advanced = media.position_ms + Math.max(0, now - baseAt);
      return durationMs > 0 ? Math.min(durationMs, Math.max(0, advanced)) : Math.max(0, advanced);
    }
    return durationMs > 0 ? clampMediaSeek(media.position_ms, durationMs) : Math.max(0, media.position_ms);
  }, [media, dragMs, now, baseAt, durationMs]);

  if (!media) return null;

  const sourceLabel = mediaSourceLabel(media.source);
  const title = media.title.trim() || "未知媒体";
  const subtitle = [media.artist.trim(), media.album.trim()].filter(Boolean).join(" · ") || "未知艺术家";
  const pct = durationMs > 0 ? Math.min(100, Math.max(0, (displayMs / durationMs) * 100)) : 0;
  const curLabel = formatMediaTime(displayMs);
  const durLabel = durationMs > 0 ? formatMediaTime(durationMs) : "--:--";
  const toggleAction: DesktopShellMediaAction = playing ? "pause" : "play";
  const canToggle = playing ? media.can_pause : media.can_play;
  const sessions = media.sessions ?? [];
  const activeSessionId = media.session_id || media.source;

  const runAction = (action: DesktopShellMediaAction, positionMs?: number) => {
    if (!media || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const previous = media;
    if (action === "seek" && positionMs != null) {
      const stamp = Date.now();
      setMedia({ ...media, position_ms: positionMs });
      setBaseAt(stamp);
      setNow(stamp);
    }
    const request = selectedSessionId
      ? desktopShellMediaAction(action, positionMs, selectedSessionId)
      : desktopShellMediaAction(action, positionMs);
    void request
      .then((next) => applyServer(next))
      .catch((cause) => {
        setError(String(cause));
        if (action === "seek") {
          const stamp = Date.now();
          setMedia(previous);
          setBaseAt(stamp);
          setNow(stamp);
        }
      })
      .finally(() => {
        busyRef.current = false;
        setBusy(false);
      });
  };

  const msAtClientX = (clientX: number): number | null => {
    const el = trackRef.current;
    if (!el || !media || durationMs <= 0) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.round(ratio * durationMs);
  };

  const commitSeek = (ms: number) => {
    if (!media || !media.can_seek || durationMs <= 0) return;
    runAction("seek", clampMediaSeek(ms, durationMs));
  };

  const endDrag = () => {
    draggingRef.current = false;
    setDragMs(null);
  };

  const onTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || busyRef.current || !seekable) return;
    event.stopPropagation();
    draggingRef.current = true;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 合成事件没有捕获能力，忽略即可。
    }
    const ms = msAtClientX(event.clientX);
    if (ms != null) setDragMs(ms);
  };

  const onTrackPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    event.stopPropagation();
    const ms = msAtClientX(event.clientX);
    if (ms != null) setDragMs(ms);
  };

  const onTrackPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    event.stopPropagation();
    draggingRef.current = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 已释放或合成事件。
    }
    const ms = msAtClientX(event.clientX) ?? dragMs ?? displayMs;
    setDragMs(null);
    commitSeek(ms);
  };

  const onTrackPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 已释放。
    }
    endDrag();
  };

  const onTrackKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!seekable || !media) return;
    let target: number | null = null;
    if (event.key === "ArrowRight") target = displayMs + KEY_STEP_MS;
    else if (event.key === "ArrowLeft") target = displayMs - KEY_STEP_MS;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = Math.max(0, durationMs - 1);
    if (target == null) return;
    event.preventDefault();
    event.stopPropagation();
    commitSeek(target);
  };

  return (
    <div className={`ds-qs-media${playing ? " is-playing" : ""}`} aria-label="媒体播放">
      <div className="ds-qm-row">
        <span className={`ds-qm-art${media.art_url ? " has-art" : ""}`} aria-hidden="true">
          {media.art_url ? (
            <img src={media.art_url} alt="" draggable={false} />
          ) : (
            <ShellIcon name="music" size={19} />
          )}
        </span>
        <span className="ds-qm-info">
          <span className="ds-qm-src" data-tip={media.source || undefined}>
            <ShellIcon name="music" size={11} />
            <span>{sourceLabel}</span>
          </span>
          <b data-tip={title}>{title}</b>
          <span className="ds-qm-artist" data-tip={subtitle}>{subtitle}</span>
        </span>
        <span className="ds-qm-actions">
          <button
            type="button"
            aria-label="上一首"
            data-tip="上一首"
            disabled={busy || !media.can_prev}
            onClick={() => runAction("previous")}
          >
            <ShellIcon name="prev" size={14} />
          </button>
          <button
            type="button"
            className="ds-qm-play"
            aria-label={playing ? "暂停" : "播放"}
            data-tip={playing ? "暂停" : "播放"}
            disabled={busy || !canToggle}
            onClick={() => runAction(toggleAction)}
          >
            <ShellIcon name={playing ? "pause" : "play"} size={14} />
          </button>
          <button
            type="button"
            aria-label="下一首"
            data-tip="下一首"
            disabled={busy || !media.can_next}
            onClick={() => runAction("next")}
          >
            <ShellIcon name="next" size={14} />
          </button>
        </span>
      </div>
      {sessions.length > 1 ? (
        <div className="ds-qm-sessions" role="tablist" aria-label="媒体会话">
          {sessions.map((session) => {
            const active = session.id === activeSessionId;
            return (
              <button
                key={session.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ds-qm-session${active ? " is-active" : ""}`}
                data-tip={session.title || session.source}
                onClick={() => {
                  if (active) return;
                  setError(null);
                  setSelectedSessionId(session.id);
                }}
              >
                <span>{mediaSourceLabel(session.source)}</span>
                {session.status === "playing" ? (
                  <i className="ds-qm-session-dot" aria-hidden="true" />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="ds-qm-progress">
        <span>{curLabel}</span>
        <div
          ref={trackRef}
          className={`ds-qm-track${seekable ? "" : " is-readonly"}${dragMs != null ? " is-seeking" : ""}`}
          role="slider"
          tabIndex={seekable ? 0 : -1}
          aria-label="播放进度"
          aria-valuemin={0}
          aria-valuemax={Math.round(durationMs / 1000)}
          aria-valuenow={Math.round(displayMs / 1000)}
          aria-valuetext={`${curLabel} / ${durLabel}`}
          aria-disabled={seekable ? undefined : true}
          style={{ "--p": `${pct}%` } as CSSProperties}
          onPointerDown={onTrackPointerDown}
          onPointerMove={onTrackPointerMove}
          onPointerUp={onTrackPointerUp}
          onPointerCancel={onTrackPointerCancel}
          onKeyDown={onTrackKeyDown}
        >
          <i style={{ width: `${pct}%` }} />
        </div>
        <span>{durLabel}</span>
      </div>
      {error ? <div className="ds-qm-error" role="alert">{error}</div> : null}
    </div>
  );
}