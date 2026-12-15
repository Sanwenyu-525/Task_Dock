//! 图片灯箱的舞台区块：加载/缺失/失败/就绪状态提示、预览图片与分组切换箭头。
//! 从 ImageLightbox.tsx 拆出；只负责舞台 DOM 渲染与事件转发，缩放几何由
//! useZoomPan 提供，分组切换由主组件编排。

import type { RefObject } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Spinner from "../ui/Spinner";
import type { LargeImageState } from "./Media";
import type { View } from "./ImageLightbox.math";

export interface ImageLightboxCanvasProps {
  stageRef: RefObject<HTMLDivElement | null>;
  imgRef: RefObject<HTMLImageElement | null>;
  viewState: LargeImageState;
  url: string | null;
  error: string;
  /** 图片 alt 文案：当前条目标题或缺省「剪贴板图片」。 */
  alt: string;
  view: View;
  multi: boolean;
  sequenceReady: boolean;
  index: number;
  totalCount: number;
  onImgLoad: () => void;
  onStageClick: (e: React.MouseEvent) => void;
  onDoubleClick: (e: React.MouseEvent) => void;
  goBy: (delta: -1 | 1) => void;
}

export default function ImageLightboxCanvas({
  stageRef,
  imgRef,
  viewState,
  url,
  error,
  alt,
  view,
  multi,
  sequenceReady,
  index,
  totalCount,
  onImgLoad,
  onStageClick,
  onDoubleClick,
  goBy,
}: ImageLightboxCanvasProps) {
  return (
    <div
      ref={stageRef}
      className={`clip-lightbox-stage${multi ? " multi" : ""}`}
      onClick={onStageClick}
      onDoubleClick={onDoubleClick}
    >
      {viewState === "loading" && (
        <div className="clip-lightbox-status" role="status">
          <Spinner size={18} aria-hidden="true" /> 正在加载原图…
        </div>
      )}
      {viewState === "missing" && (
        <div className="clip-lightbox-status">图片文件缺失或已被清理，无法预览</div>
      )}
      {viewState === "error" && (
        <div className="clip-lightbox-status">图片读取失败：{error}</div>
      )}
      {viewState === "ready" && (
        <img
          ref={imgRef}
          className="clip-lightbox-img"
          src={url ?? undefined}
          alt={alt}
          draggable={false}
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`,
          }}
          onLoad={onImgLoad}
        />
      )}
      {multi && (
        <>
          <button
            type="button"
            className="clip-lightbox-nav prev"
            data-clip-lightbox-nav
            data-tip="上一张"
            aria-label="上一张"
            disabled={sequenceReady && index === 0}
            onClick={(e) => {
              e.stopPropagation();
              goBy(-1);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <ChevronLeft size={20} />
          </button>
          <button
            type="button"
            className="clip-lightbox-nav next"
            data-clip-lightbox-nav
            data-tip="下一张"
            aria-label="下一张"
            disabled={sequenceReady && index >= totalCount - 1}
            onClick={(e) => {
              e.stopPropagation();
              goBy(1);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <ChevronRight size={20} />
          </button>
        </>
      )}
    </div>
  );
}
