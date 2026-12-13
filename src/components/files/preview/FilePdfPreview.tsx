//! PDF 预览：本地 pdfjs-dist（随包打包，禁止 CDN / 禁止上传），
//! `fs_read_binary` 读取原始字节 → 逐页渲染到 canvas。
//!
//! 资源边界：只渲染当前页；切换页面/缩放/关闭时取消渲染任务并销毁文档，
//! 避免 worker 与页面位图泄漏。CMap/标准字体/WASM 走本地 `/pdfjs/` 资源。

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize, Minus, Plus, Rows3 } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { fsReadBinary } from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { useCtrlWheelZoom } from "../../../hooks/useCtrlWheelZoom";
import { usePointerPanScroll } from "../../../hooks/usePointerPanScroll";
import { errorMessage } from "../../../lib/errors";
import { formatSize } from "../../../lib/filesWorkspace/fileMeta";
import { PDF_MAX_BYTES } from "./previewKind";
import { base64ToBytes } from "./mediaToken";
import { ownsContentKey, previewOwnsOverlay } from "./keyboardOwnership";
import { PreviewError, PreviewLoading } from "./PreviewState";

interface Props {
  path: string;
  name: string;
  size: number | null;
  /** 版本键：同一路径的新版本必须销毁旧文档、重建 loading task。 */
  revisionKey?: string;
}

export default function FilePdfPreview({ path, size, revisionKey }: Props) {
  const { t } = useLocale();
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 大小超限是「策略拒绝」而不是解析失败：错误标题直接给可操作原因。 */
  const [tooLarge, setTooLarge] = useState(false);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<"page" | "width">("page");
  const [zoom, setZoom] = useState(100);
  const [rendering, setRendering] = useState(false);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [reloadKey, setReloadKey] = useState(0);
  /** 页码输入草稿：与真实页同步，非法输入回退到当前页。 */
  const [pageInput, setPageInput] = useState("1");

  const scrollRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pan = usePointerPanScroll();
  /** 权威页码的同步镜像：连续翻页/输入提交先推进它，避免闭包读到旧 state。 */
  const pageRef = useRef(1);
  /** 下一次渲染完成后回到页首：只有翻页/页码直达置位，缩放与窗口变化不置位。 */
  const pendingScrollRef = useRef(false);
  /** 渲染代际：旧页面的异步结果不得覆盖新页面的滚动位置。 */
  const renderSeqRef = useRef(0);

  useEffect(() => {
    setPageInput(String(page));
  }, [page]);

  /**
   * 页码变更的唯一入口：按钮、输入提交、PageUp/PageDown 都走这里。
   * 统一处理合法性、边界、去重（同一页不重渲染、不重置滚动）与输入草稿同步。
   */
  const goToPage = (next: number): boolean => {
    const total = Math.max(numPages, 1);
    const current = pageRef.current;
    const target = Number.isFinite(next)
      ? Math.min(Math.max(Math.trunc(next), 1), total)
      : current;
    if (target === current) {
      // 重复提交当前页：只把输入框恢复成有效值，不触发页面/滚动变化。
      setPageInput(String(current));
      return false;
    }
    pageRef.current = target;
    pendingScrollRef.current = true;
    setPage(target);
    setPageInput(String(target));
    return true;
  };

  const stepPage = (direction: -1 | 1): boolean => goToPage(pageRef.current + direction);

  /** 提交页码：空/非法恢复当前页；越界钳制；合法整数直达。 */
  const commitPageInput = () => {
    const parsed = Number.parseInt(pageInput, 10);
    if (!Number.isFinite(parsed)) {
      setPageInput(String(pageRef.current));
      return;
    }
    goToPage(parsed);
  };

  /**
   * 页码输入只改页码，不动缩放；Ctrl/⌘ + 滚轮与缩放按钮共用这一个档位。
   * zoom 是相对「适应页面/适应宽度」的百分比，25% 一档与按钮一致。
   */
  const zoomStep = (direction: 1 | -1) => {
    setZoom((value) => Math.min(400, Math.max(25, value + direction * 25)));
  };
  useCtrlWheelZoom(rootRef, zoomStep, { enabled: status === "ready" });

  // 竖向 gutter 预留宽度，offsetHeight 不扣横条。这样画布溢出不会反过来改变适应基准。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const width = el.clientWidth;
      const height = el.offsetHeight;
      setBox((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [status]);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;
    setStatus("loading");
    setError(null);
    setTooLarge(false);
    setProgress(null);
    setDoc(null);
    setNumPages(0);
    setPage(1);
    pageRef.current = 1;
    setPageInput("1");
    pendingScrollRef.current = false;
    // 新文档代际：旧文档的异步渲染结果一律作废。
    renderSeqRef.current += 1;
    setMode("page");
    setZoom(100);

    void (async () => {
      if (size !== null && size > PDF_MAX_BYTES) {
        setError(t("fw.preview.pdf.tooLarge", { size: formatSize(size) }));
        setTooLarge(true);
        setStatus("error");
        return;
      }
      try {
        const binary = await fsReadBinary(path, PDF_MAX_BYTES);
        if (cancelled) return;
        if (binary.truncated) {
          setError(t("fw.preview.pdf.tooLarge", { size: formatSize(binary.size) }));
          setTooLarge(true);
          setStatus("error");
          return;
        }
        const pdfjs = await import("pdfjs-dist");
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
        loadingTask = pdfjs.getDocument({
          data: base64ToBytes(binary.base64),
          useSystemFonts: true,
          cMapUrl: "/pdfjs/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "/pdfjs/standard_fonts/",
          wasmUrl: "/pdfjs/wasm/",
        });
        loadingTask.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
          if (!cancelled) setProgress(total > 0 ? loaded / total : null);
        };
        const loaded = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
        setNumPages(loaded.numPages);
        setDoc(loaded);
        setStatus("ready");
      } catch (e) {
        if (!cancelled) {
          setError(errorMessage(e));
          setStatus("error");
        }
      }
    })();

    return () => {
      cancelled = true;
      // 销毁 loading task 同时释放文档与 worker；幂等，不重复调用。
      void loadingTask?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, size, revisionKey, reloadKey]);

  // 逐页渲染：只画当前页；页面/尺寸/缩放变化先取消旧任务。
  useEffect(() => {
    if (!doc || status !== "ready") return;
    if (box.width <= 0 || box.height <= 0) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    const seq = ++renderSeqRef.current;
    setRendering(true);

    void (async () => {
      try {
        const pageProxy = await doc.getPage(page);
        if (cancelled) return;
        const base = pageProxy.getViewport({ scale: 1 });
        // 适应页面留一点内边距；适应宽度按可用宽度铺满。
        const scaleX = (box.width - 16) / base.width;
        const scaleY = (box.height - 16) / base.height;
        const baseScale = mode === "width" ? scaleX : Math.min(scaleX, scaleY);
        const scale = Math.max(0.05, Math.min(4, baseScale * (zoom / 100)));
        const viewport = pageProxy.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        renderTask = pageProxy.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
        // 代际校验：快速翻页时旧页面的结果不得改写当前页的滚动位置。
        if (cancelled || seq !== renderSeqRef.current) return;
        const el = scrollRef.current;
        if (el) {
          el.toggleAttribute("data-pannable", el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
        }
        if (pendingScrollRef.current) {
          pendingScrollRef.current = false;
          if (el) el.scrollTop = 0;
        }
        setRendering(false);
      } catch (e) {
        if (cancelled || seq !== renderSeqRef.current) return;
        pendingScrollRef.current = false;
        const name = (e as { name?: string } | null)?.name ?? "";
        if (name === "RenderingCancelledException") return;
        setError(errorMessage(e));
        setStatus("error");
        setRendering(false);
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, status, page, mode, zoom, box.width, box.height]);

  /**
   * PDF 专属翻页键（PageUp / PageDown）：只消费当前预览为最上层、且目标不是输入/
   * 媒体等自有键盘控件的按键。有纵向溢出时先滚动，到边界才翻页；一次按键只做一件事。
   */
  useEffect(() => {
    if (status !== "ready" || numPages <= 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "PageUp" && event.key !== "PageDown") return;
      if (ownsContentKey(event.target)) return;
      if (!previewOwnsOverlay(rootRef.current)) return;

      const direction = event.key === "PageDown" ? 1 : -1;
      const el = scrollRef.current;
      if (!el) {
        event.preventDefault();
        stepPage(direction);
        return;
      }
      const overflow = el.scrollHeight - el.clientHeight > 1;

      // 完整适应页面（无纵向溢出）直接翻页；有溢出但已到滚动边界也翻页。
      if (!overflow) {
        event.preventDefault();
        stepPage(direction);
        return;
      }

      const atTop = el.scrollTop <= 0;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      if ((direction === 1 && atBottom) || (direction === -1 && atTop)) {
        event.preventDefault();
        stepPage(direction);
        return;
      }

      // 保留正常阅读滚动：每次只走一屏，不顺手翻页。
      event.preventDefault();
      const delta = Math.max(40, el.clientHeight - 48);
      el.scrollTop = Math.min(
        el.scrollHeight - el.clientHeight,
        Math.max(0, el.scrollTop + direction * delta),
      );
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // stepPage 读 pageRef，无需把 page 放进依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, numPages]);

  if (status === "loading") {
    return (
      <PreviewLoading
        label={
          progress !== null
            ? t("fw.preview.pdf.loadingProgress", { percent: Math.round(progress * 100) })
            : t("fw.preview.loading")
        }
      />
    );
  }
  if (status === "error") {
    return (
      <PreviewError
        title={tooLarge ? error ?? t("fw.preview.pdf.tooLarge") : error ? t("fw.preview.error", { error }) : t("fw.preview.pdf.failed")}
        hint={t("fw.preview.fallbackOpen")}
        onRetry={tooLarge ? undefined : () => setReloadKey((value) => value + 1)}
        retryLabel={t("common.retry")}
      />
    );
  }

  return (
    <div ref={rootRef} className="fw-preview-pdf">
      <div
        className="fw-preview-pdf-bar"
        role="toolbar"
        aria-label={t("fw.preview.pdf.pageGroupAria")}
      >
        <div className="fw-preview-pdf-pages" role="group" aria-label={t("fw.preview.pdf.pageControlsAria")}>
          <span className="fw-preview-pdf-pages-label">{t("fw.preview.pdf.pageInput")}</span>
          <div className="fw-preview-pdf-page-group">
            <button
              type="button"
              className="fw-preview-pdf-page-step"
              aria-label={t("fw.preview.pdf.prevPage")}
              disabled={page <= 1}
              onClick={() => stepPage(-1)}
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
            <span className="sr-only" aria-live="polite">
              {t("fw.preview.pdf.pageOf", { page, total: numPages })}
            </span>
            <span className="fw-preview-pdf-page-number">
              <input
                className="fw-preview-pdf-page-input input-embedded"
                style={{ width: `${Math.max(2, String(numPages).length)}ch` }}
                type="text"
                inputMode="numeric"
                aria-label={t("fw.preview.pdf.pageInput")}
                value={pageInput}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setPageInput(event.target.value.replace(/[^\d]/g, "").slice(0, 6))}
                onBlur={commitPageInput}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                    event.preventDefault();
                    commitPageInput();
                  }
                }}
              />
              <span className="fw-preview-pdf-page-total">/ {numPages}</span>
            </span>
            <button
              type="button"
              className="fw-preview-pdf-page-step"
              aria-label={t("fw.preview.pdf.nextPage")}
              disabled={page >= numPages}
              onClick={() => stepPage(1)}
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="fw-preview-pdf-zoom">
          <button
            type="button"
            className={`fw-preview-hud-btn${mode === "width" && zoom === 100 ? " is-on" : ""}`}
            aria-pressed={mode === "width" && zoom === 100}
            aria-label={t("fw.preview.pdf.fitWidth")}
            data-tip={t("fw.preview.pdf.fitWidthHint")}
            onClick={() => {
              setMode("width");
              setZoom(100);
            }}
          >
            <Rows3 size={12} aria-hidden="true" />
            <span className="fw-preview-hud-label">{t("fw.preview.pdf.fitWidth")}</span>
          </button>
          <button
            type="button"
            className={`fw-preview-hud-btn${mode === "page" && zoom === 100 ? " is-on" : ""}`}
            aria-pressed={mode === "page" && zoom === 100}
            aria-label={t("fw.preview.pdf.fitPage")}
            data-tip={t("fw.preview.pdf.fitPageHint")}
            onClick={() => {
              setMode("page");
              setZoom(100);
            }}
          >
            <Maximize size={12} aria-hidden="true" />
            <span className="fw-preview-hud-label">{t("fw.preview.pdf.fitPage")}</span>
          </button>
          <span className="fw-preview-hud-sep" aria-hidden="true" />
          <button
            type="button"
            className="fw-icon-btn"
            aria-label={t("fw.preview.zoomOut")}
            disabled={zoom <= 25}
            onClick={() => zoomStep(-1)}
          >
            <Minus size={13} aria-hidden="true" />
          </button>
          <span
            className="fw-preview-pdf-zoom-value"
            data-zoom-state={zoom === 100 ? "fit" : "custom"}
            data-tip={t("fw.preview.zoom.relative")}
            aria-live="polite"
          >
            {zoom}%
          </span>
          {zoom === 100 ? null : (
            <span className="fw-preview-pdf-zoom-custom">{t("fw.preview.zoom.custom")}</span>
          )}
          <button
            type="button"
            className="fw-icon-btn"
            aria-label={t("fw.preview.zoomIn")}
            disabled={zoom >= 400}
            onClick={() => zoomStep(1)}
          >
            <Plus size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div
        className="fw-preview-pdf-scroll"
        ref={scrollRef}
        onPointerDown={(event) => {
          // 起手只接受 PDF 页面，留给原生滚动条自己的命中与拖动。
          if (event.target === canvasRef.current) pan.onPointerDown(event);
        }}
        onPointerMove={pan.onPointerMove}
        onPointerUp={pan.onPointerUp}
        onPointerCancel={pan.onPointerCancel}
        onLostPointerCapture={pan.onLostPointerCapture}
      >
        {rendering && (
          <span className="fw-preview-pdf-rendering" role="status">
            {t("fw.preview.pdf.rendering")}
          </span>
        )}
        <canvas ref={canvasRef} className="fw-preview-pdf-canvas" aria-label={t("fw.preview.pdf.canvasAria")} />
      </div>
    </div>
  );
}
