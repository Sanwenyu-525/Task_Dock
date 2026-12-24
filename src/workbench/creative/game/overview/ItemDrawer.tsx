//! 制作事项详情抽屉：概览内点击事项行后打开，展示该事项的真实状态、阶段与更新时间；
//! 「在制作事项中打开」关闭抽屉后把定位交给父级 `onOpenItem`。

import { useRef } from "react";
import { ArrowRight, X } from "lucide-react";
import type { WorkspaceItem } from "../../../../lib/contracts/models";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { ITEM_STATUS_LABEL } from "../../../projectPanelText";
import { useFocusTrap, useOverlayLayer } from "../../../../components/ui";
import "./item-drawer.css";

interface ItemDrawerProps {
  item: WorkspaceItem | null;
  onClose: () => void;
  onOpenItem: (id: string) => void;
}

export default function ItemDrawer({ item, onClose, onOpenItem }: ItemDrawerProps) {
  const drawerRef = useRef<HTMLElement | null>(null);
  const open = Boolean(item);

  useOverlayLayer("drawer", open, onClose);
  useFocusTrap(open, drawerRef);

  if (!item) return null;

  const stage = item.stage.trim();
  const statusLabel = ITEM_STATUS_LABEL[item.status] ?? item.status;

  const openInItems = () => {
    onClose();
    onOpenItem(item.id);
  };

  return (
    <>
      <div className="go-drawer-scrim" aria-hidden="true" onMouseDown={onClose} />
      <section
        ref={drawerRef}
        className="go-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="go-drawer-title"
        tabIndex={-1}
      >
        <header className="go-drawer-head">
          <span className="go-drawer-kicker">制作事项</span>
          <button type="button" className="go-drawer-close" aria-label="关闭制作事项详情" onClick={onClose} data-tip="关闭">
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="go-drawer-body">
          <h2 id="go-drawer-title" className="go-drawer-title">{item.title}</h2>
          <div className="go-drawer-tags">
            <span className={`go-tag go-tag-item-${item.status}`}>{statusLabel}</span>
          </div>

          <dl className="go-drawer-facts">
            <div className="go-drawer-fact">
              <dt>所属阶段</dt>
              <dd>{stage || "未填写"}</dd>
            </div>
            <div className="go-drawer-fact">
              <dt>当前状态</dt>
              <dd>{statusLabel}</dd>
            </div>
            <div className="go-drawer-fact">
              <dt>最近更新</dt>
              <dd>{item.updatedAt ? formatLocalizedDateTime(item.updatedAt) : "未记录"}</dd>
            </div>
          </dl>
        </div>

        <footer className="go-drawer-foot">
          <button type="button" className="ws-btn ws-btn-primary" onClick={openInItems}>
            在制作事项中打开 <ArrowRight size={14} aria-hidden="true" />
          </button>
          <button type="button" className="ws-btn" onClick={onClose}>关闭</button>
        </footer>
      </section>
    </>
  );
}
