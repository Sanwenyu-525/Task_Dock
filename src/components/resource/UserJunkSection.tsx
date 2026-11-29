//! 用户级磁盘垃圾清理：回收站、用户/系统临时文件、崩溃转储。
//!
//! 产品边界：
//! - 必须先扫描、再勾选、再确认；默认不勾选任何类别；
//! - 扫描只读；执行只接受服务端 `previewId`（5 分钟、一次性消费）；
//! - 后端对每个候选重新校验根目录归属、文件身份、大小、修改时间与年龄；
//!   占用中或已变化的文件跳过，不会因为「预览过」就删除；
//! - 回收站由 Windows Shell 清空，实际释放量按清空前后统计差测量；
//! - 不自动扫描、不轮询；预览 TTL 到期只用一个一次性计时器，卸载即清理。
//!
//! 拆分：编排与状态骨架保留在本文件；扫描/勾选/清理编排逻辑见
//! UserJunkSection.useJunkScan.ts，类别纯计算见 UserJunkSection.junkModel.ts，
//! 展示子组件见同目录 UserJunkSection.RecycleEntry / CategoryList / ActionsBar /
//! ConfirmPanel / ResultPanel。

import { useLocale } from "../../hooks/useLocale";
import UserJunkActionsBar from "./UserJunkSection.ActionsBar";
import UserJunkCategoryList from "./UserJunkSection.CategoryList";
import UserJunkConfirmPanel from "./UserJunkSection.ConfirmPanel";
import UserJunkRecycleEntry from "./UserJunkSection.RecycleEntry";
import UserJunkResultPanel from "./UserJunkSection.ResultPanel";
import { useJunkScan } from "./UserJunkSection.useJunkScan";

export interface UserJunkSectionProps {
  /** 清理完成/失败后请求页面刷新快照（磁盘可用空间已变化）。 */
  onSnapshotInvalidated?: () => void;
}

export default function UserJunkSection({ onSnapshotInvalidated }: UserJunkSectionProps = {}) {
  const junk = useJunkScan(onSnapshotInvalidated);
  const { t } = useLocale();

  return (
    <section className="resource-cleanup" aria-labelledby="resource-junk-title">
      <div className="resource-cleanup-section-head">
        <h3
          className="resource-cleanup-heading resource-anchor-heading"
          id="resource-junk-title"
          data-resource-anchor-focus
          tabIndex={-1}
        >
          {t("resource.junk.title")}
        </h3>
        {junk.preview && (
          <span className="resource-volume-count">
            {t("resource.junk.minAge", { days: Math.round(junk.preview.minimumAgeHours / 24) })}
          </span>
        )}
      </div>
      <p className="setting-note">{t("resource.junk.desc")}</p>

      {/* 回收站只展示本地索引统计与跳转入口：列表、恢复、清空统一在文件工作区，
          资源面板不再做第二套回收站 UI，也不触发递归 $R 扫描。 */}
      <UserJunkRecycleEntry recycleIndex={junk.recycleIndex} />

      {junk.preview ? (
        <UserJunkCategoryList
          rows={junk.rows}
          selection={junk.selection}
          busy={junk.busy}
          expired={junk.expired}
          onToggle={junk.toggleCategory}
        />
      ) : (
        <div
          className="setting-note"
          role={junk.error ? "alert" : "status"}
        >
          {junk.error ?? (junk.scanning ? t("resource.junk.scanning") : t("resource.junk.notScanned"))}
        </div>
      )}

      {junk.preview &&
        junk.rows.every((row) => row.status === "ready" && row.candidates === 0) && (
          <div className="setting-note" role="status">
            {t("resource.junk.noCandidates")}
          </div>
        )}

      <UserJunkActionsBar
        preview={junk.preview}
        scanning={junk.scanning}
        busy={junk.busy}
        expired={junk.expired}
        confirming={junk.confirming}
        usableSelection={junk.usableSelection}
        selectedBytes={junk.selectedBytes}
        onScan={() => void junk.scan()}
        onOpenConfirm={() => junk.setConfirming(true)}
      />

      {junk.preview && junk.selectionReset && (
        <div className="setting-note" role="status">
          {t("resource.junk.selectionReset")}
        </div>
      )}
      {junk.preview && junk.expired && (
        <div className="setting-note resource-cleanup-error" role="alert">
          {t("resource.junk.expired")}
        </div>
      )}
      {junk.confirming && junk.preview && !junk.expired && (
        <UserJunkConfirmPanel
          usableSelection={junk.usableSelection}
          selectedBytes={junk.selectedBytes}
          cleaning={junk.cleaning}
          onCancel={() => junk.setConfirming(false)}
          onConfirm={() => void junk.execute()}
        />
      )}

      {junk.cleaning && (
        <div className="setting-note" role="status">
          {t("resource.junk.cleaning")}
        </div>
      )}

      {junk.report && <UserJunkResultPanel report={junk.report} />}

      <p className="setting-note resource-management-safety">{t("resource.junk.safety")}</p>
    </section>
  );
}
