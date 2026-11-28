//! 从 ClipboardGroupDetail 拆出：详情页头部（返回按钮、分组标题、置顶/收藏/删除分组操作）。
//! 头部只负责展示与把点击交回父级分发；不自行发起 IPC。返回按钮的 ref 由父级持有，
//! 用于离场动画结束后焦点回退。

import { ArrowLeft, Pin, Star, Trash2 } from "lucide-react";
import type { RefObject } from "react";
import type { ClipboardGroup } from "../../lib/bridge";

export interface ClipboardGroupDetailHeaderProps {
  group: ClipboardGroup;
  backRef: RefObject<HTMLButtonElement | null>;
  onBack: () => void;
  onToggle: (flag: "favorite" | "pinned") => void;
  onDeleteKeep: () => void;
}

export default function ClipboardGroupDetailHeader({
  group,
  backRef,
  onBack,
  onToggle,
  onDeleteKeep,
}: ClipboardGroupDetailHeaderProps) {
  return (
    <div className="clip-detail-head">
      <button
        className="icon-btn sm"
        onClick={onBack}
        data-tip="返回"
        aria-label="返回分组列表"
        ref={backRef}
      >
        <ArrowLeft size={13} />
      </button>
      <span className="clip-group-title" title={group.name}>{group.name}</span>
      <div className="clip-detail-actions">
        <button
          className={`icon-btn sm ${group.pinned ? "active" : ""}`}
          data-tip={group.pinned ? "取消置顶" : "置顶分组"}
          aria-label={group.pinned ? "取消置顶" : "置顶分组"}
          aria-pressed={group.pinned}
          onClick={() => onToggle("pinned")}
        >
          <Pin size={12} />
        </button>
        <button
          className={`icon-btn sm ${group.favorite ? "active" : ""}`}
          data-tip={group.favorite ? "取消收藏" : "收藏分组"}
          aria-label={group.favorite ? "取消收藏" : "收藏分组"}
          aria-pressed={group.favorite}
          onClick={() => onToggle("favorite")}
        >
          <Star size={12} />
        </button>
        <button
          className="icon-btn sm danger-ghost"
          data-tip="删除分组（保留条目）"
          aria-label="删除分组（保留条目）"
          onClick={onDeleteKeep}
        >
          <Trash2 size={12} />
        </button>
      </div>
    </div>
  );
}
