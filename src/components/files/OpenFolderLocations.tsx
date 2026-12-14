import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, FolderOpen } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import {
  fsKnownFoldersList,
  fsVolumeCatalogGet,
  fsVolumeCatalogRefresh,
  fsMapNetworkDrive,
  fsDisconnectNetworkDrive,
  type FsKnownFolder,
  type FsVolumeSnapshot,
} from "../../lib/bridge";
import { formatBytes } from "../../lib/filesWorkspace/operationProgress";
import { samePath } from "../../lib/filesWorkspace/pathUtils";
import { browseableMounts, knownFolderVolume, mountDisplayName } from "./folderLocationVolumes";
import { normalizeError } from "../../lib/errors";
import { localizedErrorMessage } from "../../i18n/errors";
import DirRow from "./DirRow";
import VolumeDetails from "./VolumeDetails";
import OpenFolderBrowser, { type FolderBrowserProps } from "./OpenFolderBrowser";
import FolderSearch from "./FolderSearch";
import LocationSection from "./LocationSection";
import {
  KNOWN_FOLDER_ISSUES,
  KNOWN_FOLDER_NAMES,
  NETWORK_ERRORS,
  VOLUME_STATUSES,
  VOLUME_TYPES,
  type QueryState,
} from "./openFolderLocationText";
import { isFolderList, isVolumeCatalog, useLocationQuery } from "./useLocationQuery";
export { default as DirRow } from "./DirRow";


export default function OpenFolderLocations({
  pinnedDirs,
  onOpen,
  onPin,
  browser,
  search,
  children,
}: {
  pinnedDirs: string[];
  onOpen: (path: string) => void;
  onPin: (path: string) => void;
  browser?: FolderBrowserProps;
  /** 语义检索的起点：逐级浏览的当前目录 + 最近/固定/项目根目录。 */
  search?: { currentPath: string; extraDirs: string[] };
  children?: ReactNode;
}) {
  const { t } = useLocale();
  const detailsId = useId();
  const [expandedVolume, setExpandedVolume] = useState<string | null>(null);
  const [networkPending, setNetworkPending] = useState(false);
  const [networkFeedback, setNetworkFeedback] = useState<{
    result: "completed" | "cancelled" | "failed" | "pending";
    action: string;
    reason?: string;
  } | null>(null);
  const networkInFlight = useRef(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const folders = useLocationQuery(fsKnownFoldersList, isFolderList);
  const catalog = useLocationQuery(fsVolumeCatalogGet, isVolumeCatalog, fsVolumeCatalogRefresh);
  const volumeRows = catalog.state.status === "ready" ? catalog.state.data.items : [];
  const volumeState: QueryState<FsVolumeSnapshot[]> = catalog.state.status === "ready"
    ? { status: "ready", data: volumeRows }
    : catalog.state;
  const pinned = (path: string) => pinnedDirs.some((item) => samePath(item, path));

  async function runNetworkDialog(root?: string, volumeId?: string) {
    if (networkInFlight.current) return;
    const action = root ? t("fw.drive.disconnectNetwork", { drive: mountDisplayName(root) }) : t("fw.drive.mapNetwork");
    networkInFlight.current = true;
    setNetworkPending(true);
    setNetworkFeedback(null);
    try {
      const result = root && volumeId ? await fsDisconnectNetworkDrive(root, volumeId) : await fsMapNetworkDrive();
      if (!alive.current) return;
      setNetworkFeedback({ result, action });
      if (result === "completed") catalog.retry(true);
    } catch (error) {
      const normalized = normalizeError(error);
      const code = normalized.detail && NETWORK_ERRORS[normalized.detail] ? normalized.detail : "";
      if (alive.current) setNetworkFeedback({
        result: code === "FS_NETWORK_OPERATION_PENDING" || code === "FS_NETWORK_OPERATION_BUSY" ? "pending" : "failed",
        action,
        reason: NETWORK_ERRORS[code] ? t(NETWORK_ERRORS[code]) : localizedErrorMessage(normalized),
      });
    } finally {
      networkInFlight.current = false;
      if (alive.current) setNetworkPending(false);
    }
  }

  function renderKnownFolder(folder: FsKnownFolder) {
    const path = folder.path ?? "";
    const disabled = !folder.available || Boolean(folder.stale) || !path;
    const issue = folder.errorCode ? KNOWN_FOLDER_ISSUES[folder.errorCode] : undefined;
    const match = disabled ? null : knownFolderVolume(path, volumeRows);
    const detail = disabled
      ? [t(issue ?? "fw.dialog.knownFolderUnavailable"), folder.stale && t("fw.dialog.knownFolderStale")]
          .filter(Boolean).join(" · ")
      : match && [
          mountDisplayName(match.mount),
          match.volume.fileSystem,
          match.volume.availableBytes != null &&
            t("fw.dialog.volumeFree", { available: formatBytes(match.volume.availableBytes) }),
          match.volume.stale && t("fw.dialog.volumeStale"),
        ].filter(Boolean).join(" · ");
    return (
      <DirRow
        key={folder.id}
        path={path}
        name={t(KNOWN_FOLDER_NAMES[folder.kind] ?? "fw.dialog.knownFolderGeneric")}
        pinned={pinned(path)}
        detail={detail || undefined}
        detailWrap
        disabled={disabled}
        onOpen={() => onOpen(path)}
        onPin={disabled ? undefined : () => onPin(path)}
      />
    );
  }

  function renderVolume(volume: FsVolumeSnapshot) {
    const path = browseableMounts(volume)[0];
    const mountName = path ? mountDisplayName(path) : "";
    const letter = /^[A-Z]:$/.test(mountName) ? mountName : null;
    const disabled = volume.status !== "ready";
    const expanded = expandedVolume === volume.id;
    const name = path
      ? letter ? t("fw.dialog.driveName", { drive: letter }) : volume.label || t("fw.dialog.mountedVolume")
      : volume.label || t("fw.dialog.volumeUnmounted");
    const detailsToggle = (
      <button type="button" className="fw-icon-btn fw-volume-toggle"
        aria-label={t("fw.drive.details", { name })}
        data-tip={t("fw.drive.details", { name })}
        aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined}
        onClick={() => setExpandedVolume(expanded ? null : volume.id)}>
        {expanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
      </button>
    );
    const detailsPanel = expanded && <VolumeDetails id={detailsId} volume={volume}
      typeLabel={t(VOLUME_TYPES[volume.driveType] ?? "fw.dialog.volumeTypeUnknown")}
      statusLabel={t(VOLUME_STATUSES[volume.status] ?? "fw.dialog.volumeUnknown")}
      onOpen={onOpen} onRefresh={() => catalog.retry()}
      networkPending={networkPending} onDisconnect={(root, volumeId) => { void runNetworkDialog(root, volumeId); }} />;
    const capacity =
      volume.totalBytes != null && volume.availableBytes != null
        ? t("fw.dialog.volumeSpace", {
            available: formatBytes(volume.availableBytes),
            total: formatBytes(volume.totalBytes),
          })
        : t("fw.dialog.volumeCapacityUnknown");
    const detail = [
      letter ? volume.label : null,
      volume.fileSystem,
      t(VOLUME_TYPES[volume.driveType] ?? "fw.dialog.volumeTypeUnknown"),
      path ? t(VOLUME_STATUSES[volume.status] ?? "fw.dialog.volumeUnknown") : t("fw.dialog.volumeNoMount"),
      volume.stale ? t("fw.dialog.volumeStale") : null,
      volume.identityKind === "temporary" ? t("fw.dialog.volumeTemporaryIdentity") : null,
      capacity,
    ].filter(Boolean).join(" · ");
    if (!path) {
      return (
        <div className="fw-volume-location" key={volume.id}>
          <div className="fw-dir-row">
            <div className="fw-dir-row-main fw-dir-row-main-wrap fw-dir-row-info">
              <FolderOpen size={13} aria-hidden="true" />
              <span className="fw-dir-row-name">{volume.label || t("fw.dialog.volumeUnmounted")}</span>
              <span className="fw-dir-row-detail">{detail}</span>
            </div>
            {detailsToggle}
          </div>
          {detailsPanel}
        </div>
      );
    }
    return (
      <div className="fw-volume-location" key={volume.id}>
        <DirRow
          path={path}
          name={name}
          pinned={pinned(path)}
          detail={detail}
          detailWrap
          disabled={disabled}
          onOpen={() => onOpen(path)}
          onPin={disabled ? undefined : () => onPin(path)}
          trailing={detailsToggle}
        />
        {detailsPanel}
      </div>
    );
  }

  return (
    <>
      {search && (
        <FolderSearch
          knownFolders={(folders.state.status === "ready" ? folders.state.data : [])
            .filter((folder) => folder.available && !folder.stale && folder.path)
            .map((folder) => ({
              path: folder.path as string,
              name: t(KNOWN_FOLDER_NAMES[folder.kind] ?? "fw.dialog.knownFolderGeneric"),
              kind: folder.kind,
            }))}
          volumes={volumeRows
            .filter((volume) => volume.status === "ready" && volume.capabilities.canRead !== false)
            .flatMap(browseableMounts)}
          extraDirs={search.extraDirs}
          currentPath={search.currentPath}
          onOpen={onOpen}
        />
      )}
      {browser && (
        <OpenFolderBrowser
          {...browser}
          catalog={catalog.state}
          retryCatalog={() => catalog.retry()}
        />
      )}
      {children}
      <div className="fw-folder-location-grid">
      <LocationSection
        title="fw.dialog.quickPlaces"
        loading="fw.dialog.knownFoldersLoading"
        error="fw.dialog.knownFoldersError"
        empty="fw.dialog.knownFoldersEmpty"
        retryLabel="fw.dialog.retryKnownFolders"
        {...folders}
        renderRow={renderKnownFolder}
      />
      <LocationSection
        title="fw.dialog.volumes"
        loading="fw.dialog.volumesLoading"
        error="fw.dialog.volumesError"
        empty="fw.dialog.volumesEmpty"
        retryLabel="fw.dialog.retryVolumes"
        state={volumeState}
        retry={catalog.retry}
        partial={catalog.state.status === "ready" && catalog.state.data.partial}
        showRefresh
        extraActions={<button type="button" className="btn" disabled={networkPending}
          onClick={() => { void runNetworkDialog(); }}>{t("fw.drive.mapNetwork")}</button>}
        notice={networkFeedback && <p className="fw-location-message" role={networkFeedback.result === "failed" ? "alert" : "status"}>
          {t(networkFeedback.result === "completed" ? "fw.drive.networkCompleted"
            : networkFeedback.result === "cancelled" ? "fw.drive.networkCancelled"
              : networkFeedback.result === "pending" ? "fw.drive.networkNeedsAttention" : "fw.drive.networkFailedReason",
            { action: networkFeedback.action, reason: networkFeedback.reason ?? "" })}
        </p>}
        renderRow={renderVolume}
      />
      </div>
    </>
  );
}
