//! 图片灯箱的底部工具栏：分组序号 / 列表错误 / 图片信息展示，以及缩放、
//! 适应窗口、实际尺寸、复制原图、另存为、关闭等操作按钮。
//! 从 ImageLightbox.tsx 拆出；只负责工具栏 DOM 渲染与事件转发，动作编排与
//! 异步链路由主组件及 useSaveActions 承担。

import { Copy, Download, Minus, Plus, Scan, SquareEqual, X } from "lucide-react";
import Spinner from "../ui/Spinner";
import type { ClipboardItem } from "../../lib/bridge";
import { formatBytes, type ClipSourceInfo } from "../../lib/clipboardUi";
import type { LargeImageState } from "./Media";
import type { View } from "./ImageLightbox.math";
import type { LightboxNaturalSize } from "./ImageLightbox.useZoomPan";

export interface ImageLightboxToolbarProps {
  multi: boolean;
  sequenceReady: boolean;
  index: number;
  totalCount: number;
  orderedLength: number;
  listLoading?: boolean;
  listError?: string;
  natural: LightboxNaturalSize | null;
  view: View;
  isFit: boolean;
  busy: boolean;
  viewState: LargeImageState;
  current: ClipboardItem;
  src: ClipSourceInfo;
  onZoomStep: (dir: 1 | -1) => void;
  onFit: (nw: number, nh: number) => void;
  onActual: () => void;
  onCopy: () => void;
  onSaveAs: () => void;
  onClose: () => void;
}

export default function ImageLightboxToolbar({
  multi,
  sequenceReady,
  index,
  totalCount,
  orderedLength,
  listLoading,
  listError,
  natural,
  view,
  isFit,
  busy,
  viewState,
  current,
  src,
  onZoomStep,
  onFit,
  onActual,
  onCopy,
  onSaveAs,
  onClose,
}: ImageLightboxToolbarProps) {
  return (
    <div className="clip-lightbox-bar">
      <div className="clip-lightbox-info">
        {multi && (
          <span className="clip-lightbox-counter" aria-live="polite">
            {/* 首屏序列未就绪时占位索引不是真实位置，不显示错误序号 */}
            {sequenceReady ? `${index + 1} / ${totalCount}` : `… / ${totalCount}`}
            {(listLoading || !sequenceReady) && orderedLength < totalCount && (
              <Spinner size={11} aria-hidden="true" />
            )}
          </span>
        )}
        {listError && (
          <span className="clip-lightbox-list-error" role="status">
            {listError}
          </span>
        )}
        {natural ? (
          <>
            <span>{natural.w}×{natural.h}</span>
            <span>PNG（存储格式）</span>
            <span>{formatBytes(current.byte_size)}</span>
            <span
              className="clip-lightbox-source"
              tabIndex={0}
              data-tip={`应用：${src.app}${src.appRaw ? `（来源进程 ${src.appRaw}）` : ""}${src.windowRaw ? ` · 窗口：${src.windowRaw}` : ""}`}
            >
              {src.window ? `${src.app} · ${src.window}` : src.app}
            </span>
          </>
        ) : (
          <span>{viewState === "loading" ? "读取图片信息…" : "无图片信息"}</span>
        )}
      </div>
      <div className="clip-lightbox-tools">
        <span className="clip-lightbox-zoom" aria-live="polite">
          {Math.round(view.s * 100)}%
        </span>
        <button
          type="button"
          className="icon-btn sm"
          data-tip="缩小"
          aria-label="缩小"
          disabled={!natural || busy}
          onClick={() => onZoomStep(-1)}
        >
          <Minus size={13} />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          data-tip="放大"
          aria-label="放大"
          disabled={!natural || busy}
          onClick={() => onZoomStep(1)}
        >
          <Plus size={13} />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          data-tip="适应窗口"
          aria-label="适应窗口"
          disabled={!natural || busy || isFit}
          onClick={() => natural && onFit(natural.w, natural.h)}
        >
          <Scan size={13} />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          data-tip="实际尺寸"
          aria-label="实际尺寸"
          disabled={!natural || busy || (!isFit && view.s === 1)}
          onClick={onActual}
        >
          <SquareEqual size={13} />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          data-tip="复制原图"
          aria-label="复制原图"
          disabled={viewState !== "ready" || busy}
          onClick={onCopy}
        >
          <Copy size={13} />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          data-tip="另存为"
          aria-label="另存为"
          disabled={viewState !== "ready" || busy}
          onClick={onSaveAs}
        >
          <Download size={13} />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          data-tip="关闭"
          aria-label="关闭预览"
          onClick={onClose}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}
