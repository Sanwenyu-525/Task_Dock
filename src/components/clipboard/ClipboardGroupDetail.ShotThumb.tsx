//! 从 ClipboardGroupDetail 拆出：双列网格里的单张图片卡片缩略图按钮。
//! 优先 640px 预览，192px 缩略图只在预览不可用时兜底；预览与缩略图都按可视区懒加载，
//! 未进入视口不发 IPC。本组件不自行发起灯箱以外的行为，打开大图由父级回调。

import { Image as ImageIcon } from "lucide-react";
import { useInViewport, usePreviewImage, useThumbnail } from "./Media";

export interface ShotThumbProps {
  itemId: string;
  hasImage: boolean;
  hasThumb: boolean;
  label: string;
  disabled?: boolean;
  onOpen: () => void;
}

/**
 * 卡片宽度跟随列宽，实测 125% 缩放下约 400+ CSS px / 520 设备像素，直接放大
 * 192px 缩略图会明显发虚；预览就绪或加载中都不请求缩略图，避免每张卡片两条图像 IPC。
 */
export default function ShotThumb({
  itemId,
  hasImage,
  hasThumb,
  label,
  disabled,
  onOpen,
}: ShotThumbProps) {
  const [ref, visible] = useInViewport<HTMLButtonElement>();
  // 没有原图就没有预览可生成，只能直接退到缩略图。
  const preview = usePreviewImage(itemId, hasImage && visible);
  const previewReady = preview.state === "ready";
  const previewPending = hasImage && visible && preview.state === "loading";
  // 预览就绪或仍在加载时不请求缩略图，避免每张卡片两条图像 IPC。
  const thumb = useThumbnail(itemId, hasThumb && visible && !previewReady && !previewPending);
  const src = previewReady ? preview.url : thumb;
  return (
    <button
      ref={ref}
      type="button"
      className="clip-shot-open"
      disabled={disabled}
      data-tip="点击查看大图"
      aria-label={label}
      data-preview-state={preview.state}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      // Enter/Space 只在缩略图上生效，不再冒泡触发外层行为
      onKeyDown={(e) => e.stopPropagation()}
    >
      {src ? (
        <img className="clip-shot-img" src={src} alt="" loading="lazy" draggable={false} />
      ) : (
        <span className="clip-shot-img clip-shot-placeholder">
          <ImageIcon size={18} />
        </span>
      )}
    </button>
  );
}
