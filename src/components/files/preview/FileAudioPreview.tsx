//! 音频预览：TaskDock 视觉规范的自定义控制条（播放/暂停、进度、音量、时长），
//! 而不是把浏览器默认 `<audio>` 直接摆进对话框。
//!
//! 生命周期：音频元素按媒体 URL 重建；旧元素在卸载时**显式** `pause()`、清空 `src`
//! 并 `load()` 丢弃缓冲。页面切走/弹窗关闭/文件或版本切换都会卸载本组件，
//! 不能只靠 DOM 消失或 Rust token 失效来停止已经开始的播放。

import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Music2, Pause, Play, Volume1, Volume2, VolumeX } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import { useMediaPreviewUrl } from "./useMediaPreviewUrl";
import { PreviewError } from "./PreviewState";
import { stopMediaElement, useStopMediaOnUnmount } from "./mediaLifecycle";

interface Props {
  path: string;
  name: string;
  size: number | null;
  /** 版本键：同一路径被外部改写时重新取媒体 URL 并释放旧 token。 */
  revisionKey?: string;
}

interface AudioElementProps {
  url: string;
  elementRef: RefObject<HTMLAudioElement | null>;
  onReady: (el: HTMLAudioElement) => void;
  onDurationChange: (el: HTMLAudioElement) => void;
  onTime: (current: number) => void;
  onPlay: () => void;
  onPause: () => void;
  onEnded: () => void;
  onError: (el: HTMLAudioElement) => void;
}

/** 只负责一个具体 URL 的 `<audio>`：卸载（含 URL 变化）时停止并清源。 */
function AudioElement({ url, elementRef, onReady, onDurationChange, onTime, onPlay, onPause, onEnded, onError }: AudioElementProps) {
  useStopMediaOnUnmount(elementRef);
  return (
    <audio
      ref={elementRef}
      className="fw-preview-audio-el"
      src={url}
      preload="metadata"
      onLoadedMetadata={(e) => onReady(e.currentTarget)}
      onDurationChange={(e) => onDurationChange(e.currentTarget)}
      onTimeUpdate={(e) => onTime(e.currentTarget.currentTime)}
      onPlay={onPlay}
      onPause={onPause}
      onEnded={onEnded}
      onError={(e) => onError(e.currentTarget)}
    />
  );
}

function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/**
 * `play()` 被拒绝时的归因。
 *
 * - `null`：正常中断（用户暂停、切源、卸载都会让在途 play() 以 `AbortError` 拒绝），
 *   或元素已换/请求已过期——不进入错误态，也不动 token。
 * - `blocked`：`NotAllowedError`，播放策略/权限阻止（自动播放限制、系统输出被禁）。
 * - `format`：格式不受支持或解码失败（`NotSupportedError`/`EncodingError`，
 *   或元素自身 `MediaError` 的 3=解码、4=源不可用）。
 * - `generic`：其余未识别异常，仍要给用户可读反馈，不能静默吞掉。
 */
export type AudioPlayFailure = "blocked" | "format" | "generic";

/** 失败类别 → 文案 key（三类都必须有可读反馈，且都在统一 markError 路径里释放 token）。 */
const FAILURE_MESSAGE_KEY = {
  blocked: "fw.preview.playbackBlocked",
  format: "fw.preview.playbackFormat",
  generic: "fw.preview.playbackError",
} as const satisfies Record<AudioPlayFailure, string>;

/**
 * 把 `play()` 的拒绝 + 元素自身 `MediaError` 归成一个错误类别；返回 `null` 表示忽略。
 *
 * 顺序：元素 `MediaError` 是权威信号（有码就按码判），其次才看 rejection 的 `name`。
 * `AbortError` 永远归为正常中断，不做错误展示（恢复「一律当解码失败」会误报用户暂停）。
 */
export function classifyPlayFailure(el: HTMLAudioElement, cause: unknown): AudioPlayFailure | null {
  const code = el.error?.code ?? 0;
  if (code) return code === 3 || code === 4 ? "format" : "generic";
  const name = (cause as { name?: unknown } | null)?.name;
  if (name === "AbortError") return null;
  if (name === "NotAllowedError") return "blocked";
  if (name === "NotSupportedError" || name === "EncodingError") return "format";
  return "generic";
}

export default function FileAudioPreview({ path, name, revisionKey }: Props) {
  const { t } = useLocale();
  const media = useMediaPreviewUrl(path, revisionKey);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  /**
   * 播放请求身份：每次用户点播放 +1，媒体实例（URL）更换也 +1。
   * 在途 `play()` 的拒绝只有在身份仍然最新时才允许改状态。
   */
  const playAttemptRef = useRef(0);
  /** 当前媒体实例的 URL（`media.url` 的同步副本，供 Promise 回调比对）。 */
  const mediaUrlRef = useRef<string | null>(media.url);

  // 切换文件/重试时重置播放态并作废所有在途 play 请求（音频元素随 URL 重建）。
  useEffect(() => {
    playAttemptRef.current += 1;
    mediaUrlRef.current = media.url;
    setPlaying(false);
    setCurrent(0);
    setDuration(0);
  }, [media.url]);

  const fail = useCallback(
    (el: HTMLAudioElement | null, failure: AudioPlayFailure = "generic") => {
      // 过期元素的错误不得清掉新媒体实例的 URL（旧 Promise 不能污染新实例）。
      if (el && audioRef.current !== el) return;
      // 播放失败同样必须清掉媒体元素，避免半初始化的解码器继续占用文件。
      stopMediaElement(el);
      // 统一错误路径：markError 负责清 URL、置错误态并立即释放当前 token。
      media.markError(t(FAILURE_MESSAGE_KEY[failure]));
    },
    [media.markError, t],
  );

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.paused) {
      // 正常暂停：在途 play() 会以 AbortError 拒绝，由 classifyPlayFailure 归为正常中断。
      audio.pause();
      return;
    }
    const attempt = (playAttemptRef.current += 1);
    const url = media.url;
    try {
      await audio.play();
    } catch (cause) {
      // 过期请求 / 元素已换 / 已卸载：都不属于当前会话，静默丢弃。
      if (attempt !== playAttemptRef.current) return;
      if (audioRef.current !== audio) return;
      if (url !== mediaUrlRef.current || !audio.isConnected) return;
      // 归因：AbortError 等正常中断返回 null；其余三类（策略阻止 / 格式解码 / 未识别）
      // 都要给出可读反馈，不能只认两种 DOMException 名字。
      const failure = classifyPlayFailure(audio, cause);
      if (!failure) return;
      fail(audio, failure);
    }
  };

  const updateDuration = (audio: HTMLAudioElement) => {
    if (audioRef.current !== audio) return;
    const next = audio.duration;
    setDuration(Number.isFinite(next) && next > 0 ? next : 0);
  };

  const onSeek = (value: number) => {
    const audio = audioRef.current;
    if (!audio || !media.url || !Number.isFinite(value)) return;
    const limit = audio.duration;
    if (!Number.isFinite(limit) || limit <= 0) return;
    const next = Math.min(Math.max(value, 0), limit);
    audio.currentTime = next;
    setCurrent(next);
  };

  const onVolume = (value: number) => {
    const audio = audioRef.current;
    const nextMuted = value === 0;
    setVolume(value);
    setMuted(nextMuted);
    if (audio) {
      audio.volume = value;
      // 从静音拖动音量时必须同步解除 muted，否则「有音量但没声音」。
      audio.muted = nextMuted;
    }
  };

  const toggleMute = () => {
    const audio = audioRef.current;
    const next = !muted;
    setMuted(next);
    if (audio) audio.muted = next;
  };

  if (media.error) {
    return (
      <PreviewError
        title={t("fw.preview.error", { error: media.error })}
        hint={t("fw.preview.fallbackOpen")}
        onRetry={media.retry}
        retryLabel={t("common.retry")}
      />
    );
  }

  const seekValue = Math.min(current, duration);
  const progress = duration > 0 ? (seekValue / duration) * 100 : 0;
  const volumePercent = muted ? 0 : Math.round(volume * 100);

  return (
    <div className="fw-preview-audio">
      <div className="fw-preview-audio-art" aria-hidden="true">
        <Music2 size={34} />
      </div>
      <div className="fw-preview-audio-title" title={name}>
        {name}
      </div>
      <div className="fw-preview-audio-controls">
        <button
          type="button"
          className="fw-preview-audio-play"
          aria-label={playing ? t("fw.preview.audio.pause") : t("fw.preview.audio.play")}
          aria-pressed={playing}
          disabled={!media.url}
          onClick={() => void togglePlay()}
        >
          {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
        </button>
        <div className="fw-preview-audio-track">
          <input
            type="range"
            className="fw-preview-range"
            min={0}
            max={duration}
            step={0.1}
            value={seekValue}
            disabled={!media.url || duration <= 0}
            aria-label={t("fw.preview.audio.seek")}
            style={{ "--fw-range-progress": `${progress}%` } as CSSProperties}
            onChange={(e) => onSeek(Number(e.target.value))}
          />
          <div className="fw-preview-audio-times">
            <span>{clock(current)}</span>
            <span>{duration > 0 ? clock(duration) : media.loading ? t("fw.preview.loading") : "--:--"}</span>
          </div>
        </div>
        <div className="fw-preview-audio-volume">
          <button
            type="button"
            className="fw-icon-btn"
            aria-label={muted ? t("fw.preview.audio.unmute") : t("fw.preview.audio.mute")}
            onClick={toggleMute}
          >
            {muted || volume === 0 ? (
              <VolumeX size={15} aria-hidden="true" />
            ) : volume < 0.5 ? (
              <Volume1 size={15} aria-hidden="true" />
            ) : (
              <Volume2 size={15} aria-hidden="true" />
            )}
          </button>
          <input
            type="range"
            className="fw-preview-range is-volume"
            min={0}
            max={1}
            step={0.01}
            value={muted ? 0 : volume}
            aria-label={t("fw.preview.audio.volume")}
            style={{ "--fw-range-progress": `${volumePercent}%` } as CSSProperties}
            onChange={(e) => onVolume(Number(e.target.value))}
          />
        </div>
      </div>
      {media.url && (
        <AudioElement
          key={media.url}
          url={media.url}
          elementRef={audioRef}
          onReady={(el) => {
            if (audioRef.current !== el) return;
            updateDuration(el);
            media.markReady();
          }}
          onDurationChange={updateDuration}
          onTime={setCurrent}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setCurrent(0);
          }}
          onError={(el) => {
            // 元素自带 MediaError：按 code 归因（3/4 → 格式或解码，其余 → 通用）。
            const failure = classifyPlayFailure(el, null);
            if (!failure) return;
            fail(el, failure);
          }}
        />
      )}
    </div>
  );
}
