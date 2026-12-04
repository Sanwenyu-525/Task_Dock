//! 目录缩略图只渲染静态演示素材，不加载交互适配器或任何运行时依赖。
import { CheckCircle2, Clipboard, FileText, Folder, Image, Layers, Pin, X } from "lucide-react";

import { t } from "../../../i18n";
import { PREVIEW_COMPONENT_ID } from "./componentIds";
import "./business-thumbnail.css";

export function businessCardThumbnail(componentId: string) {
  switch (componentId) {
    case PREVIEW_COMPONENT_ID.ClipboardGroupCard:
      return (
        <span className="cl-business-thumbnail" data-thumbnail="clipboard-group">
          <span className="cl-business-thumbnail-cover"><Image size={20} /></span>
          <span className="cl-business-thumbnail-row">
            <Layers size={14} /><strong>{t("cl.preview.thumbnail.group")}</strong><span className="cl-business-thumbnail-count">2</span>
          </span>
        </span>
      );
    case PREVIEW_COMPONENT_ID.ClipboardItemCard:
      return (
        <span className="cl-business-thumbnail" data-thumbnail="clipboard-item">
          <span className="cl-business-thumbnail-row"><Clipboard size={14} /><strong>README.md</strong><Pin size={12} /></span>
          <span className="cl-business-thumbnail-snippet"># Task Dock</span>
        </span>
      );
    case PREVIEW_COMPONENT_ID.FileList:
      return (
        <span className="cl-business-thumbnail" data-thumbnail="file-list">
          <span className="cl-business-thumbnail-row"><Folder size={14} /><span>assets</span></span>
          <span className="cl-business-thumbnail-row"><FileText size={14} /><span>README.md</span></span>
          <span className="cl-business-thumbnail-row"><Image size={14} /><span>cover.png</span></span>
        </span>
      );
    case PREVIEW_COMPONENT_ID.ShelfPanel:
      return (
        <span className="cl-business-thumbnail" data-thumbnail="shelf">
          <span className="cl-business-thumbnail-row"><Layers size={14} /><strong>{t("cl.preview.thumbnail.shelf")}</strong></span>
          <span className="cl-business-thumbnail-tray"><Image size={18} /><FileText size={18} /><Folder size={18} /></span>
        </span>
      );
    case PREVIEW_COMPONENT_ID.Toast:
      return (
        <span className="cl-business-thumbnail" data-thumbnail="toast">
          <span className="cl-business-thumbnail-row"><CheckCircle2 size={16} /><strong>{t("cl.preview.thumbnail.toast")}</strong><X size={12} /></span>
        </span>
      );
    default:
      return null;
  }
}
