//! 开发事项详情右侧浮层抽屉（对齐原型 itemDrawerHtml：右贴全高、遮罩模糊、头/体/脚固定）。
//! 直接复用统一 `Dialog` 的 Portal、overlayStack（Esc 一次只关一层）、焦点陷阱与遮罩交互，
//! 仅通过外层 mask / panel class 覆盖定位与尺寸。外层 aria 名「事项详情弹窗」与内层唯一的
//! `aria-label="事项详情"` 内容容器区分开，避免可访问名称重复。

import type { ReactNode } from "react";
import { Dialog } from "../../../components/ui";

export default function ItemDetailDrawer({
  open,
  onClose,
  header,
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      pageNavigation
      onClose={onClose}
      title="事项详情"
      ariaLabel="事项详情弹窗"
      className="d1-item-drawer-mask"
      panelClassName="d1-item-drawer-panel"
      header={header}
      footer={footer}
      dismissOnScrim
    >
      {children}
    </Dialog>
  );
}
