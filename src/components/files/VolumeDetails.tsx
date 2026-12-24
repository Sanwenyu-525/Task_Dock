import { useEffect, useRef, useState } from "react";
import { FolderOpen, PanelsTopLeft, RefreshCw } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import { localizedErrorMessage } from "../../i18n/errors";
import type { FsVolumeSnapshot } from "../../lib/bridge";
import { runBrowseSystemAction } from "./browse/useBrowseActions";
import { formatBytes } from "../../lib/filesWorkspace/operationProgress";
import { browseableMounts, nativeDriveRoot, remoteVolumeUnc } from "./folderLocationVolumes";
import FolderSizeSummary from "./FolderSizeSummary";
import "./files-locations.css";

/** Read-only catalog details. Shell actions use only reported, browseable mounts. */
export default function VolumeDetails({
  id, volume, typeLabel, statusLabel, onOpen, onRefresh, networkPending, onDisconnect,
}: {
  id: string;
  volume: FsVolumeSnapshot;
  typeLabel: string;
  statusLabel: string;
  onOpen: (path: string) => void;
  onRefresh: () => void;
  networkPending: boolean;
  onDisconnect: (root: string, volumeId: string) => void;
}) {
  const { t, locale } = useLocale();
  const mounts = browseableMounts(volume);
  const path = mounts[0];
  const driveRoot = nativeDriveRoot(volume);
  const remoteUnc = remoteVolumeUnc(volume);
  const ready = volume.status === "ready";
  const [pending, setPending] = useState<MessageKey | null>(null);
  const [feedback, setFeedback] = useState<{ failed: boolean; action: string; reason?: string } | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const alive = useRef(false);
  const inFlight = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  async function runShellAction(action: MessageKey, run: () => Promise<void>) {
    if (!ready || inFlight.current) return;
    inFlight.current = true;
    setPending(action);
    setFeedback(null);
    try {
      await run();
      if (alive.current) setFeedback({ failed: false, action: t(action) });
    } catch (error) {
      if (alive.current) setFeedback({ failed: true, action: t(action), reason: localizedErrorMessage(error) });
    } finally {
      inFlight.current = false;
      if (alive.current) setPending(null);
    }
  }

  const unknown = t("fw.drive.unknownValue");
  const capacity = (value: number | null) => value == null ? t("fw.dialog.volumeCapacityUnknown") : formatBytes(value);
  const capturedAt = volume.capturedAt > 0
    ? new Date(volume.capturedAt).toLocaleString(locale) : unknown;
  return (
    <div className="fw-volume-details" id={id}>
      <dl className="fw-volume-facts">
        <div><dt>{t("fw.drive.label")}</dt><dd>{volume.label || unknown}</dd></div>
        <div><dt>{t("fw.drive.fileSystem")}</dt><dd>{volume.fileSystem || unknown}</dd></div>
        <div><dt>{t("fw.drive.type")}</dt><dd>{typeLabel}</dd></div>
        <div><dt>{t("fw.drive.status")}</dt><dd>{statusLabel}</dd></div>
        <div><dt>{t("fw.drive.totalSpace")}</dt><dd>{capacity(volume.totalBytes)}</dd></div>
        <div><dt>{t("fw.drive.availableSpace")}</dt><dd>{capacity(volume.availableBytes)}</dd></div>
        <div><dt>{t("fw.drive.capturedAt")}</dt><dd>{capturedAt}</dd></div>
      </dl>
      {volume.stale && <p className="fw-volume-note">{t("fw.dialog.volumeStale")}</p>}
      <div className="fw-volume-mounts">
        <span className="fw-volume-mount-label">{t("fw.drive.mountPaths")}</span>
        {mounts.length ? mounts.map((mount) => (
          <div className="fw-volume-mount" key={mount}>
            <span className="fw-volume-path">{mount}</span>
            <button type="button" className="btn" disabled={!ready}
              aria-label={t("fw.drive.openMount", { path: mount })} onClick={() => onOpen(mount)}>
              <FolderOpen size={13} aria-hidden="true" />{t("fw.drive.open")}
            </button>
          </div>
        )) : <p className="fw-volume-note">{t("fw.dialog.volumeNoMount")}</p>}
      </div>
      <div className="fw-volume-actions">
        <button type="button" className="btn" disabled={!ready || !path || pending !== null}
          onClick={() => { if (path) void runShellAction("fw.drive.openExplorer", async () => { await runBrowseSystemAction("reveal", path); }); }}>
          <FolderOpen size={13} aria-hidden="true" />{t("fw.drive.openExplorer")}
        </button>
        <button type="button" className="btn" disabled={!ready || !driveRoot || pending !== null}
          aria-describedby={!driveRoot ? `${id}-native-hint` : undefined}
          onClick={() => { if (driveRoot) void runShellAction("fw.drive.nativeProperties", async () => { await runBrowseSystemAction("properties", driveRoot); }); }}>
          <PanelsTopLeft size={13} aria-hidden="true" />{t("fw.drive.nativeProperties")}
        </button>
        <button type="button" className="btn" onClick={onRefresh}>
          <RefreshCw size={13} aria-hidden="true" />{t("fw.dialog.refreshVolumes")}
        </button>
        {volume.driveType === "remote" && driveRoot && remoteUnc && (
          <button type="button" className="btn" disabled={networkPending || pending !== null}
            ref={disconnectButton} aria-expanded={confirmDisconnect}
            onClick={() => setConfirmDisconnect((value) => !value)}>
            {t("fw.drive.disconnectNetwork", { drive: driveRoot.slice(0, 2) })}
          </button>
        )}
      </div>
      {confirmDisconnect && driveRoot && remoteUnc && <div className="fw-volume-mounts">
        <p className="fw-volume-note" id={`${id}-disconnect-hint`}>{t("fw.drive.disconnectConfirm", { drive: driveRoot.slice(0, 2), unc: remoteUnc })}</p>
        <div className="fw-volume-actions">
          <button type="button" className="btn btn-danger" disabled={networkPending}
            aria-describedby={`${id}-disconnect-hint`} onClick={() => {
            setConfirmDisconnect(false);
            onDisconnect(driveRoot, volume.id);
          }}>{t("fw.drive.disconnectConfirmAction")}</button>
          <button type="button" className="btn" autoFocus onClick={() => {
            setConfirmDisconnect(false);
            disconnectButton.current?.focus();
          }}>{t("common.cancel")}</button>
        </div>
      </div>}
      {volume.driveType === "remote" && (!driveRoot || !remoteUnc) &&
        <p className="fw-volume-note">{t("fw.drive.disconnectUnavailable")}</p>}
      {!driveRoot && <p className="fw-volume-note" id={`${id}-native-hint`}>{t("fw.drive.nativePropertiesNeedsLetter")}</p>}
      {pending && <p className="fw-volume-note" role="status">{t("fw.drive.actionPending", { action: t(pending) })}</p>}
      {feedback && <p className="fw-volume-note" role={feedback.failed ? "alert" : "status"}>
        {t(feedback.failed ? "fw.drive.actionFailedReason" : "fw.drive.actionSent", { action: feedback.action, reason: feedback.reason ?? "" })}
      </p>}
      {ready && path && <>
        <p className="fw-volume-note">{t("fw.drive.scanScope")}</p>
        {volume.driveType === "remote" || volume.capabilities.isRemote
          ? <p className="fw-volume-note">{t("fw.drive.networkScanUnavailable")}</p>
          : <>
              <p className="fw-volume-path">{t("fw.drive.scanPath", { path: driveRoot ?? path })}</p>
              <FolderSizeSummary path={driveRoot ?? path} />
            </>}
      </>}
    </div>
  );
}
