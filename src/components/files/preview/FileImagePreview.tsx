//! 图片预览：原始字节 → Blob URL（保留 GIF 动画、不注入 SVG 源码），
//! 解码失败或超大图回退到 Windows Shell 解码（PNG data URL）。
//!
//! 安全：SVG 只作为 `<img src=blob:...>` 的图片资源，绝不以 HTML 注入页面。

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Maximize2, Minus, Plus, Scan } from "lucide-react";
import { fsPreviewImage, fsReadBinary } from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { useCtrlWheelZoom } from "../../../hooks/useCtrlWheelZoom";
import { usePointerPanScroll } from "../../../hooks/usePointerPanScroll";
import { errorMessage } from "../../../lib/errors";
import { IMAGE_MAX_BYTES, IMAGE_ORIGINAL_BYTES, SVG_MAX_BYTES, extOf } from "./previewKind";
import {
  base64ToBytes,
  createObjectUrlTracker,
  type ObjectUrlTracker,
} from "./mediaToken";
import { PreviewError, PreviewLoading } from "./PreviewState";

interface Props {
  path: string;
  name: string;
  size: number | null;
  /** 版本键：同一路径被外部改写时重新读取字节并吊销旧 Blob URL。 */
  revisionKey?: string;
}

export default function FileImagePreview({ path, name, size, revisionKey }: Props) {
  const { t } = useLocale();
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(100);

  const trackerRef = useRef<ObjectUrlTracker | null>(null);
  if (!trackerRef.current) trackerRef.current = createObjectUrlTracker();
  const activeUrlRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);
  const fallbackTriedRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  /** 同一帧内可能收到多次滚轮：缩放/适应状态以 ref 为准，避免闭包拿到旧值。 */
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  /** Ctrl+滚轮缩放前记录的指针在图片内的相对位置；缩放后据此把同一处留在指针下。 */
  const zoomAnchor = useRef<{ fx: number; fy: number; x: number; y: number } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  /** 放大后按住画面平移：与 Ctrl+滚轮缩放共用同一滚动容器。 */
  const pan = usePointerPanScroll();

  useEffect(() => {
    let cancelled = false;
    cancelledRef.current = false;
    const tracker = trackerRef.current!;
    fallbackTriedRef.current = false;

    const swapImage = (url: string | null) => {
      const previous = activeUrlRef.current;
      if (previous && previous !== url) tracker.revoke(previous);
      activeUrlRef.current = url;
      setSrc(url);
    };

    const loadShell = async () => {
      try {
        const url = await fsPreviewImage(path);
        if (cancelled) return;
        if (url) {
          fallbackTriedRef.current = true;
          swapImage(url);
          setError(null);
        } else {
          setError(t("fw.preview.imageUnavailable"));
        }
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    setLoading(true);
    setError(null);
    setFit(true);
    setZoom(100);
    swapImage(null);

    void (async () => {
      const ext = extOf(name);
      const originalLimit = ext === "svg" ? SVG_MAX_BYTES : IMAGE_ORIGINAL_BYTES;
      // 超大图不整文件读进 WebView：直接让 Shell 解码成适配尺寸的 PNG。
      if (size !== null && size > originalLimit) {
        await loadShell();
        return;
      }
      try {
        const binary = await fsReadBinary(path, IMAGE_MAX_BYTES);
        if (cancelled) return;
        if (binary.truncated) {
          // 超过后端上限：只拿到前缀字节，不可能解码成完整图片。
          await loadShell();
          return;
        }
        const bytes = base64ToBytes(binary.base64);
        const blob = new Blob([bytes.buffer as ArrayBuffer], {
          type: binary.mime || "application/octet-stream",
        });
        const url = tracker.create(blob);
        if (!url) {
          await loadShell();
          return;
        }
        swapImage(url);
        setLoading(false);
      } catch {
        if (!cancelled) await loadShell();
      }
    })();

    return () => {
      cancelled = true;
      cancelledRef.current = true;
      const previous = activeUrlRef.current;
      if (previous) tracker.revoke(previous);
      activeUrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, name, size, revisionKey, reloadKey]);

  /**
   * 当前实际显示比例：适应窗口时按渲染宽度 / 原始宽度换算。
   * 大图适应后往往远小于 100%，直接从 100 起跳会让「缩小」反而变大。
   */
  const displayedZoom = (): number => {
    if (!fitRef.current) return zoomRef.current;
    const image = imgRef.current;
    if (!image || !image.naturalWidth) return 100;
    const width = image.getBoundingClientRect().width;
    return width > 0 ? (width / image.naturalWidth) * 100 : 100;
  };

  /** 按钮与 Ctrl+滚轮共用同一档位：以当前显示比例为基准增减 25%。 */
  const zoomStep = (delta: number) => {
    const base = Math.round(displayedZoom());
    const next = Math.min(400, Math.max(25, base + delta));
    // 适应态已经小于最小档位：再缩小没有意义，保持适应，避免「点缩小反而变大」。
    if (delta < 0 && base < 25) return;
    if (next === base) return;
    fitRef.current = false;
    zoomRef.current = next;
    setFit(false);
    setZoom(next);
  };

  const zoomByWheel = (direction: 1 | -1, event: WheelEvent) => {
    const image = imgRef.current;
    if (image) {
      const rect = image.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        zoomAnchor.current = {
          fx: (event.clientX - rect.left) / rect.width,
          fy: (event.clientY - rect.top) / rect.height,
          x: event.clientX,
          y: event.clientY,
        };
      }
    }
    zoomStep(direction * 25);
  };
  useCtrlWheelZoom(rootRef, zoomByWheel, { enabled: Boolean(src) && !loading });

  // 缩放后按图片内的同一相对位置回填滚动：指针指向的内容不会跑掉。
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    const viewport = viewportRef.current;
    const image = imgRef.current;
    if (!anchor || !viewport || !image || fit) return;
    const rect = image.getBoundingClientRect();
    viewport.scrollLeft += rect.left + anchor.fx * rect.width - anchor.x;
    viewport.scrollTop += rect.top + anchor.fy * rect.height - anchor.y;
  }, [zoom, fit]);

  // Blob 解码失败（不支持的编码/文件损坏）：仅回退一次到 Shell 解码。
  const onImageError = () => {
    if (fallbackTriedRef.current) {
      setError(t("fw.preview.imageUnavailable"));
      setLoading(false);
      return;
    }
    fallbackTriedRef.current = true;
    void fsPreviewImage(path)
      .then((url) => {
        if (cancelledRef.current) return;
        if (!url) {
          setError(t("fw.preview.imageUnavailable"));
          return;
        }
        const tracker = trackerRef.current!;
        const previous = activeUrlRef.current;
        if (previous) tracker.revoke(previous);
        activeUrlRef.current = url;
        setSrc(url);
        setError(null);
      })
      .catch((e) => {
        if (!cancelledRef.current) setError(errorMessage(e));
      });
  };

  if (loading) return <PreviewLoading label={t("fw.preview.loading")} />;
  if (error) {
    return (
      <PreviewError
        title={t("fw.preview.error", { error })}
        hint={t("fw.preview.fallbackOpen")}
        onRetry={() => setReloadKey((value) => value + 1)}
        retryLabel={t("common.retry")}
      />
    );
  }
  if (!src) return <PreviewError title={t("fw.preview.imageUnavailable")} hint={t("fw.preview.fallbackOpen")} />;

  const toggleFit = () => {
    setFit((value) => !value);
    setZoom(100);
  };

  return (
    <div ref={rootRef} className="fw-preview-image">
      <div
        ref={viewportRef}
        className="fw-preview-image-viewport"
        data-fit={fit ? "true" : "false"}
        onPointerDown={pan.onPointerDown}
        onPointerMove={pan.onPointerMove}
        onPointerUp={pan.onPointerUp}
        onPointerCancel={pan.onPointerCancel}
        onLostPointerCapture={pan.onLostPointerCapture}
        // 双击切换适应/原始比例。挂在滚动容器而不是 img 上：指针捕获会把 click 的
        // target 重定向到捕获元素，挂在容器上两种情况都能收到；拖拽后由 movedRef 守住。
        onDoubleClick={() => {
          if (!pan.movedRef.current) toggleFit();
        }}
      >
        <img
          ref={imgRef}
          src={src}
          alt={name}
          draggable={false}
          onError={onImageError}
          style={
            fit
              ? { maxWidth: "100%", maxHeight: "100%" }
              : { zoom: zoom / 100, maxWidth: "none", maxHeight: "none" }
          }
        />
      </div>
      <div className="fw-preview-hud" role="group" aria-label={t("fw.preview.zoomControls")}>
        <button
          type="button"
          className="fw-icon-btn"
          aria-label={t("fw.preview.zoomOut")}
          disabled={!fit && zoom <= 25}
          onClick={() => zoomStep(-25)}
        >
          <Minus size={13} aria-hidden="true" />
        </button>
        <span className="fw-preview-hud-value">{fit ? t("fw.preview.fit") : `${zoom}%`}</span>
        <button
          type="button"
          className="fw-icon-btn"
          aria-label={t("fw.preview.zoomIn")}
          disabled={!fit && zoom >= 400}
          onClick={() => zoomStep(25)}
        >
          <Plus size={13} aria-hidden="true" />
        </button>
        <span className="fw-preview-hud-sep" aria-hidden="true" />
        <button
          type="button"
          className={`fw-preview-hud-btn${fit ? " is-on" : ""}`}
          aria-pressed={fit}
          aria-label={t("fw.preview.fitAction")}
          data-tip={t("fw.preview.fitAction")}
          onClick={() => {
            setFit(true);
            setZoom(100);
          }}
        >
          <Maximize2 size={12} aria-hidden="true" />
          {/* 检查器里由 CSS 隐藏文字，只留图标（aria-label 在前）。 */}
          <span className="fw-preview-hud-label">{t("fw.preview.fitAction")}</span>
        </button>
        <button
          type="button"
          className={`fw-preview-hud-btn${!fit && zoom === 100 ? " is-on" : ""}`}
          aria-pressed={!fit && zoom === 100}
          aria-label={t("fw.preview.actualSize")}
          data-tip={t("fw.preview.actualSize")}
          onClick={() => {
            setFit(false);
            setZoom(100);
          }}
        >
          <Scan size={12} aria-hidden="true" />
          <span className="fw-preview-hud-label">{t("fw.preview.actualSize")}</span>
        </button>
      </div>
    </div>
  );
}
