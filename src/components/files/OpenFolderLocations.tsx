import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, FolderOpen, Pin, PinOff } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import {
  fsKnownFoldersList,
  fsVolumeCatalogGet,
  fsVolumeCatalogRefresh,
  fsMapNetworkDrive,
  fsDisconnectNetworkDrive,
  type FsKnownFolder,
  type FsVolumeSnapshot,
  type FsVolumeCatalogResult,
} from "../../lib/bridge";
import { formatBytes } from "../../lib/filesWorkspace/operationProgress";
import { basename, samePath } from "../../lib/filesWorkspace/pathUtils";
import { browseableMounts, knownFolderVolume, mountDisplayName } from "./folderLocationVolumes";
import type { FsKnownFolderKind } from "../../lib/contracts/models/file-workspace";
import { normalizeError } from "../../lib/errors";
import { localizedErrorMessage } from "../../i18n/errors";
import VolumeDetails from "./VolumeDetails";
import OpenFolderBrowser, { type FolderBrowserProps } from "./OpenFolderBrowser";

const KNOWN_FOLDER_NAMES: Record<FsKnownFolderKind, MessageKey> = {
  desktop: "fw.dialog.knownFolderDesktop",
  documents: "fw.dialog.knownFolderDocuments",
  downloads: "fw.dialog.knownFolderDownloads",
  pictures: "fw.dialog.knownFolderPictures",
  music: "fw.dialog.knownFolderMusic",
  videos: "fw.dialog.knownFolderVideos",
  links: "fw.dialog.knownFolderLinks",
  saved_games: "fw.dialog.knownFolderSavedGames",
};

const KNOWN_FOLDER_ISSUES: Record<string, MessageKey> = {
  FS_KNOWN_FOLDER_NOT_FOUND: "fw.dialog.knownFolderNotFound",
  FS_KNOWN_FOLDER_ACCESS_DENIED: "fw.dialog.knownFolderAccessDenied",
  FS_KNOWN_FOLDER_NOT_DIRECTORY: "fw.dialog.knownFolderNotDirectory",
  FS_KNOWN_FOLDER_API_FAILED: "fw.dialog.knownFolderApiFailed",
  FS_KNOWN_FOLDER_IO_ERROR: "fw.dialog.knownFolderIoError",
  FS_KNOWN_FOLDER_TIMEOUT: "fw.dialog.knownFolderTimedOut",
  FS_KNOWN_FOLDER_IN_FLIGHT: "fw.dialog.knownFolderTimedOut",
};

const VOLUME_TYPES: Record<FsVolumeSnapshot["driveType"], MessageKey> = {
  fixed: "fw.dialog.volumeTypeFixed",
  removable: "fw.dialog.volumeTypeRemovable",
  remote: "fw.dialog.volumeTypeNetwork",
  optical: "fw.dialog.volumeTypeOptical",
  ramdisk: "fw.dialog.volumeTypeRam",
  unknown: "fw.dialog.volumeTypeUnknown",
};

const VOLUME_STATUSES: Record<FsVolumeSnapshot["status"], MessageKey> = {
  ready: "fw.dialog.volumeReady",
  not_ready: "fw.dialog.volumeNotReady",
  offline: "fw.dialog.volumeOffline",
  access_denied: "fw.dialog.volumeAccessDenied",
  unknown: "fw.dialog.volumeUnknown",
};

const NETWORK_ERRORS: Record<string, MessageKey> = {
  FS_NETWORK_DRIVE_BUSY: "fw.drive.networkDriveBusy",
  FS_NETWORK_PROVIDER_BUSY: "fw.drive.networkProviderBusy",
  FS_NETWORK_DRIVE_IN_USE: "fw.drive.networkLetterInUse",
  FS_NETWORK_ACCESS_DENIED: "fw.drive.networkAccessDenied",
  FS_NETWORK_AUTHENTICATION_FAILED: "fw.drive.networkAuthenticationFailed",
  FS_NETWORK_CREDENTIAL_CONFLICT: "fw.drive.networkCredentialConflict",
  FS_NETWORK_UNAVAILABLE: "fw.drive.networkUnavailable",
  FS_NETWORK_INVALID_DRIVE_ROOT: "fw.drive.networkIdentityChanged",
  FS_NETWORK_NOT_MAPPED: "fw.drive.networkIdentityChanged",
  FS_NETWORK_IDENTITY_CHANGED: "fw.drive.networkIdentityChanged",
  FS_NETWORK_IDENTITY_REQUIRED: "fw.drive.networkIdentityChanged",
  FS_NETWORK_OPERATION_BUSY: "fw.drive.networkOperationBusy",
  FS_NETWORK_OPERATION_PENDING: "fw.drive.networkOperationPending",
  FS_NETWORK_OWNER_UNAVAILABLE: "fw.drive.networkDialogUnavailable",
  FS_NETWORK_DIALOG_UNAVAILABLE: "fw.drive.networkDialogUnavailable",
  FS_NETWORK_UNSUPPORTED: "fw.drive.networkUnsupported",
  FS_NETWORK_MAP_FAILED: "fw.drive.networkUnknownError",
  FS_NETWORK_UNMAP_FAILED: "fw.drive.networkUnknownError",
};

type QueryState<T> =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: T };

function isFolderList(value: unknown): value is FsKnownFolder[] {
  return Array.isArray(value);
}

function isVolumeCatalog(value: unknown): value is FsVolumeCatalogResult {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<FsVolumeCatalogResult>;
  return Array.isArray(result.items) && typeof result.partial === "boolean"
    && typeof result.capturedAt === "number"
    && (result.errorCode === null || typeof result.errorCode === "string");
}

function useLocationQuery<T>(
  load: () => Promise<T>,
  isValid: (value: unknown) => value is T,
  refresh: (afterDriveChange?: boolean) => Promise<T> = load,
) {
  const [attempt, setAttempt] = useState({ version: 0, afterDriveChange: false });
  const [state, setState] = useState<QueryState<T>>({ status: "loading" });
  useEffect(() => {
    // Closing the dialog or superseding this attempt invalidates UI delivery only.
    // This does not cancel the backend IPC or a Win32 call in progress.
    let current = true;
    void Promise.resolve()
      .then(() => current ? (attempt.version === 0 ? load() : refresh(attempt.afterDriveChange)) : undefined)
      .then((rows) => {
        if (!current) return;
        setState(isValid(rows) ? { status: "ready", data: rows } : { status: "error" });
      }, () => {
        if (current) setState({ status: "error" });
      });
    return () => { current = false; };
  }, [attempt, isValid, load, refresh]);
  return {
    state,
    retry: (afterDriveChange = false) => {
      setState({ status: "loading" });
      setAttempt((value) => ({ version: value.version + 1, afterDriveChange }));
    },
  };
}

/** 目录行：整行打开，固定按钮是独立的键盘焦点。 */
export function DirRow({
  path,
  name,
  pinned,
  detail,
  detailWrap = false,
  disabled = false,
  onOpen,
  onPin,
  trailing,
}: {
  path: string;
  name?: string;
  pinned: boolean;
  detail?: string;
  detailWrap?: boolean;
  disabled?: boolean;
  onOpen: () => void;
  onPin?: () => void;
  trailing?: ReactNode;
}) {
  const { t } = useLocale();
  return (
    <div className="fw-dir-row">
      <button
        type="button"
        className={`fw-dir-row-main${detailWrap ? " fw-dir-row-main-wrap" : ""}`}
        title={detail ? (path ? `${path} · ${detail}` : detail) : path}
        disabled={disabled}
        onClick={onOpen}
      >
        <FolderOpen size={13} aria-hidden="true" />
        {detailWrap ? (
          <span className="fw-dir-row-line">
            <span className="fw-dir-row-name">{name || basename(path) || path}</span>
            {path && <span className="fw-dir-row-path">{path}</span>}
          </span>
        ) : (
          <>
            <span className="fw-dir-row-name">{name || basename(path) || path}</span>
            {path && <span className="fw-dir-row-path">{path}</span>}
          </>
        )}
        {detail && <span className="fw-dir-row-detail">{detail}</span>}
      </button>
      {onPin && !disabled && (
        <button
          type="button"
          className="fw-icon-btn fw-dir-row-pin"
          aria-label={pinned ? t("fw.pane.unpinDir") : t("fw.pane.pinDir")}
          data-tip={pinned ? t("fw.pane.unpinDir") : t("fw.pane.pinDir")}
          onClick={onPin}
        >
          {pinned ? <PinOff size={12} aria-hidden="true" /> : <Pin size={12} aria-hidden="true" />}
        </button>
      )}
      {trailing}
    </div>
  );
}

function LocationSection<T>({
  title, loading, error, empty, retryLabel, state, retry, showRefresh, partial, renderRow, extraActions, notice,
}: {
  title: MessageKey;
  loading: MessageKey;
  error: MessageKey;
  empty: MessageKey;
  retryLabel: MessageKey;
  state: QueryState<readonly T[]>;
  retry: () => void;
  showRefresh?: boolean;
  partial?: boolean;
  extraActions?: ReactNode;
  notice?: ReactNode;
  renderRow: (row: T) => ReactNode;
}) {
  const { t } = useLocale();
  const heading = useId();
  return (
    <section className="fw-dir-section" aria-labelledby={heading} aria-busy={state.status === "loading"}>
      <div className="fw-location-section-head">
        <span className="fw-empty-label" id={heading}>{t(title)}</span>
        <div className="fw-volume-actions">
          {extraActions}
          {showRefresh && state.status === "ready" && (
            <button type="button" className="btn" onClick={() => retry()}>{t("fw.dialog.refreshVolumes")}</button>
          )}
        </div>
      </div>
      {notice}
      {state.status === "loading" && <p className="fw-location-message" role="status">{t(loading)}</p>}
      {state.status === "ready" && (
        <>
          {partial && (
            <p className="fw-location-message fw-location-notice" role="status">
              <AlertTriangle size={12} aria-hidden="true" />{t("fw.dialog.volumesPartial")}
            </p>
          )}
          {state.data.length > 0 ? state.data.map(renderRow) : !partial && (
            <p className="fw-location-message">{t(empty)}</p>
          )}
        </>
      )}
      {state.status === "error" && (
        <div className="fw-location-error">
          <p className="fw-pick-error" role="alert"><AlertTriangle size={12} aria-hidden="true" />{t(error)}</p>
          <button type="button" className="btn" onClick={() => retry()}>{t(retryLabel)}</button>
        </div>
      )}
    </section>
  );
}

export default function OpenFolderLocations({
  pinnedDirs,
  onOpen,
  onPin,
  browser,
  children,
}: {
  pinnedDirs: string[];
  onOpen: (path: string) => void;
  onPin: (path: string) => void;
  browser?: FolderBrowserProps;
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
