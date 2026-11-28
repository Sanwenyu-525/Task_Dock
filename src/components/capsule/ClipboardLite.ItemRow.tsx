//! 从 `ClipboardLite.tsx` 拆出：列表内单个条目行（缩略图 / 类型色块 / 标题摘要 /
//! 复制 / 复制并切换）。
//!
//! 纯展示 + 回调；行视图判定与色调映射复用 compute 纯函数，本组件不发起 IPC。

import { ArrowUpRight, Check, Copy } from "lucide-react";
import type { ClipboardItem } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { ClipboardThumb } from "../clipboard/Media";
import { liteMeta, liteTitle, type ClipboardLiteView } from "./ClipboardLiteViews";
import { toneOfItem, viewOfItem } from "./ClipboardLite.compute";

interface ClipboardLiteItemRowProps {
  item: ClipboardItem;
  copiedId: string | null;
  onOpenView: (view: ClipboardLiteView) => void;
  onCopy: (id: string) => void;
  onCopySwitch: (item: ClipboardItem) => void;
}

export default function ClipboardLiteItemRow({
  item: it,
  copiedId,
  onOpenView,
  onCopy,
  onCopySwitch,
}: ClipboardLiteItemRowProps) {
  const { t } = useLocale();
  const tone = toneOfItem(it);
  const Icon = tone.icon;

  return (
    <div className="cap-item cap-clip-row">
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
        aria-label={t("capsule.clipboard.viewItemAria", { title: liteTitle(it) })}
        onClick={() => onOpenView(viewOfItem(it))}
      >
        <span className="cap-item-title clip-2" title={liteTitle(it)}>
          {liteTitle(it)}
        </span>
        <span className="cap-item-sub">{liteMeta(it)}</span>
      </button>
      <button
        type="button"
        className={`cap-mini is-icon${copiedId === it.id ? " is-ok" : ""}`}
        aria-label={t("capsule.clipboard.copyItemAria", { title: liteTitle(it) })}
        onClick={() => void onCopy(it.id)}
      >
        {copiedId === it.id ? (
          <Check size={13} strokeWidth={2.6} aria-hidden="true" />
        ) : (
          <Copy size={13} strokeWidth={2} aria-hidden="true" />
        )}
      </button>
      {/* 分体入口：复制按钮行为不变，右侧箭头直接打开「复制或粘贴到…」。
          箭头表示「跳转到其他窗口」，不是折叠/展开；行高由既有行样式决定。 */}
      <button
        type="button"
        className="cap-mini is-icon"
        aria-label={t("capsule.clipboard.copySwitchAria")}
        data-tip={t("capsule.clipboard.copySwitchAria")}
        onClick={() => onCopySwitch(it)}
      >
        <ArrowUpRight size={13} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}
