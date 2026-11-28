//! 从 ClipboardWorkspace 拆出：宽窗口/外壳宿主下的右栏「所选内容预览」面板。
//!
//! 纯展示：条目、来源、正文截断/完整正文、图片预览、文件清单与事实行由父组件算好传入；
//! 关闭预览、打开完整详情、看图、复制、打开链接、定位文件走父组件回调。
//! 宿主元素（pageDetailHost）由父组件提供，本组件只负责接入 WorkbenchDetailHostProvider。

import { Copy, Pin, Star, X } from "lucide-react";
import type { ClipboardItem } from "../../lib/bridge";
import { clipboardTime, fileBaseName, fileDirName, formatBytes, kindLabel, type ClipSourceInfo } from "../../lib/clipboardUi";
import { fileTypeFromName } from "../../lib/fileTypeUi";
import { ClipboardHeroImage } from "./Media";
import {
  WorkbenchDetailFacts,
  WorkbenchDetailHostProvider,
  WorkbenchPageDetail,
} from "../../workbench/pageDetail";

export interface ClipboardWorkspaceRailDetailProps {
  host: HTMLElement | null;
  railItem: ClipboardItem;
  railSource: ClipSourceInfo | null;
  railText: string;
  onClosePreview: () => void;
  onOpenDetail: () => void;
  onOpenImage: () => void;
  onCopy: () => void;
  onOpenUrl: () => void;
  onRevealFile: (path: string) => void;
}

export default function ClipboardWorkspaceRailDetail({
  host,
  railItem,
  railSource,
  railText,
  onClosePreview,
  onOpenDetail,
  onOpenImage,
  onCopy,
  onOpenUrl,
  onRevealFile,
}: ClipboardWorkspaceRailDetailProps) {
  return (
    <WorkbenchDetailHostProvider host={host}>
      <WorkbenchPageDetail
        title="所选内容预览"
        actions={
          <div className="clip-rail-actions">
            <button
              type="button"
              className="icon-btn sm"
              data-tip="关闭预览（仅收起右栏，不影响批量选择）"
              aria-label="关闭预览"
              onClick={onClosePreview}
            >
              <X size={12} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={onOpenDetail}
            >
              完整详情
            </button>
          </div>
        }
      >
        <div className="clip-rail-head">
          <span className={`clip-rail-kind kind-${railItem.kind}`}>
            {kindLabel(railItem.kind)}
          </span>
          {railItem.kind === "image" && railItem.image_width && railItem.image_height ? (
            <span className="clip-rail-dim">
              {railItem.image_width} × {railItem.image_height}
            </span>
          ) : null}
          {(railItem.pinned || railItem.favorite) && (
            <span className="clip-rail-flags">
              {railItem.pinned && (
                <em data-tip="已置顶">
                  <Pin size={11} aria-hidden="true" />
                </em>
              )}
              {railItem.favorite && (
                <em className="favorite" data-tip="已收藏">
                  <Star size={11} aria-hidden="true" />
                </em>
              )}
            </span>
          )}
        </div>
        {railItem.kind === "image" && (
          <div
            className={`clip-rail-hero-media ${
              railItem.image_height && railItem.image_width && railItem.image_height > railItem.image_width * 1.2
                ? "is-tall"
                : ""
            }`}
          >
            <ClipboardHeroImage
              itemId={railItem.id}
              hasThumb={railItem.has_thumb}
              enabled
              onOpen={onOpenImage}
              label="查看原图"
            />
          </div>
        )}
        {railItem.title && <p className="wb-detail-title"><span>{railItem.title}</span></p>}
        {railItem.kind === "text" || railItem.kind === "html" ? (
          <div className="clip-rail-text" role="document">
            {railText || "（无文本内容）"}
          </div>
        ) : (
          railItem.preview &&
          railItem.kind !== "image" && <p className="wb-detail-desc">{railItem.preview}</p>
        )}
        {railItem.file_paths.length > 0 && (
          <div className="clip-rail-files" aria-label="文件清单">
            {railItem.file_paths.slice(0, 6).map((path, index) => {
              const type = fileTypeFromName(path);
              const FileIcon = type.icon;
              return (
                <div className="clip-rail-file" key={`${path}-${index}`}>
                  <FileIcon
                    size={13}
                    className={`file-tone-${type.tone} clip-file-icon`}
                    aria-hidden="true"
                  />
                  <span className="clip-rail-file-text">
                    <span className="clip-rail-file-name">{fileBaseName(path)}</span>
                    <span className="clip-rail-file-meta">{type.label}</span>
                    <span className="clip-rail-file-path" data-tip={path}>{fileDirName(path)}</span>
                  </span>
                </div>
              );
            })}
            {railItem.file_paths.length > 6 && (
              <div className="clip-rail-file-more">
                还有 {railItem.file_paths.length - 6} 个文件
              </div>
            )}
            <p className="clip-side-hint">仅记录路径，删除历史不会删除本地文件。</p>
          </div>
        )}
        <WorkbenchDetailFacts
          rows={[
            {
              label: "来源",
              value: railSource
                ? `${railSource.app}${railSource.window ? ` · ${railSource.window}` : ""}`
                : railItem.source_title || "未知来源",
            },
            { label: "类型", value: kindLabel(railItem.kind) },
            ...(railItem.kind === "image" && railItem.image_width && railItem.image_height
              ? [{ label: "分辨率", value: `${railItem.image_width} × ${railItem.image_height}` }]
              : []),
            { label: "内容大小", value: formatBytes(railItem.byte_size) },
            { label: "记录时间", value: clipboardTime(railItem.last_seen_at) },
            { label: "使用次数", value: `${railItem.copy_count}` },
            {
              label: "整理状态",
              value: [
                railItem.pinned ? "已置顶" : null,
                railItem.favorite ? "已收藏" : null,
              ].filter(Boolean).join(" · ") || "未整理",
            },
          ]}
        />
        <div className="wb-detail-actions">
          <button type="button" className="btn sm primary" onClick={onCopy}>
            <Copy size={11} aria-hidden="true" /> 复制
          </button>
          {railItem.kind === "image" && (
            <button
              type="button"
              className="btn sm"
              onClick={onOpenImage}
              data-tip="在灯箱中查看原图"
            >
              查看原图
            </button>
          )}
          {railItem.kind === "url" && (
            <button
              type="button"
              className="btn sm"
              onClick={onOpenUrl}
              data-tip="用系统默认浏览器打开"
            >
              在浏览器打开
            </button>
          )}
          {railItem.file_paths.length > 0 && (
            <button
              type="button"
              className="btn sm"
              onClick={() => onRevealFile(railItem.file_paths[0])}
              data-tip="在资源管理器中定位第一个文件"
            >
              定位文件
            </button>
          )}
        </div>
      </WorkbenchPageDetail>
    </WorkbenchDetailHostProvider>
  );
}
