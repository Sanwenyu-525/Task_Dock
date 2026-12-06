//! 从 `ClipboardLite.tsx` 拆出：列表内单个截图组行（封面栈 / 标题摘要 / 逐项粘贴 / 复制）。
//!
//! 纯展示 + 回调；封面数据由主骨架传入，本组件不补读封面、不发起 IPC。

import { Check, Copy, Layers, Play } from "lucide-react";
import type { ClipboardGroup } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { ClipboardThumb } from "../clipboard/Media";
import { groupDisplayName } from "./ClipboardLite.compute";

interface ClipboardLiteGroupRowProps {
  group: ClipboardGroup;
  /** 旧数据缺 cover_items 时的降级封面 itemId（无则 undefined）。 */
  legacyCover: string | undefined;
  copiedId: string | null;
  onPreview: (group: ClipboardGroup) => void;
  onPaste: (group: ClipboardGroup) => void;
  onCopy: (group: ClipboardGroup) => void;
}

export default function ClipboardLiteGroupRow({
  group: g,
  legacyCover,
  copiedId,
  onPreview,
  onPaste,
  onCopy,
}: ClipboardLiteGroupRowProps) {
  const { t } = useLocale();
  const coverItems = (g.cover_items ?? []).slice(0, 3);
  const name = groupDisplayName(g, t);

  return (
    <div className="cap-item cap-clip-row">
      <button
        type="button"
        className="cap-clip-hit"
        aria-label={t("capsule.clipboard.groupPreviewAria", { name })}
        onClick={() => onPreview(g)}
      >
        <span
          className={`cap-stack${coverItems.length > 0 ? " is-multi" : ""}`}
          aria-hidden="true"
        >
          {coverItems.length > 0 ? (
            coverItems.map((cover) => (
              <i key={cover.id}>
                <ClipboardThumb
                  itemId={cover.id}
                  hasThumb={cover.has_thumb}
                  size={26}
                />
              </i>
            ))
          ) : (
            <>
              <i>
                <Layers size={13} strokeWidth={1.8} />
              </i>
              <i />
              <i>
                {legacyCover ? (
                  <ClipboardThumb itemId={legacyCover} hasThumb size={46} />
                ) : null}
              </i>
            </>
          )}
        </span>
      </button>
      <button
        type="button"
        className="cap-main cap-clip-main"
        aria-label={t("capsule.clipboard.groupOpenAria", { name })}
        onClick={() => onPreview(g)}
      >
        <span className="cap-item-title" title={name}>
          {name}
        </span>
        <span className="cap-item-sub">
          {g.item_count > g.image_count
            ? t("capsule.clipboard.groupMetaTotal", {
                images: g.image_count,
                count: g.item_count,
              })
            : t("capsule.clipboard.groupMeta", { images: g.image_count })}
        </span>
      </button>
      {/* 逐项粘贴在复制左侧：与完整面板分组卡的操作顺序一致。 */}
      <button
        type="button"
        className="cap-mini is-icon"
        aria-label={t("capsule.clipboard.pasteGroupAria", { name })}
        data-tip={t("capsule.clipboard.pasteGroupTip")}
        onClick={() => onPaste(g)}
      >
        <Play size={13} strokeWidth={2} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={`cap-mini is-icon${copiedId === g.id ? " is-ok" : ""}`}
        aria-label={t("capsule.clipboard.copyGroupAria", { name })}
        onClick={() => void onCopy(g)}
      >
        {copiedId === g.id ? (
          <Check size={13} strokeWidth={2.6} aria-hidden="true" />
        ) : (
          <Copy size={13} strokeWidth={2} aria-hidden="true" />
        )}
      </button>
    </div>
  );
}
