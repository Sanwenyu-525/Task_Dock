//! 回收站右侧详情：类型/体积/删除时间/磁盘/状态与原始路径，异常项如实说明。
//!
//! 打开与关闭由调用方（列表点击/右键）驱动；本组件只负责呈现，不自行改变选择。

import type { RecycleItem } from "../../lib/bridge";
import { formatSize } from "../../lib/filesWorkspace/fileMeta";
import { useLocale } from "../../hooks/useLocale";

import { formatDeleted } from "./recycleMeta";

export interface RecycleDetailPanelProps {
  item: RecycleItem | null;
  actionsBusy: boolean;
  onClose: () => void;
  onRestoreOne: (id: string) => void;
  onPurgeOne: (id: string) => void;
}

export default function RecycleDetailPanel({
  item: detailItem,
  actionsBusy,
  onClose,
  onRestoreOne,
  onPurgeOne,
}: RecycleDetailPanelProps) {
  const { t } = useLocale();
  return (
    <>
      {detailItem && (
        <aside className="rc-detail" aria-label={t("fw.recycle.detail")}>
          <div className="rc-detail-head">
            <span className="rc-detail-title" title={detailItem.name}>
              {detailItem.name}
            </span>
            <button
              type="button"
              className="icon-btn sm"
              aria-label={t("fw.recycle.closeDetail")}
              onClick={onClose}
            >
              ×
            </button>
          </div>
          <dl className="rc-detail-list">
            <dt>{t("fw.recycle.detailType")}</dt>
            <dd>{detailItem.isDir ? t("fw.recycle.kindFolder") : t("fw.recycle.kindFile")}</dd>
            <dt>{t("fw.recycle.detailSize")}</dt>
            <dd>{detailItem.isDir ? t("fw.recycle.unknown") : formatSize(detailItem.size)}</dd>
            <dt>{t("fw.recycle.detailDeleted")}</dt>
            <dd>{formatDeleted(detailItem.deletedMs)}</dd>
            <dt>{t("fw.recycle.detailVolume")}</dt>
            <dd>{detailItem.volume}</dd>
            <dt>{t("fw.recycle.detailState")}</dt>
            <dd>
              {detailItem.state === "present"
                ? t("fw.recycle.statePresent")
                : detailItem.state === "missing_data"
                  ? t("fw.recycle.missingData")
                  : t("fw.recycle.unreadable")}
            </dd>
          </dl>
          <div className="rc-detail-path-label">{t("fw.recycle.detailPath")}</div>
          <div className="rc-detail-path">{detailItem.originalPath}</div>
          {detailItem.anomaly && <div className="rc-detail-anomaly">{detailItem.anomaly}</div>}
          {detailItem.state !== "present" && (
            <div className="rc-detail-anomaly">{t("fw.recycle.indexOnlyHint")}</div>
          )}
          <div className="rc-detail-actions">
            {/* 异常项无法恢复（数据已缺失），不提供必然失败的按钮。 */}
            {detailItem.state === "present" && (
              <button type="button" className="btn sm" disabled={actionsBusy} onClick={() => onRestoreOne(detailItem.id)}>
                {t("fw.recycle.restore")}
              </button>
            )}
            <button type="button" className="btn sm danger" disabled={actionsBusy} onClick={() => onPurgeOne(detailItem.id)}>
              {detailItem.state === "present"
                ? t("fw.recycle.purge")
                : t("fw.recycle.purgeIndexOnly")}
            </button>
          </div>
        </aside>
      )}
    </>
  );
}
