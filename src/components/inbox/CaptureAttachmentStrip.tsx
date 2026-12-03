//! 收集箱条目的图片附件：缩略图行 + 多图大图浏览。
//!
//! - 缩略图按附件 ID 从后端读取（`quick_capture_attachment_thumb`，约 192px 的
//!   data URL），进程内做小容量缓存：列表切筛选/重渲染不会重复 IPC；
//! - 点击任一缩略图打开对话框，支持左右切换与 Esc 关闭（Escape 交给统一弹层栈）；
//! - 逐张「保存到暂存架」：复用后端 `shelf::add_managed_png` 的托管图片入口，
//!   原收集箱条目与附件保持不变（附件的生命周期仍挂在条目上）；
//! - 只读展示：附件的生命周期挂在条目上（删除条目由后端连同文件一起回收）。

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FolderPlus, ImageOff } from "lucide-react";
import { Dialog } from "../ui/Dialog";
import {
  quickCaptureAttachmentPreview,
  quickCaptureAttachmentThumb,
  quickCaptureAttachmentToShelf,
  type CaptureAttachment,
} from "../../lib/bridge";
import { formatError } from "../../capture/captureUtils";
import { useUiStore } from "../../store/useUiStore";
import { useLocale } from "../../hooks/useLocale";

/** 缩略图缓存上限：超过后整体清空，避免长期运行无限增长。 */
const THUMB_CACHE_LIMIT = 240;
/** 全局缩略图并发上限：列表里多个条目同时挂载也只允许 4 个 IPC 在途。 */
const THUMB_CONCURRENCY = 4;

const thumbCache = new Map<string, string | null>();
const thumbInflight = new Map<string, Promise<string | null>>();

let activeThumbs = 0;
const thumbQueue: Array<() => void> = [];

/** 同一附件可能同时出现在列表卡片与详情栏：保存动作按附件 ID 全局去重。 */
const savingAttachments = new Map<string, Promise<unknown>>();

function saveAttachmentOnce(id: string): Promise<unknown> {
  const existing = savingAttachments.get(id);
  if (existing) return existing;
  const task = quickCaptureAttachmentToShelf(id).finally(() => {
    savingAttachments.delete(id);
  });
  savingAttachments.set(id, task);
  return task;
}

function acquireThumbSlot(): Promise<void> {
  if (activeThumbs < THUMB_CONCURRENCY) {
    activeThumbs += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    thumbQueue.push(() => {
      activeThumbs += 1;
      resolve();
    });
  });
}

function releaseThumbSlot() {
  activeThumbs = Math.max(0, activeThumbs - 1);
  thumbQueue.shift()?.();
}

function rememberThumb(id: string, url: string | null) {
  if (thumbCache.size >= THUMB_CACHE_LIMIT) thumbCache.clear();
  thumbCache.set(id, url);
}

/** 读取缩略图（带缓存与并发去重）；失败向上抛，由调用方决定展示占位。 */
function loadThumb(id: string): Promise<string | null> {
  if (thumbCache.has(id)) return Promise.resolve(thumbCache.get(id) ?? null);
  const existing = thumbInflight.get(id);
  if (existing) return existing;
  const task = (async () => {
    await acquireThumbSlot();
    try {
      const url = await quickCaptureAttachmentThumb(id);
      rememberThumb(id, url);
      return url;
    } finally {
      releaseThumbSlot();
    }
  })().finally(() => {
    thumbInflight.delete(id);
  });
  thumbInflight.set(id, task);
  return task;
}

export interface CaptureAttachmentStripProps {
  attachments: CaptureAttachment[];
  /** list：卡片内的紧凑行；detail：右栏的稍大预览 */
  variant?: "list" | "detail";
}

export default function CaptureAttachmentStrip({
  attachments,
  variant = "list",
}: CaptureAttachmentStripProps) {
  const [thumbs, setThumbs] = useState<Record<string, string | null>>({});
  const [viewer, setViewer] = useState<number | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const showToast = useUiStore((s) => s.showToast);
  const setTab = useUiStore((s) => s.setTab);
  const { t } = useLocale();
  const [preview, setPreview] = useState<{
    id: string;
    url: string | null;
    error: string | null;
    loading: boolean;
  }>({ id: "", url: null, error: null, loading: false });
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const limit = variant === "detail" ? attachments.length : 4;
  const shown = attachments.slice(0, limit);
  const hidden = attachments.length - shown.length;

  // 附件列表变化：只补齐当前展示范围（列表 4 张；详情全部），
  // 不为了折叠的 +N 提前读取全部缩略图。
  useEffect(() => {
    const visible = attachments.slice(0, limit);
    if (visible.length === 0) return;
    let cancelled = false;
    void (async () => {
      const next: Record<string, string | null> = {};
      await Promise.all(
        visible.map(async (item) => {
          try {
            next[item.id] = await loadThumb(item.id);
          } catch {
            next[item.id] = null;
          }
        }),
      );
      if (!cancelled && mountedRef.current) {
        setThumbs((current) => ({ ...current, ...next }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attachments, limit]);

  // 打开大图：按需读取原图（不使用缩略图放大冒充）
  useEffect(() => {
    if (viewer === null) return;
    const item = attachments[viewer];
    if (!item) return;
    let cancelled = false;
    setPreview({ id: item.id, url: null, error: null, loading: true });
    void quickCaptureAttachmentPreview(item.id)
      .then((url) => {
        if (cancelled || !mountedRef.current) return;
        setPreview({
          id: item.id,
          url,
          error: url ? null : t("inbox.attachment.previewMissing"),
          loading: false,
        });
      })
      .catch((error) => {
        if (cancelled || !mountedRef.current) return;
        setPreview({ id: item.id, url: null, error: formatError(error), loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, [viewer, attachments, t]);

  // 左右切换；Escape 由 Dialog 的弹层栈处理（先关预览，不影响下层页面）
  useEffect(() => {
    if (viewer === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setViewer((current) => Math.max(0, (current ?? 0) - 1));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setViewer((current) => Math.min(attachments.length - 1, (current ?? 0) + 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewer, attachments.length]);

  if (attachments.length === 0) return null;
  const current = viewer === null ? null : attachments[viewer] ?? null;

  const closeViewer = () => {
    setViewer(null);
    // 关闭大图后立刻释放 data URL，不等下一次打开再覆盖。
    setPreview({ id: "", url: null, error: null, loading: false });
  };

  /** 保存当前这张到暂存架：逐张显式动作，失败不改动任何本地状态。 */
  async function saveCurrentToShelf() {
    if (!current || savingId) return;
    setSavingId(current.id);
    try {
      await saveAttachmentOnce(current.id);
      showToast(t("inbox.attachment.saveSuccess"), {
        kind: "success",
        action: { label: t("inbox.action.view"), run: () => setTab("shelf") },
      });
    } catch (error) {
      showToast(t("inbox.attachment.saveFailed", { error: formatError(error) }), {
        kind: "error",
      });
    } finally {
      setSavingId(null);
    }
  }

  return (
    <>
      <div
        className={`inbox-attachments is-${variant}`}
        role="group"
        aria-label={t("inbox.attachment.groupAria", { count: attachments.length })}
      >
        {shown.map((item, index) => {
          const thumb = thumbs[item.id];
          return (
            <button
              key={item.id}
              type="button"
              className={`inbox-attachment${thumb ? "" : " is-pending"}`}
              aria-label={t("inbox.attachment.thumbAria", { index: index + 1 })}
              data-tip={t("inbox.attachment.thumbTip", { index: index + 1 })}
              onClick={() => setViewer(index)}
            >
              {thumb ? (
                <img
                  src={thumb}
                  alt={t("inbox.attachment.imageAlt", { index: index + 1 })}
                  draggable={false}
                  loading="lazy"
                />
              ) : (
                <ImageOff size={13} aria-hidden="true" />
              )}
            </button>
          );
        })}
        {hidden > 0 && (
          <button
            type="button"
            className="inbox-attachment-more"
            aria-label={t("inbox.attachment.moreAria", { count: attachments.length })}
            onClick={() => setViewer(shown.length)}
          >
            +{hidden}
          </button>
        )}
      </div>

      <Dialog
        open={viewer !== null}
        onClose={closeViewer}
        size="lg"
        ariaLabel={t("inbox.attachment.previewAria")}
        panelClassName="inbox-image-dialog"
        title={t("inbox.attachment.previewTitle", {
          index: (viewer ?? 0) + 1,
          count: attachments.length,
        })}
        footer={
          <div className="inbox-image-nav">
            <button
              type="button"
              className="btn sm"
              aria-label={t("inbox.attachment.prev")}
              disabled={(viewer ?? 0) <= 0}
              onClick={() => setViewer((current) => Math.max(0, (current ?? 0) - 1))}
            >
              <ChevronLeft size={13} aria-hidden="true" />
              {t("inbox.attachment.prev")}
            </button>
            <button
              type="button"
              className="btn sm"
              aria-label={t("inbox.attachment.next")}
              disabled={(viewer ?? 0) >= attachments.length - 1}
              onClick={() =>
                setViewer((current) => Math.min(attachments.length - 1, (current ?? 0) + 1))
              }
            >
              {t("inbox.attachment.next")}
              <ChevronRight size={13} aria-hidden="true" />
            </button>
            <span className="flex-spacer" />
            <button
              type="button"
              className="btn sm primary"
              aria-label={t("inbox.attachment.saveAria")}
              disabled={!!savingId}
              onClick={() => void saveCurrentToShelf()}
            >
              <FolderPlus size={13} aria-hidden="true" />
              {savingId
                ? t("inbox.attachment.saving")
                : t("inbox.attachment.save")}
            </button>
          </div>
        }
      >
        <div className="inbox-image-stage">
          {preview.loading && (
            <span className="inbox-image-hint">{t("inbox.attachment.previewLoading")}</span>
          )}
          {preview.error && <span className="inbox-image-hint is-error">{preview.error}</span>}
          {preview.url && (
            <img
              src={preview.url}
              alt={t("inbox.attachment.imageAlt", { index: (viewer ?? 0) + 1 })}
              draggable={false}
            />
          )}
        </div>
      </Dialog>
    </>
  );
}
