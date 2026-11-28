//! 从 ClipboardLiteViews 拆出：二级视图统一外壳。
//! 职责：返回按钮 → 简短标题 → 完整页入口，内容滚动，底部操作条。
//! 外壳不发起 IPC、不订阅生命周期；标题/副标题/内容/底部操作条均由各视图传入。

import { ArrowLeft, ArrowUpRight } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { useDragRegion } from "../../lib/dragCursorSession";
import { PanelCloseButton } from "./PanelKit";

/** 二级视图通用回调：返回上一层、打开完整剪贴板页。 */
export interface LiteViewProps {
  onBack: () => void;
  onOpenFull: () => void;
}

export interface ClipboardLiteShellProps extends LiteViewProps {
  title: string;
  sub?: ReactNode;
  rootRef: RefObject<HTMLDivElement | null>;
  footer?: ReactNode;
  children: ReactNode;
}

/** 二级视图统一外壳：返回 → 简短标题 → 完整页入口，内容滚动，底部操作条。 */
export default function ClipboardLiteShell({
  title,
  sub,
  rootRef,
  onBack,
  onOpenFull,
  footer,
  children,
}: ClipboardLiteShellProps) {
  const headRef = useDragRegion<HTMLElement>();
  return (
    <div className="cap-clip-shell" ref={rootRef}>
      <header
        className="cap-head cap-clip-head ui-drag-surface ui-drag-session"
        ref={headRef}
        data-tauri-drag-region
      >
        <button
          type="button"
          className="cap-iconbtn cap-clip-back"
          aria-label="返回列表"
          data-tip-placement="bottom"
          onClick={onBack}
        >
          <ArrowLeft size={15} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <div className="cap-head-text cap-clip-head-text" data-tauri-drag-region>
          <span className="cap-title cap-clip-title" title={title} data-tauri-drag-region>
            {title}
          </span>
          {sub ? (
            <span className="cap-sub" data-tauri-drag-region>
              {sub}
            </span>
          ) : null}
        </div>
        <div className="cap-actions">
          <button
            type="button"
            className="cap-iconbtn"
            aria-label="打开完整剪贴板"
            data-tip-placement="bottom"
            onClick={onOpenFull}
          >
            <ArrowUpRight size={15} strokeWidth={2} aria-hidden="true" />
          </button>
          {/* 二级页面与一级面板共用同一个关闭入口：返回只退一层，X 收起整个面板 */}
          <PanelCloseButton label="关闭剪贴板面板" />
        </div>
      </header>
      <div className="cap-clip-body">{children}</div>
      {footer ? <div className="cap-foot cap-clip-foot">{footer}</div> : null}
    </div>
  );
}
