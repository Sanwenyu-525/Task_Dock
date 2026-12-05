//! 「收集与暂存 · 文件暂存」左侧导航（原右列信息栏，2026-11-22 精修，2026-12-05 空间口径拆分）。
//!
//! 只读既有 Store：
//! - 分类计数与空间来自 `useShelfStore.stats`（后端 `shelf_stats`，由暂存架自身
//!   的 `refreshMeta` 取回，本组件不额外发请求）；
//! - 未取到统计时退回「已加载项」的口径，并在文案里写明，绝不把局部当全量；
//! - 投递目标来自 `useDropTargetsStore.targets`（暂存架挂载时已加载）。
//!
//! 交互：分类 / 分组 = 设置暂存架筛选（与暂存架工具栏同一 Store，不另建筛选状态）。
//! 空间口径（2026-12-05 修复）：`disk_bytes` 是暂存架存储目录的实际占用，
//! `managed_bytes` 才是托管副本已用配额，`quota_mb` 是托管配额上限。两者不得
//! 混用——旧实现用 `disk_bytes` 当配额进度条的分子，进度与占用必然失真。

import { useEffect } from "react";
import { FolderOpen, HardDrive, Layers, Target } from "lucide-react";

import { useLocale } from "../../hooks/useLocale";
import { useShelfStore } from "../../store/useShelfStore";
import { useDropTargetsStore } from "../../store/useDropTargetsStore";
import { formatBytes } from "../../lib/clipboardUi";
import type { ShelfKind } from "../../lib/bridge";

type FilterKind = ShelfKind | "all";

/** 非负、有限字节数；后端异常值（负数 / NaN / Infinity）按 0 处理。 */
function safeBytes(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** quota_mb → 字节；0、负数与异常值都视为「未设置配额」。 */
function quotaBytesOf(quotaMb: number | null | undefined): number {
  const mb = typeof quotaMb === "number" && Number.isFinite(quotaMb) && quotaMb > 0 ? quotaMb : 0;
  return mb * 1024 * 1024;
}

/** 配额按业务单位 MB 展示（768 MB / 2048 MB），不把 2048 MB 换算成 2.00 GB。 */
function formatQuotaMb(quotaMb: number): string {
  const rounded = Math.round(quotaMb * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} MB`;
}

/** 已用托管空间：≥1 MB 用 MB（保留一位、整数去掉 .0），更小沿用通用字节格式。 */
function formatManagedBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return formatBytes(bytes);
  const mb = Math.round((bytes / 1024 / 1024) * 10) / 10;
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

export default function CollectionRail() {
  const { t } = useLocale();
  const stats = useShelfStore((s) => s.stats);
  const items = useShelfStore((s) => s.items);
  const total = useShelfStore((s) => s.total);
  const groups = useShelfStore((s) => s.groups);
  const filter = useShelfStore((s) => s.filter);
  const setFilter = useShelfStore((s) => s.setFilter);
  const targets = useDropTargetsStore((s) => s.targets);
  const targetsLoaded = useDropTargetsStore((s) => s.loaded);
  const targetsLoading = useDropTargetsStore((s) => s.loading);
  const loadTargets = useDropTargetsStore((s) => s.load);
  const requestManage = useDropTargetsStore((s) => s.requestManage);

  // 投递目标是配置读取（非高频采样）：只在尚未加载时取一次，
  // 暂存架本身已加载时不会重复请求。
  useEffect(() => {
    if (!targetsLoaded && !targetsLoading) void loadTargets();
  }, [targetsLoaded, targetsLoading, loadTargets]);

  const loaded = items.length;
  const count = {
    total: stats?.total ?? total,
    image: stats?.image_count ?? items.filter((i) => i.kind === "image").length,
    file: stats?.file_count ?? items.filter((i) => i.kind === "file").length,
    link: stats?.link_count ?? items.filter((i) => i.kind === "link").length,
    folder: stats?.folder_count ?? items.filter((i) => i.kind === "folder").length,
    text: stats?.text_count ?? items.filter((i) => i.kind === "text").length,
  };

  // 六类都要能直达：文件夹/文本不属于「常用四类」，但确实是真实分类。
  const kinds: Array<{ kind: FilterKind; label: string; value: number }> = [
    { kind: "all", label: t("workbench.page.filterAll"), value: count.total },
    { kind: "image", label: t("shelf.kind.image"), value: count.image },
    { kind: "file", label: t("shelf.kind.file"), value: count.file },
    { kind: "link", label: t("shelf.kind.link"), value: count.link },
    { kind: "folder", label: t("shelf.kind.folder"), value: count.folder },
    { kind: "text", label: t("shelf.kind.text"), value: count.text },
  ];

  // 存储目录占用：只有 stats 存在时才是真实磁盘口径；否则退回已加载项估算。
  const loadedBytes = items.reduce((sum, i) => sum + safeBytes(i.byte_size), 0);
  const diskBytes = stats ? safeBytes(stats.disk_bytes) : loadedBytes;
  const diskIsEstimate = !stats;
  const managedBytes = stats ? safeBytes(stats.managed_bytes) : 0;
  const quotaMb =
    typeof stats?.quota_mb === "number" && Number.isFinite(stats.quota_mb) && stats.quota_mb > 0
      ? stats.quota_mb
      : 0;
  const quotaBytes = quotaBytesOf(quotaMb);
  // 进度条分子必须是托管占用，绝不是目录占用。
  const quotaPercent = quotaBytes > 0 ? Math.min(100, (managedBytes / quotaBytes) * 100) : 0;
  const quotaPercentRounded = Math.round(quotaPercent);

  return (
    <aside className="col-rail col-rail-sidebar" aria-label={t("collection.title")}>
      <div className="workspace-rail-head">
        <span className="workspace-rail-eyebrow">STAGING</span>
        <h2>{t("workbench.page.collectionCategories")}</h2>
      </div>

      <section className="col-rail-section" aria-label={t("workbench.page.collectionCategories")}>
        <p className="col-rail-label">类型</p>
        <div className="col-rail-nav">
          {kinds.map((entry) => {
            const active = filter.kind === entry.kind;
            return (
              <button
                key={entry.kind}
                type="button"
                className={`col-rail-item${active ? " is-active" : ""}`}
                aria-pressed={active}
                data-kind={entry.kind}
                onClick={() => void setFilter({ kind: entry.kind })}
              >
                <span>{entry.label}</span>
                <em>{entry.value}</em>
              </button>
            );
          })}
        </div>
        {!stats && (
          <p className="col-rail-note">
            {t("workbench.page.collectionLoadedNote", { loaded, total })}
          </p>
        )}
      </section>

      {groups.length > 0 && (
        <section className="col-rail-section" aria-label={t("shelf.group.title")}>
          <p className="col-rail-label">{t("shelf.group.title")}</p>
          <div className="col-rail-nav">
            <button
              type="button"
              className={`col-rail-item${filter.group_id === "all" ? " is-active" : ""}`}
              aria-pressed={filter.group_id === "all"}
              onClick={() => void setFilter({ group_id: "all" })}
            >
              <span>{t("shelf.group.all")}</span>
            </button>
            {groups.map((group) => (
              <button
                key={group.id}
                type="button"
                className={`col-rail-item${filter.group_id === group.id ? " is-active" : ""}`}
                aria-pressed={filter.group_id === group.id}
                onClick={() => void setFilter({ group_id: group.id })}
              >
                <span>
                  <FolderOpen size={12} aria-hidden="true" />
                  {group.name}
                </span>
                <em className="col-rail-item-count">
                  <span className="col-rail-item-main">{group.file_count} 个文件</span>
                  {group.folder_count > 0 && (
                    <span className="col-rail-item-sub">{group.folder_count} 个文件夹</span>
                  )}
                </em>
              </button>
            ))}
            <button
              type="button"
              className={`col-rail-item${filter.group_id === "none" ? " is-active" : ""}`}
              aria-pressed={filter.group_id === "none"}
              onClick={() => void setFilter({ group_id: "none" })}
            >
              <span>
                <Layers size={12} aria-hidden="true" />
                {t("shelf.group.none")}
              </span>
            </button>
          </div>
        </section>
      )}

      <section className="col-rail-section col-rail-section--space" aria-label={t("workbench.page.collectionSpace")}>
        <p className="col-rail-label">
          <HardDrive size={11} aria-hidden="true" /> {t("workbench.page.collectionSpace")}
        </p>
        <div className="col-space">
          {/* A. 存储目录占用：disk_bytes，包含缩略图、托管副本与残留文件。 */}
          <div className="col-space-block">
            <span className="col-space-label">
              {t("workbench.page.collectionStorageDir")}
            </span>
            <span className="col-space-value">
              {formatBytes(diskBytes)}
              {diskIsEstimate && (
                <em className="col-space-badge" data-tip={t("workbench.page.collectionStorageEstimateNote", { loaded })}>
                  {t("workbench.page.collectionEstimateBadge")}
                </em>
              )}
            </span>
            <p className="col-rail-note">
              {diskIsEstimate
                ? t("workbench.page.collectionStorageEstimateNote", { loaded })
                : t("workbench.page.collectionStorageDirNote")}
            </p>
          </div>

          {/* B. 托管配额：managed_bytes / quota_mb，进度条只用托管占用。 */}
          <div className="col-space-block">
            <span className="col-space-label">{t("workbench.page.collectionQuota")}</span>
            <span className="col-space-value col-space-value--quota">
              {!stats
                ? t("workbench.page.collectionQuotaUnknown")
                : quotaBytes > 0
                  ? `${formatManagedBytes(managedBytes)} / ${formatQuotaMb(quotaMb)}`
                  : t("workbench.page.collectionQuotaUnsetValue")}
            </span>
            {stats && quotaBytes > 0 && (
              <span
                className={`col-space-bar${quotaPercentRounded >= 85 ? " is-alert" : ""}`}
                role="progressbar"
                aria-label={t("workbench.page.collectionQuotaPercent", {
                  percent: `${quotaPercentRounded}%`,
                })}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={quotaPercentRounded}
              >
                <i style={{ width: `${quotaPercent}%` }} />
              </span>
            )}
            <p className="col-rail-note">
              {!stats
                ? t("workbench.page.collectionQuotaUnknownNote")
                : quotaBytes > 0
                  ? t("workbench.page.collectionQuotaNote")
                  : t("workbench.page.collectionQuotaUnset")}
            </p>
          </div>
        </div>
      </section>

      <section className="col-rail-section col-rail-section--targets" aria-label={t("workbench.page.collectionTargets")}>
        <p className="col-rail-label">
          <Target size={11} aria-hidden="true" /> {t("workbench.page.collectionTargets")}
          <button type="button" className="link-btn" onClick={() => requestManage()}>
            {t("workbench.page.collectionManageTargets")}
          </button>
        </p>
        {targets.length === 0 ? (
          <p className="col-rail-note">
            {targetsLoaded
              ? t("workbench.page.collectionTargetsEmpty")
              : t("common.loading")}
          </p>
        ) : (
          <ul className="col-target-list">
            {targets.slice(0, 3).map((target) => (
              <li key={target.id}>
                <span className="col-target-name">{target.name}</span>
                <span
                  className={`col-target-state${target.available ? "" : " is-off"}`}
                >
                  {target.available
                    ? t("shelf.dropTarget.available")
                    : t("workbench.page.collectionTargetUnavailable")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}
