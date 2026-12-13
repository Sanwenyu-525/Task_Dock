//! PDF 预览工具栏：页码跳转、适应宽度/整页与缩放；渲染与滚动仍在容器里。

import { ChevronLeft, ChevronRight, Maximize, Minus, Plus, Rows3 } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";

interface Props {
  page: number;
  numPages: number;
  pageInput: string;
  mode: "page" | "width";
  zoom: number;
  onStepPage: (delta: -1 | 1) => void;
  onPageInputChange: (value: string) => void;
  onCommitPageInput: () => void;
  onFitWidth: () => void;
  onFitPage: () => void;
  onZoomStep: (delta: -1 | 1) => void;
}

export default function PdfPreviewToolbar(props: Props) {
  const { t } = useLocale();
  const {
    page,
    numPages,
    pageInput,
    mode,
    zoom,
    onStepPage,
    onPageInputChange,
    onCommitPageInput,
    onFitWidth,
    onFitPage,
    onZoomStep,
  } = props;

  return (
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
          onClick={() => onStepPage(-1)}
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
            onChange={(event) => onPageInputChange(event.target.value.replace(/[^\d]/g, "").slice(0, 6))}
            onBlur={onCommitPageInput}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                onCommitPageInput();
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
          onClick={() => onStepPage(1)}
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
        onClick={onFitWidth}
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
        onClick={onFitPage}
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
        onClick={() => onZoomStep(-1)}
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
        onClick={() => onZoomStep(1)}
      >
        <Plus size={13} aria-hidden="true" />
      </button>
    </div>
  </div>
  );
}
