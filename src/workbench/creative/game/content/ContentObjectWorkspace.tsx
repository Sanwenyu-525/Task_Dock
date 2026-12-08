import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ChevronLeft,
  RefreshCw,
  Undo2,
} from "lucide-react";
import GameObjectWorkbench, { type ObjectView } from "../GameObjectWorkbench";
import GamePlaytestSection from "../GamePlaytestSection";
import GameQualitySection from "../GameQualitySection";
import GameAcceptanceSection from "../GameAcceptanceSection";
import GameHandoffSection from "../GameHandoffSection";
import {
  gameContentTypeLabel,
  gameContentLifecycleLabel,
  gameContentDesignStatusLabel,
  gameContentImplementationStatusLabel,
  gameContentVerificationStatusLabel,
  type GameContentDetail,
  type GameContentObject,
} from "../types";
import ContentDesignSheet from "./ContentDesignSheet";
import ContentDesignVersions from "./ContentDesignVersions";
import ContentLinks from "./ContentLinks";
import ContentImpact from "./ContentImpact";
import { useObjectDesignVersions } from "./useObjectDesignVersions";
import { useObjectResources } from "./useObjectResources";

/** 一个对象拥有一份工作流状态；上层按项目和对象挂载，查询、草稿和反馈随对象身份隔离。 */
export default function ContentObjectWorkspace({
  detail,
  objects,
  readonly,
  initialView,
  parentBusy,
  onBack,
  onEdit,
  onArchive,
  onRestore,
  onOpenObject,
  onDetailChanged,
  onBusyChange,
}: {
  detail: GameContentDetail;
  objects: GameContentObject[];
  readonly: boolean;
  initialView: ObjectView;
  parentBusy: boolean;
  onBack: () => void;
  onEdit: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onOpenObject: (id: string) => void;
  onDetailChanged: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [activeView, setActiveView] = useState(initialView);
  const [resourcesEntered, setResourcesEntered] = useState(
    initialView !== "design",
  );
  const [writes, setWrites] = useState<Record<string, boolean>>({});
  const [impactRevision, setImpactRevision] = useState(0);
  const [evidenceRevision, setEvidenceRevision] = useState(0);
  const refreshEvidence = useCallback(() => setEvidenceRevision((value) => value + 1), []);
  const busy = Object.values(writes).some(Boolean);
  const navigationBusy = parentBusy || busy;
  const designBusy = useCallback(
    (value: boolean) => setWrites((prev) => ({ ...prev, design: value })),
    [],
  );
  const relationBusy = useCallback(
    (value: boolean) => setWrites((prev) => ({ ...prev, relation: value })),
    [],
  );
  const linksBusy = useCallback(
    (value: boolean) => setWrites((prev) => ({ ...prev, links: value })),
    [],
  );
  const implementationBusy = useCallback(
    (value: boolean) =>
      setWrites((prev) => ({ ...prev, implementation: value })),
    [],
  );
  const refreshImpact = useCallback(() => setImpactRevision((n) => n + 1), []);
  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  const versions = useObjectDesignVersions(
    detail.object.projectId,
    detail.object.id,
  );
  const approvedVersion = versions.designVersions.reduce<
    (typeof versions.designVersions)[number] | undefined
  >(
    (latest, version) =>
      version.status === "approved" &&
      (!latest || version.versionNo > latest.versionNo)
        ? version
        : latest,
    undefined,
  );
  const resources = useObjectResources(
    detail.object.projectId,
    resourcesEntered,
  );
  const shared = {
    projectId: detail.object.projectId,
    objectId: detail.object.id,
    objectName: detail.object.name,
    readonly: readonly || detail.object.lifecycleStatus === "archived",
    designVersions: versions.designVersions,
    items: resources.items,
    assets: resources.assets,
  };
  const resourcesNotice = resources.error ? (
    <div className="gc-alert" role="alert">
      <AlertTriangle size={14} />
      <span>关联候选加载失败：{resources.error}</span>
      <button
        type="button"
        className="ws-btn ws-btn-quiet"
        onClick={resources.refresh}
      >
        <RefreshCw size={13} /> 重试
      </button>
    </div>
  ) : resources.loading ? (
    <p className="gc-muted" role="status">
      正在加载事项与资源…
    </p>
  ) : null;

  return (
    <div className="gc-detail" aria-label="内容对象详情">
      <div className="gc-detail-head">
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          disabled={navigationBusy}
          onClick={onBack}
        >
          <ChevronLeft size={14} /> 返回目录
        </button>
        {!readonly && detail.object.lifecycleStatus !== "archived" ? (
          <button
            type="button"
            className="ws-btn"
            onClick={onEdit}
            disabled={navigationBusy}
          >
            编辑
          </button>
        ) : null}
        {!readonly &&
          (detail.object.lifecycleStatus === "archived" ? (
            <button
              type="button"
              className="ws-btn"
              onClick={onRestore}
              disabled={navigationBusy}
            >
              <Undo2 size={14} /> 恢复为草稿
            </button>
          ) : (
            <button
              type="button"
              className="ws-btn ws-btn-danger"
              onClick={onArchive}
              disabled={navigationBusy}
            >
              <Archive size={14} /> 归档
            </button>
          ))}
      </div>

      <div className="gc-detail-title">
        <span className={`gc-type gc-type--${detail.object.objectType}`}>
          {gameContentTypeLabel(detail.object.objectType)}
        </span>
        <h3>{detail.object.name}</h3>
        <span className="gc-muted">revision {detail.object.revision}</span>
        <span
          className={`gc-lifecycle gc-lifecycle--${detail.object.lifecycleStatus}`}
        >
          {gameContentLifecycleLabel(detail.object.lifecycleStatus)}
        </span>
      </div>
      <div
        className="gc-status-summary"
        aria-label="研发状态"
        data-testid="game-content-statuses"
      >
        <span className="gc-status-chip gc-status-chip--design">
          设计：{gameContentDesignStatusLabel(detail.object.designStatus)}
        </span>
        <span className="gc-status-chip gc-status-chip--implementation">
          实现：
          {gameContentImplementationStatusLabel(
            detail.object.implementationStatus,
          )}
        </span>
        <span className="gc-status-chip gc-status-chip--verification">
          验证：
          {gameContentVerificationStatusLabel(detail.object.verificationStatus)}
        </span>
      </div>
      <p className="gc-object-meta">
        {detail.object.slug && <span>定位名 {detail.object.slug}</span>}
        <span>最近修改 {detail.object.updatedAt}</span>
        {!versions.designLoading && !versions.designError && (
          <span>
            {approvedVersion
              ? `最近批准快照 v${approvedVersion.versionNo}`
              : "尚无批准的设计快照"}
          </span>
        )}
      </p>
      {activeView !== "design" && versions.designError && (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>设计基线读取失败：{versions.designError}</span>
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            onClick={versions.refreshDesignVersions}
          >
            重试
          </button>
        </div>
      )}
      {detail.object.summary ? <p>{detail.object.summary}</p> : null}
      {detail.object.lifecycleStatus === "archived" ? (
        <p className="gc-muted">对象已归档：只读，恢复为草稿后才能编辑。</p>
      ) : null}

      <GameObjectWorkbench
        initialView={initialView}
        onViewChange={(view) => {
          setActiveView(view);
          if (view !== "design") setResourcesEntered(true);
        }}
        production={
          <>
            <ContentLinks
              detail={detail}
              readonly={readonly}
              resources={resources}
              onChanged={refreshImpact}
              onBusyChange={linksBusy}
              onImplementationBusyChange={implementationBusy}
            />
            <ContentImpact
              projectId={detail.object.projectId}
              objectId={detail.object.id}
              revision={impactRevision + detail.object.revision}
            />
          </>
        }
        playtest={
          <>
            {resourcesNotice}
            <GamePlaytestSection {...shared} />
          </>
        }
        quality={
          <>
            {resourcesNotice}
            <GameQualitySection {...shared} onEvidenceChanged={refreshEvidence} />
            <GameAcceptanceSection {...shared} evidenceRevision={evidenceRevision} />
          </>
        }
        handoff={
          <>
            {resourcesNotice}
            <GameHandoffSection
              {...shared}
              objectRevision={detail.object.revision}
            />
          </>
        }
      >
        <ContentDesignSheet
          detail={detail}
          objects={objects}
          readonly={readonly}
          navigationBusy={navigationBusy}
          onOpenObject={onOpenObject}
          onChanged={onDetailChanged}
          onBusyChange={relationBusy}
        />
        <ContentDesignVersions
          detail={detail}
          readonly={readonly}
          versions={versions}
          onDetailChanged={onDetailChanged}
          onChanged={refreshImpact}
          onBusyChange={designBusy}
        />
      </GameObjectWorkbench>
    </div>
  );
}
