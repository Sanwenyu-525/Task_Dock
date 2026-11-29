//! 从 `ResourceManagementPanel.tsx` 拆出：磁盘分区组合（容量 → 清理 → 分析 → 占用）。
//!
//! 信息架构按「先看容量，再做清理，最后才诊断」排列；空间分析与应用数据占用
//! 是诊断工具，默认折叠，避免整页被大段只读统计占满。定位请求到达时会先展开
//! 对应区块再滚动（展开与滚动都在布局阶段完成，页面不会先跳到折叠位置）。
//!
//! 本组件不直接发起快照/占用 IPC：快照、令牌、预览回填与失效回调均由主面板传入。

import { useLayoutEffect, useState } from "react";
import { HardDrive, ScanSearch } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { ResourceSnapshot } from "../../lib/bridge";
import ResourceCleanupSection, {
  type CleanupEstimate,
} from "../settings/ResourceCleanupSection";
import DiskSpaceAnalyzer from "./DiskSpaceAnalyzer";
import DiskStoragePanel from "./DiskStoragePanel";
import ResourceSection from "./ResourceSection";
import UserJunkSection from "./UserJunkSection";
import type { RevealRequest } from "./ResourceManagementPanel.segments";
import ResourceManagementPanelDiskVolumes from "./ResourceManagementPanel.DiskVolumes";

interface ResourceManagementPanelDiskSegmentProps {
  snapshot: ResourceSnapshot | null;
  loading: boolean;
  reveal: RevealRequest | null;
  storageToken: number;
  storageLoadingChange: (loading: boolean) => void;
  onPreviewChange: (estimate: CleanupEstimate) => void;
  onSnapshotInvalidated: () => void;
}

/**
 * 磁盘分区：容量 → 清理 → 分析 → 占用。
 *
 * 信息架构按「先看容量，再做清理，最后才诊断」排列；空间分析与应用数据占用
 * 是诊断工具，默认折叠，避免整页被大段只读统计占满。定位请求到达时会先展开
 * 对应区块再滚动（展开与滚动都在布局阶段完成，页面不会先跳到折叠位置）。
 */
export default function ResourceManagementPanelDiskSegment({
  snapshot,
  loading,
  reveal,
  storageToken,
  storageLoadingChange,
  onPreviewChange,
  onSnapshotInvalidated,
}: ResourceManagementPanelDiskSegmentProps) {
  const { t } = useLocale();
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);

  // 定位到折叠区块时先展开：effect 在布局阶段执行，父级的滚动随后发生。
  useLayoutEffect(() => {
    if (!reveal) return;
    if (reveal.anchor === "analysis") setAnalysisOpen(true);
    else if (reveal.anchor === "storage") setStorageOpen(true);
  }, [reveal]);

  return (
    <div className="resource-disk">
      {/* A. 磁盘容量：多卷并列，不做多个大环形。 */}
      <section
        className="resource-anchor resource-disk-volumes"
        data-resource-anchor="volumes"
        aria-labelledby="resource-disk-volumes-title"
      >
        <ResourceManagementPanelDiskVolumes snapshot={snapshot} loading={loading} />
      </section>

      {/* B. 清理空间：用户级与应用级保持独立后端与独立确认流程。 */}
      <section
        className="resource-anchor resource-cleaning"
        data-resource-anchor="junk"
        aria-labelledby="resource-junk-title"
      >
        <UserJunkSection onSnapshotInvalidated={onSnapshotInvalidated} />
      </section>

      <section
        className="resource-anchor resource-cleaning"
        data-resource-anchor="app-cache"
        aria-labelledby="resource-cleanup-title"
      >
        <ResourceCleanupSection
          onPreviewChange={onPreviewChange}
          onSnapshotInvalidated={onSnapshotInvalidated}
        />
      </section>

      {/* C. 空间分析：只读诊断，默认折叠。 */}
      <div className="resource-anchor" data-resource-anchor="analysis">
        <ResourceSection
          id="resource-analysis-section"
          title={t("resource.analysis.title")}
          icon={<ScanSearch size={13} />}
          description={t("resource.analysis.desc")}
          badge={t("resource.analysis.badge")}
          expanded={analysisOpen}
          onExpandedChange={setAnalysisOpen}
        >
          <DiskSpaceAnalyzer
            embedded
            defaultPath={
              snapshot?.disks[0]?.volume ? `${snapshot.disks[0].volume}\\` : null
            }
          />
        </ResourceSection>
      </div>

      {/* D. 应用数据占用：只读，区分可重新生成与必须保留。 */}
      <div className="resource-anchor" data-resource-anchor="storage">
        <ResourceSection
          id="resource-storage-section"
          title={t("resource.storage.title")}
          icon={<HardDrive size={13} />}
          description={t("resource.storage.desc")}
          badge={t("resource.storage.badge")}
          expanded={storageOpen}
          onExpandedChange={setStorageOpen}
        >
          <DiskStoragePanel
            embedded
            refreshToken={storageToken}
            onLoadingChange={storageLoadingChange}
          />
        </ResourceSection>
      </div>
    </div>
  );
}
