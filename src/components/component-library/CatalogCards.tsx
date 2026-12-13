import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { t } from "../../i18n";
import { DropdownMenu } from "../ui";
import type { DropdownMenuItem } from "../ui/DropdownMenu";
import type { CatalogAsset } from "./catalogModel";
import { typeLabel, previewLabel, statusKey } from "./catalogLabels";
import { previewEntryForAsset } from "./preview/registry";
import ComponentPreview from "./ComponentPreview";
import StyleAssetPreview from "./StyleAssetPreview";

export function AssetCard({
  asset,
  selected,
  onOpen,
  quickActions,
}: {
  asset: CatalogAsset;
  selected: boolean;
  onOpen: () => void;
  quickActions?: readonly DropdownMenuItem[];
}) {
  const entry = asset.builtin ? previewEntryForAsset(asset.id, asset.modulePath) : null;
  const rule = asset.style?.previewCapability === "metadata-only" ? asset.style : null;
  const showPreview = Boolean(entry?.cardPreview || (asset.style && asset.sourceId === "builtin" && asset.previewCapability === "display") || asset.token);
  const sourceBreak = asset.modulePath.lastIndexOf("/") + 1;
  return (
    <div className={`cl-card ${selected ? "is-selected" : ""}`} data-asset-id={asset.id}>
      <button
        type="button"
        className="cl-card-hit"
        aria-pressed={selected}
        title={asset.name}
        aria-label={`${asset.name} · ${typeLabel(asset)}`}
        onClick={onOpen}
      />
      {quickActions?.length ? (
        <DropdownMenu
          menuLabel={t("cl.action.cardMenu")}
          items={quickActions}
          trigger={({ ref, expanded, onClick, onKeyDown }) => (
            <button
              ref={ref}
              type="button"
              className="icon-btn sm cl-card-menu"
              aria-label={t("cl.action.cardMenu")}
              data-tip={t("cl.action.cardMenu")}
              aria-haspopup="menu"
              aria-expanded={expanded}
              onClick={onClick}
              onKeyDown={onKeyDown}
            >
              <MoreHorizontal size={15} aria-hidden="true" />
            </button>
          )}
        />
      ) : null}
      <span className={`cl-card-stage ${showPreview ? "" : "is-metadata"}`} inert aria-hidden="true">
        {entry?.cardPreview && asset.builtin ? (
          <ComponentPreview component={asset.builtin} variant="card" />
        ) : asset.token ? (
          asset.token.category === "color" && asset.reach === "global" && asset.sourceId === "builtin"
            ? <span className="cl-catalog-swatch" style={{ backgroundColor: `var(${asset.token.name})` }} />
            : <code className="cl-token-preview-value">{asset.token.value}</code>
         ) : rule ? (
          <span className="cl-rule-card">
            <strong>{rule.selector}</strong>
            <code>{rule.declarations?.trim().split(/;\s*/).slice(0, 3).filter(Boolean).map(part => part + ";").join("\n")
              || rule.context?.join(" → ") || `${asset.modulePath.slice(sourceBreak)}:${rule.lineStart}`}</code>
          </span>
        ) : asset.assetType === "hook" ? (
          <code className="cl-hook-card">{asset.name}{asset.signature}</code>
        ) : asset.style && showPreview ? (
          <StyleAssetPreview asset={asset.style} />
        ) : (
          <span className="cl-preview-note">{entry?.interaction === "interactive" || asset.previewCapability === "host-required" ? t("cl.preview.detailsHint") : previewLabel(asset)}</span>
        )}
      </span>
      <span className="cl-card-foot">
        <span className="cl-card-name" title={asset.name}>{asset.name}</span>
        <span className="cl-card-meta">
          <span className="cl-card-kind">{typeLabel(asset)}</span>
          <span className="cl-card-category">{t(statusKey("cl.asset.reach", asset.reach ?? "unknown"))}</span>
        </span>
      </span>
      <span className="cl-card-desc">{asset.description || "—"}</span>
      <code className="cl-card-path cl-source-path" title={asset.modulePath}>
        <span className="cl-source-directory">{asset.modulePath.slice(0, sourceBreak)}</span>
        <span className="cl-source-file">{asset.modulePath.slice(sourceBreak)}</span>
      </code>
    </div>
  );
}

/** 大于阈值才启用窗口化；小目录仍用普通网格，避免布局跳动。 */
export function VirtualAssetGrid({
  assets,
  selectedKey,
  onOpen,
  quickActions,
  initialScrollTop = 0,
  onScrollTopChange,
  scrollResetKey,
}: {
  assets: CatalogAsset[];
  selectedKey: string | null;
  onOpen: (asset: CatalogAsset) => void;
  quickActions: (asset: CatalogAsset) => readonly DropdownMenuItem[];
  initialScrollTop?: number;
  onScrollTopChange?: (top: number) => void;
  scrollResetKey?: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onScrollTopRef = useRef(onScrollTopChange);
  onScrollTopRef.current = onScrollTopChange;
  const [viewport, setViewport] = useState({ width: 900, height: 520, top: initialScrollTop });
  const lastResetKey = useRef(scrollResetKey);
  useLayoutEffect(() => {
    if (lastResetKey.current === scrollResetKey) return;
    lastResetKey.current = scrollResetKey;
    if (hostRef.current) hostRef.current.scrollTop = 0;
    setViewport((prev) => ({ ...prev, top: 0 }));
  }, [scrollResetKey]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => setViewport((prev) => ({ ...prev, width: el.clientWidth || 900, height: el.clientHeight || 520, top: el.scrollTop }));
    const onScroll = () => {
      setViewport((prev) => ({ ...prev, top: el.scrollTop }));
      onScrollTopRef.current?.(el.scrollTop);
    };
    if (initialScrollTop > 0) el.scrollTop = initialScrollTop;
    update();
    if (typeof ResizeObserver === "undefined") {
      el.addEventListener("scroll", onScroll, { passive: true });
      return () => el.removeEventListener("scroll", onScroll);
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, [initialScrollTop]);

  const rowHeight = 262;
  const gap = 12;
  const columns = Math.max(1, Math.floor((viewport.width + gap) / (240 + gap)));
  // Measure the track against the scrollport's content width, not the window.
  // Only adjacent cards share a gap; neither outside edge gets a half-gap.
  const stride = `((100% + ${gap}px) / ${columns})`;
  const rows = Math.ceil(assets.length / columns);
  const startRow = Math.max(0, Math.floor(viewport.top / (rowHeight + gap)) - 2);
  const visibleRows = Math.ceil(viewport.height / (rowHeight + gap)) + 4;
  const start = startRow * columns;
  const end = Math.min(assets.length, (startRow + visibleRows) * columns);
  const visible = assets.slice(start, end);

  return (
    <div className="cl-virtual" ref={hostRef}>
      <div className="cl-virtual-inner" style={{ height: `${rows * (rowHeight + gap)}px` }}>
        {visible.map((asset, index) => {
          const absolute = start + index;
          const row = Math.floor(absolute / columns);
          const column = absolute % columns;
          return (
            <div
              key={asset.key}
              className="cl-virtual-item"
              style={{
                top: `${row * (rowHeight + gap)}px`,
                left: column === 0 ? 0 : `calc(${column} * ${stride})`,
                width: `calc(${stride} - ${gap}px)`,
                height: `${rowHeight}px`,
              }}
            >
              <AssetCard asset={asset} selected={asset.key === selectedKey} onOpen={() => onOpen(asset)} quickActions={quickActions(asset)} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
