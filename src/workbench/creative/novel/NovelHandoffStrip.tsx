import { AlertTriangle, Eye, LocateFixed, Pencil, Smartphone, WifiOff } from "lucide-react";
import type { NovelHandoffProgress, NovelHandoffState } from "../../../lib/bridge/novel";
import "./novelHandoff.css";

export interface NovelHandoffStripProps {
  state: NovelHandoffState | null;
  loading?: boolean;
  error?: string | null;
  offline?: boolean;
  onLocate?: (chapterId: string, paragraphIndex: number) => void;
  onRetry?: () => void;
}

export function formatHandoffTime(value: number | null | undefined, now: Date = new Date()): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const sameDay = date.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");

  if (sameDay) return `今天 ${hh}:${mm}`;
  if (isYesterday) return `昨天 ${hh}:${mm}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hh}:${mm}`;
}

export function formatHandoffClock(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function formatParagraphIndex(paragraphIndex: number): string {
  const safeIndex = Number.isFinite(paragraphIndex) ? Math.max(0, Math.trunc(paragraphIndex)) : 0;
  return `第 ${safeIndex + 1} 段`;
}

export function resolveHandoffChapterLabel(
  state: NovelHandoffState | null,
  progress: NovelHandoffProgress | null,
): string {
  if (!progress) return "未知章节";
  const chapter = state?.chapters.find((item) => item.id === progress.chapterId);
  const rawTitle = chapter?.title?.trim() || progress.chapterTitle?.trim() || "";
  if (!rawTitle) return "未知章节";
  if (/第\s*[0-9零一二三四五六七八九十百千]+\s*章/.test(rawTitle)) return rawTitle;

  const ordinal = state?.chapters.findIndex((item) => item.id === progress.chapterId) ?? -1;
  if (ordinal >= 0) return `第 ${ordinal + 1} 章 ${rawTitle}`;
  return rawTitle;
}

export function isHandoffChapterMissing(
  state: NovelHandoffState | null,
  progress: NovelHandoffProgress | null,
): boolean {
  if (!progress || !progress.chapterId) return true;
  return !state?.chapters.some((chapter) => chapter.id === progress.chapterId);
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function NovelHandoffStrip({
  state,
  loading = false,
  error = null,
  offline = false,
  onLocate,
  onRetry,
}: NovelHandoffStripProps) {
  if (error && !state?.phone) {
    return (
      <div className="novel-handoff-strip novel-handoff-strip--missing" role="status">
        <span className="novel-handoff-strip__icon" aria-hidden="true">
          <AlertTriangle />
        </span>
        <div className="novel-handoff-strip__main">
          <p className="novel-handoff-strip__title">手机进度读取失败</p>
          <p className="novel-handoff-strip__meta">{error}</p>
          {onRetry && (
            <button type="button" className="novel-handoff-strip__locate novel-handoff-strip__retry" onClick={onRetry}>
              重试
            </button>
          )}
        </div>
      </div>
    );
  }

  if (loading && !state?.phone) return null;

  const phone = state?.phone ?? null;
  if (!phone) {
    return (
      <div className="novel-handoff-strip" data-testid="novel-handoff-empty">
        <span className="novel-handoff-strip__icon" aria-hidden="true">
          <Smartphone />
        </span>
        <div className="novel-handoff-strip__main">
          <p className="novel-handoff-strip__title">手机还没有同步过阅读位置</p>
          <p className="novel-handoff-strip__meta">
            手机端首次打开并同步后，这里会显示它读到或改到的章节。
          </p>
        </div>
      </div>
    );
  }

  const missing = isHandoffChapterMissing(state, phone);
  const time = formatHandoffTime(phone.updatedAt);
  const label = resolveHandoffChapterLabel(state, phone);
  const isEdit = phone.mode === "edit";
  const syncTime = formatHandoffClock(state?.syncedAt ?? phone.updatedAt);

  if (missing) {
    return (
      <div className="novel-handoff-strip novel-handoff-strip--missing" role="status" data-testid="novel-handoff-missing">
        <span className="novel-handoff-strip__icon" aria-hidden="true">
          <AlertTriangle />
        </span>
        <div className="novel-handoff-strip__main">
          <p className="novel-handoff-strip__title">手机上次所在章节已不存在</p>
          <p className="novel-handoff-strip__meta">
            原章节：{label}
            {time ? ` · ${time}` : ""}
          </p>
        </div>
      </div>
    );
  }

  const title = isEdit
    ? `手机上次改到 ${label} · ${formatParagraphIndex(phone.paragraphIndex)}`
    : `手机上次读到 ${label} · ${clampPercent(phone.percent)}%${time ? ` · ${time}` : ""}`;
  const meta = isEdit
    ? `来源：手机编辑器光标位置${time ? ` · ${time}` : ""}`
    : `来源：手机阅读滚动位置${time ? ` · ${time}` : ""}`;

  return (
    <div
      className={[
        "novel-handoff-strip",
        isEdit ? "novel-handoff-strip--edit" : "",
        offline ? "novel-handoff-strip--offline" : "",
      ].filter(Boolean).join(" ")}
      data-testid="novel-handoff-strip"
    >
      <span className="novel-handoff-strip__icon" aria-hidden="true">
        {isEdit ? <Pencil /> : <Eye />}
      </span>
      <div className="novel-handoff-strip__main">
        <p className="novel-handoff-strip__title">
          {title}
          <span className={`novel-handoff-strip__tag ${isEdit ? "novel-handoff-strip__tag--edit" : "novel-handoff-strip__tag--read"}`}>
            {isEdit ? "编辑" : "阅读"}
          </span>
        </p>
        <p className="novel-handoff-strip__meta">{meta}</p>
        {offline && (
          <p className="novel-handoff-strip__cache">
            <WifiOff aria-hidden="true" />
            <span>当前离线，显示缓存位置{syncTime ? `；上次同步 ${syncTime}` : ""}。</span>
          </p>
        )}
      </div>
      <button
        type="button"
        className="novel-handoff-strip__locate"
        data-testid="novel-handoff-locate"
        onClick={() => onLocate?.(phone.chapterId, phone.paragraphIndex)}
      >
        <LocateFixed aria-hidden="true" />
        定位到该章
      </button>
    </div>
  );
}
