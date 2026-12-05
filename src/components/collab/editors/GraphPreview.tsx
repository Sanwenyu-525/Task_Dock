//! Preview and export use the same Rust renderer. Display SVG only as an image,
//! never as injected document markup. Zoom changes placement, not the SVG canvas.

import { useEffect, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { collabGraphRenderPreview } from "../../../lib/collabGraphRender";
import { useCtrlWheelZoom } from "../../../hooks/useCtrlWheelZoom";

interface GraphPreviewProps {
  sourceContent: string;
  fitContent?: boolean;
  showToolbar?: boolean;
}

type RenderResult =
  | { source: string; svg: string; width: number }
  | { source: string; error: string };

function contentWidth(svg: string) {
  // Read the intrinsic width emitted by this renderer; no client geometry/layout.
  const width = Number(/^<svg [^>]*\bwidth="([0-9.]+)"/.exec(svg)?.[1]);
  return Number.isFinite(width) && width > 0 ? width : 720;
}

export default function GraphPreview({ sourceContent, fitContent = false, showToolbar = true }: GraphPreviewProps) {
  const [zoom, setZoom] = useState(1);
  const [result, setResult] = useState<RenderResult | null>(null);
  const [retry, setRetry] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    void collabGraphRenderPreview(sourceContent).then(
      (svg) => {
        if (current) setResult({ source: sourceContent, svg, width: contentWidth(svg) });
      },
      () => {
        if (current) setResult({ source: sourceContent, error: "无法渲染图表预览" });
      },
    );
    return () => { current = false; };
  }, [sourceContent, retry]);

  const current = result?.source === sourceContent ? result : null;

  /** 按钮与 Ctrl/⌘ + 滚轮共用同一档位：40%–200%，10% 一步。 */
  const zoomStep = (direction: 1 | -1) => {
    setZoom((value) => Math.min(2, Math.max(0.4, Number((value + direction * 0.1).toFixed(2)))));
  };
  // 静态预览（showToolbar=false）没有缩放按钮，但同样要接管 Ctrl/⌘ + 滚轮，
  // 否则 WebView 会把整页缩放掉。
  useCtrlWheelZoom(rootRef, zoomStep, { enabled: Boolean(current) });

  return (
    <div ref={rootRef} className={fitContent ? "collab-graph-wrap collab-graph-fit" : "collab-graph-wrap"}>
      {showToolbar && (
        <div className="collab-viewer-toolbar">
          <button
            className="btn ghost small collab-zoom-action"
            aria-label="缩小"
            data-tip="缩小"
            onClick={() => zoomStep(-1)}
          >
            <Minus size={14} />
          </button>
          <span className="collab-zoom-label">{Math.round(zoom * 100)}%</span>
          <button
            className="btn ghost small collab-zoom-action"
            aria-label="放大"
            data-tip="放大"
            onClick={() => zoomStep(1)}
          >
            <Plus size={14} />
          </button>
          <button type="button" className="btn ghost small collab-zoom-action" aria-label="重置缩放" data-tip="重置缩放" onClick={() => setZoom(1)}>
            <RotateCcw size={14} />
          </button>
        </div>
      )}
      <div className="collab-graph-scroll">
        {!current ? <span className="collab-muted" role="status">正在渲染图表…</span> : "error" in current ? (
          <div role="alert">
            {current.error}
            <button type="button" className="btn ghost small" onClick={() => { setResult(null); setRetry((n) => n + 1); }}>
              重试
            </button>
          </div>
        ) : (
          <img
            className="collab-graph"
            alt="结构化图表"
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(current.svg)}`}
            style={fitContent
              ? { width: `${Math.round(zoom * 100)}%`, maxWidth: current.width * zoom, height: "auto", marginInline: "auto" }
              : { width: current.width * zoom, maxWidth: "none", height: "auto" }}
          />
        )}
      </div>
    </div>
  );
}
