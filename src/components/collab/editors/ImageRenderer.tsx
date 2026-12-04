//! 图片文档的只读渲染器（预览模式）。
//!
//! 只显示原图与标注层：没有导入、删除、修改、保存入口，也不触发任何 IPC 写入。
//! 编辑能力由 `ImageAnnotator` 单独提供，二者不共用可写状态。

import { useCallback, useEffect, useMemo, useState } from "react";
import { ImageOff, ImagePlus } from "lucide-react";
import { collabVisualAssetList, type VisualDocument } from "../../../lib/collab";
import AnnotationRenderer from "./AnnotationRenderer";
import AssetImage from "./AssetImage";
import type { VisualDraftSnapshot } from "./visual-edit-session";
import { parseAnnotationContent } from "./annotation-types";
import "./image-annotator.css";

export default function ImageRenderer({ doc, previewImage }: { doc: VisualDocument; previewImage?: VisualDraftSnapshot["previewImage"] }) {
  const content = useMemo(
    () => parseAnnotationContent(doc.sourceContent),
    [doc.sourceContent],
  );
  const annotate = doc.kind === "bug_annotation";
  const [associated, setAssociated] = useState<{ docId: string; assetId?: string; error?: string }>();
  const directAsset = content.assetId || (doc.previewAsset?.startsWith("va_") ? doc.previewAsset : undefined);
  const assetId = directAsset ?? (associated?.docId === doc.id ? associated.assetId : undefined);
  const [measured, setMeasured] = useState<{ assetId: string; w: number; h: number }>();
  const onNaturalSize = useCallback((w: number, h: number) => {
    if (assetId && w > 0 && h > 0) setMeasured((existing) => existing?.assetId === assetId &&
      existing.w === w && existing.h === h ? existing : { assetId, w, h });
  }, [assetId]);

  useEffect(() => {
    if (directAsset || previewImage) return;
    let current = true;
    void collabVisualAssetList(doc.projectId, doc.id).then(
      ([asset]) => { if (current) setAssociated({ docId: doc.id, assetId: asset?.id }); },
      () => { if (current) setAssociated({ docId: doc.id, error: "无法读取此文档关联的图片。" }); },
    );
    return () => { current = false; };
  }, [directAsset, doc.id, doc.projectId, doc.revision, previewImage]);

  const natural = measured?.assetId === assetId ? measured : undefined;
  const width = previewImage?.width ?? natural?.w ?? content.width;
  const height = previewImage?.height ?? natural?.h ?? content.height;
  // Preserve previously authored annotation coordinates, even if their old canvas was different.
  const markerWidth = content.width ?? width;
  const markerHeight = content.height ?? height;

  if (!assetId && !previewImage) {
    return (
      <div className="image-annotator-empty" data-testid="image-renderer-empty">
        <ImagePlus size={28} />
        <strong>还没有图片</strong>
        <p>
          {associated?.docId === doc.id && associated.error ? associated.error
            : content.image ? "旧版路径没有可读取的受控资产。"
            : annotate ? "该文档尚未导入图片；切换到「编辑」后可以导入并标注。"
            : "该静态图片文档没有可读取的原图。"}
        </p>
      </div>
    );
  }

  return (
    <div className="image-annotator is-readonly" data-testid="image-renderer">
      <div className="image-annotator-stage">
        <div
          className="image-annotator-canvas"
          style={width && height ? { aspectRatio: `${width} / ${height}` } : undefined}
        >
          {previewImage ? <img src={previewImage.src} alt={doc.title} className="image-annotator-image" />
            : assetId && <AssetImage assetId={assetId} documentId={doc.id} onNaturalSize={onNaturalSize}
              alt={doc.title} className="image-annotator-image" />}
          {annotate && markerWidth && markerHeight ? (
            <AnnotationRenderer
              width={markerWidth}
              height={markerHeight}
              annotations={content.annotations}
            />
          ) : null}
        </div>
        <div className="collab-muted">
          {width && height ? `${width}×${height}` : "尺寸未知"}
          {annotate ? ` · ${content.annotations.length} 条标注` : ""} · 只读预览
        </div>
      </div>
      {!annotate ? null : content.annotations.length ? (
        <ul className="image-annotation-readonly-list" aria-label="标注说明列表">
          {content.annotations.map((annotation, index) => (
            <li key={`${annotation.shape}-${index}`}>
              <span className="collab-muted">#{index + 1} {annotation.shape}</span>
              <span>{annotation.note || "（无说明）"}</span>
              <span className="collab-muted">严重程度：{annotation.severity}</span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="collab-muted">
          <ImageOff size={14} /> 该图片还没有标注。
        </div>
      )}
    </div>
  );
}
