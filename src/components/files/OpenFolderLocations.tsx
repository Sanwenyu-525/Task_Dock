import { useEffect, useId, useState, type ReactNode } from "react";
import { AlertTriangle, FolderOpen, Pin, PinOff } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import {
  fsKnownFoldersList,
  fsVolumeCatalogGet,
  fsVolumeCatalogRefresh,
  type FsKnownFolder,
  type FsVolumeSnapshot,
  type FsVolumeCatalogResult,
} from "../../lib/bridge";
import { formatBytes } from "../../lib/filesWorkspace/operationProgress";
import { basename } from "../../lib/filesWorkspace/pathUtils";
import { browseableMounts, knownFolderVolume, mountDisplayName } from "./folderLocationVolumes";
import type { FsKnownFolderKind } from "../../lib/contracts/models/file-workspace";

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
  refresh = load,
) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<QueryState<T>>({ status: "loading" });
  useEffect(() => {
    // Closing the dialog or superseding this attempt invalidates UI delivery only.
    // This does not cancel the backend IPC or a Win32 call in progress.
    let current = true;
    void Promise.resolve()
      .then(() => current ? (attempt === 0 ? load() : refresh()) : undefined)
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
    retry: () => {
      setState({ status: "loading" });
      setAttempt((value) => value + 1);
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
}: {
  path: string;
  name?: string;
  pinned: boolean;
  detail?: string;
  detailWrap?: boolean;
  disabled?: boolean;
  onOpen: () => void;
  onPin?: () => void;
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
        <span className="fw-dir-row-name">{name || basename(path) || path}</span>
        {path && <span className="fw-dir-row-path">{path}</span>}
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
    </div>
  );
}

function LocationSection<T>({
  title, loading, error, empty, retryLabel, state, retry, showRefresh, partial, renderRow,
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
  renderRow: (row: T) => ReactNode;
}) {
  const { t } = useLocale();
  const heading = useId();
  return (
    <section className="fw-dir-section" aria-labelledby={heading} aria-busy={state.status === "loading"}>
      <div className="fw-location-section-head">
        <span className="fw-empty-label" id={heading}>{t(title)}</span>
        {showRefresh && state.status === "ready" && (
          <button type="button" className="btn" onClick={retry}>{t("fw.dialog.refreshVolumes")}</button>
        )}
      </div>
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
          <button type="button" className="btn" onClick={retry}>{t(retryLabel)}</button>
        </div>
      )}
    </section>
  );
}

export default function OpenFolderLocations({
  pinnedDirs,
  onOpen,
  onPin,
}: {
  pinnedDirs: string[];
  onOpen: (path: string) => void;
  onPin: (path: string) => void;
}) {
  const { t } = useLocale();
  const folders = useLocationQuery(fsKnownFoldersList, isFolderList);
  const catalog = useLocationQuery(fsVolumeCatalogGet, isVolumeCatalog, fsVolumeCatalogRefresh);
  const volumeRows = catalog.state.status === "ready" ? catalog.state.data.items : [];
  const volumeState: QueryState<FsVolumeSnapshot[]> = catalog.state.status === "ready"
    ? { status: "ready", data: volumeRows }
    : catalog.state;
  const pinned = (path: string) => pinnedDirs.some((item) => item.toLowerCase() === path.toLowerCase());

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
        <div className="fw-dir-row" key={volume.id}>
          <div className="fw-dir-row-main fw-dir-row-main-wrap fw-dir-row-info">
            <FolderOpen size={13} aria-hidden="true" />
            <span className="fw-dir-row-name">{volume.label || t("fw.dialog.volumeUnmounted")}</span>
            <span className="fw-dir-row-detail">{detail}</span>
          </div>
        </div>
      );
    }
    return (
      <DirRow
        key={volume.id}
        path={path}
        name={letter ? t("fw.dialog.driveName", { drive: letter }) : volume.label || t("fw.dialog.mountedVolume")}
        pinned={pinned(path)}
        detail={detail}
        detailWrap
        disabled={disabled}
        onOpen={() => onOpen(path)}
        onPin={disabled ? undefined : () => onPin(path)}
      />
    );
  }

  return (
    <>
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
        renderRow={renderVolume}
      />
    </>
  );
}
