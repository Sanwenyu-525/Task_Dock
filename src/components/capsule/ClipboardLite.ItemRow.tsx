//! 从 `ClipboardLite.tsx` 拆出：列表内单个条目行（缩略图 / 类型色块 / 标题摘要 /
//! 复制 / 更多）与行下内联操作条。
//!
//! 纯展示 + 回调；行视图判定与色调映射复用 compute 纯函数，本组件不发起 IPC。
//! 胶囊面板容不下浮层菜单：收藏/置顶/复制并切换/删除放在行下展开的内联操作条。

import { useState } from "react";
import { ArrowUpRight, Check, Copy, MoreVertical, Pin, Star, Trash2 } from "lucide-react";
import type { ClipboardItem } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { ClipboardThumb } from "../clipboard/Media";
import { liteMeta, liteTitle, type ClipboardLiteView } from "./ClipboardLiteViews";
import { toneOfItem, viewOfItem } from "./ClipboardLite.compute";

interface ClipboardLiteItemRowProps {
  item: ClipboardItem;
  copiedId: string | null;
  busy?: boolean;
  onOpenView: (view: ClipboardLiteView) => void;
  onCopy: (id: string) => void;
  onCopySwitch: (item: ClipboardItem) => void;
  onToggleFlag: (item: ClipboardItem, flag: "favorite" | "pinned") => void;
  onRequestDelete: (item: ClipboardItem) => void;
}

export default function ClipboardLiteItemRow({
  item: it,
  copiedId,
  busy = false,
  onOpenView,
  onCopy,
  onCopySwitch,
  onToggleFlag,
  onRequestDelete,
}: ClipboardLiteItemRowProps) {
  const { t } = useLocale();
  const tone = toneOfItem(it);
  const Icon = tone.icon;
  const [open, setOpen] = useState(false);
  const actionsId = `clip-lite-actions-${it.id}`;
  const title = liteTitle(it);

  return (
    <>
      <div className="cap-item cap-clip-row" aria-busy={busy}>
        {it.has_image && it.has_thumb ? (
          <span className="cap-clip-thumb">
            <ClipboardThumb
              itemId={it.id}
              hasThumb
              size={46}
              onOpen={() => onOpenView({ kind: "image", item: it })}
            />
          </span>
        ) : (
          <span className={`cap-tile ${tone.cls}`} aria-hidden="true">
            <Icon size={17} strokeWidth={1.8} />
          </span>
        )}
        <button
          type="button"
          className="cap-main cap-clip-main"
          aria-label={t("capsule.clipboard.viewItemAria", { title })}
          onClick={() => onOpenView(viewOfItem(it))}
        >
          <span className="cap-item-title clip-2" title={title}>
            {title}
          </span>
          <span className="cap-item-sub">
            {liteMeta(it)}
            {it.favorite && (
              <Star
                size={11}
                strokeWidth={0}
                fill="currentColor"
                className="cap-clip-flag"
                aria-label={t("capsule.clipboard.favoriteTag")}
              />
            )}
            {it.pinned && (
              <Pin
                size={11}
                strokeWidth={1.9}
                className="cap-clip-flag"
                aria-label={t("capsule.clipboard.pinnedTag")}
              />
            )}
          </span>
        </button>
        <button
          type="button"
          className={`cap-mini is-icon${copiedId === it.id ? " is-ok" : ""}`}
          aria-label={t("capsule.clipboard.copyItemAria", { title })}
          disabled={busy}
          onClick={() => void onCopy(it.id)}
        >
          {copiedId === it.id ? (
            <Check size={13} strokeWidth={2.6} aria-hidden="true" />
          ) : (
            <Copy size={13} strokeWidth={2} aria-hidden="true" />
          )}
        </button>
        {/* 行尾第二个按钮打开行下内联操作条：不新增浮层菜单，也不把四个动作挤进 340px 行尾 */}
        {/* 分体入口：复制按钮行为不变，右侧箭头直接打开「复制或粘贴到目标窗口」 */}
        <button
          type="button"
          className="cap-mini is-icon"
          aria-label={t("capsule.clipboard.copySwitchAria")}
          data-tip={t("capsule.clipboard.copySwitchAria")}
          disabled={busy}
          onClick={() => onCopySwitch(it)}
        >
          <ArrowUpRight size={13} strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`cap-mini is-icon${open ? " is-open" : ""}`}
          aria-label={t("capsule.clipboard.moreAria", { title })}
          aria-expanded={open}
          aria-controls={actionsId}
          data-tip={t("capsule.clipboard.moreTip")}
          disabled={busy}
          onClick={() => setOpen((v) => !v)}
        >
          <MoreVertical size={13} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div
          className="cap-clip-more"
          id={actionsId}
          role="group"
          aria-label={t("capsule.clipboard.actionsAria", { title })}
        >
          <button
            type="button"
            className="cap-mini"
            disabled={busy}
            onClick={() => onToggleFlag(it, "favorite")}
          >
            <Star
              size={12}
              strokeWidth={it.favorite ? 0 : 1.9}
              fill={it.favorite ? "currentColor" : "none"}
              aria-hidden="true"
            />
            {t(it.favorite ? "capsule.clipboard.unfavorite" : "capsule.clipboard.favorite")}
          </button>
          <button
            type="button"
            className="cap-mini"
            disabled={busy}
            onClick={() => onToggleFlag(it, "pinned")}
          >
            <Pin size={12} strokeWidth={1.9} aria-hidden="true" />
            {t(it.pinned ? "capsule.clipboard.unpin" : "capsule.clipboard.pin")}
          </button>
          <button
            type="button"
            className="cap-mini is-danger"
            disabled={busy}
            onClick={() => {
              setOpen(false);
              onRequestDelete(it);
            }}
          >
            <Trash2 size={12} strokeWidth={1.9} aria-hidden="true" />
            {t("capsule.clipboard.delete")}
          </button>
        </div>
      )}
    </>
  );
}
