//! 受控图片：只接受平台资产 ID（`va_…`），通过后端 `collab_asset_read` 取内容。
//! 不读取任意本地路径、不加载外部 URL。

import { useEffect, useState, type CSSProperties } from "react";
import { ImageOff } from "lucide-react";
import Spinner from "../../ui/Spinner";
import { assetDataUrl, collabAssetRead } from "../../../lib/collab";
import { errorMessage } from "../../../lib/errors";

export interface AssetImageProps {
  assetId: string;
  documentId?: string;
  alt: string;
  className?: string;
  style?: CSSProperties;
  onNaturalSize?: (width: number, height: number) => void;
}

export default function AssetImage({
  assetId,
  documentId,
  alt,
  className,
  style,
  onNaturalSize,
}: AssetImageProps) {
  const [image, setImage] = useState<{ id: string; documentId?: string; src: string; width?: number | null; height?: number | null } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setImage(null);
    setError("");
    if (!assetId.startsWith("va_")) {
      setError("未选择图片资产");
      return;
    }
    (documentId ? collabAssetRead(assetId, documentId) : collabAssetRead(assetId))
      .then((content) => {
        if (!cancelled) setImage({ id: assetId, documentId, src: assetDataUrl(content), width: content.width, height: content.height });
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [assetId, documentId]);

  useEffect(() => {
    if (image?.id === assetId && image.documentId === documentId && image.width && image.height) onNaturalSize?.(image.width, image.height);
  }, [assetId, documentId, image, onNaturalSize]);

  if (error) {
    return (
      <div className={`asset-image-fallback ${className ?? ""}`} style={style}>
        <ImageOff size={14} />
        <span>{error}</span>
      </div>
    );
  }
  if (!image || image.id !== assetId || image.documentId !== documentId) {
    return (
      <div className={`asset-image-fallback ${className ?? ""}`} style={style}>
        <Spinner size={14} />
        <span>加载图片…</span>
      </div>
    );
  }
  return (
    <img
      className={className}
      style={style}
      src={image.src}
      alt={alt}
      onError={() => setError("图片无法解码")}
      onLoad={(e) =>
        onNaturalSize?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)
      }
    />
  );
}
