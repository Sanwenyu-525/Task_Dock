//! CRUD for the authoritative backend zone catalog. No physical file actions.
import { useEffect, useRef, useState } from "react";
import { Dialog } from "../../components/ui/Dialog";
import { useLocale } from "../../hooks/useLocale";
import {
  desktopLayerPartitionMutate,
  type DesktopFiles, type DesktopPartitionId, type DesktopPartitionOperation, type DesktopPartitionReceipt,
} from "../../lib/bridge/desktopLayer";
import { errorMessage } from "../../lib/errors";
import { layoutSnapshotUnavailable } from "../desktopLayoutContract";
import { isCustomZone, partitionAssignmentCount, partitionCatalog, partitionLabel, type PartitionEntry } from "../partitionCatalog";

type Pending =
  | { type: "create"; revision: string; name: string }
  | { type: "rename"; revision: string; id: DesktopPartitionId; name: string }
  | { type: "delete"; revision: string; id: DesktopPartitionId; name: string; count: number };
interface Props {
  files: DesktopFiles | null;
  onFiles: (next: DesktopFiles, origin: DesktopFiles) => void;
  onRefresh: () => void;
  onClose: () => void;
}
export function canManagePartitions(files: DesktopFiles | null): boolean {
  if (!files || layoutSnapshotUnavailable(files)) return false;
  const catalog = partitionCatalog(files);
  const rev = files.layout_revisions?.zone_overrides;
  return catalog.supportsMutation && (catalog.mode === "v1" || catalog.mode === "v2") &&
    typeof rev === "string" && !!rev.trim();
}
function operationFrom(pending: Pending): DesktopPartitionOperation {
  if (pending.type === "delete") return { type: "delete", id: pending.id };
  const name = pending.name.trim().normalize("NFC");
  return pending.type === "create" ? { type: "create", name } : { type: "rename", id: pending.id, name };
}
/** Require the real receipt; never construct an ID or success locally. */
function validReceipt(receipt: DesktopPartitionReceipt, pending: Pending, source: DesktopFiles): boolean {
  if (!receipt || !receipt.files || !Number.isSafeInteger(receipt.affected_assignment_count) ||
      receipt.affected_assignment_count < 0 || typeof receipt.changed !== "boolean") return false;
  const catalog = partitionCatalog(receipt.files);
  if (catalog.mode !== "v2" || typeof receipt.files.layout_revisions?.zone_overrides !== "string") return false;
  if (pending.type === "create") {
    return receipt.changed && isCustomZone(receipt.created_id) &&
      !partitionCatalog(source).entries.some(entry => entry.key === receipt.created_id) &&
      catalog.entries.some(entry => entry.key === receipt.created_id && entry.name === pending.name.trim().normalize("NFC"));
  }
  if (receipt.created_id !== null) return false;
  if (pending.type === "rename") {
    return catalog.entries.some(entry => entry.key === pending.id && entry.name === pending.name.trim().normalize("NFC"));
  }
  return receipt.changed && receipt.affected_assignment_count === pending.count &&
    !catalog.entries.some(entry => entry.key === pending.id) &&
    Object.entries(source.zone_overrides ?? {}).every(([path, zone]) =>
      zone !== pending.id || receipt.files.zone_overrides?.[path] === "inbox");
}

export default function PartitionManager({ files, onFiles, onRefresh, onClose }: Props) {
  const { t } = useLocale();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [lockedSource, setLockedSource] = useState<DesktopFiles | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const catalog = partitionCatalog(files);
  const revision = files?.layout_revisions?.zone_overrides;
  const writable = canManagePartitions(files) && !busy && lockedSource !== files;
  const stale = pending !== null && pending.revision !== revision;
  const nameMissing = pending !== null && pending.type !== "delete" && !pending.name.trim();

  function begin(type: Pending["type"], entry?: PartitionEntry) {
    if (!writable || !files || typeof revision !== "string") return;
    setError(null); setStatus(null);
    if (type === "create") setPending({ type, revision, name: "" });
    else if (entry?.kind === "custom") {
      setPending(type === "rename" ? { type, revision, id: entry.key, name: entry.name } :
        { type, revision, id: entry.key, name: entry.name, count: partitionAssignmentCount(files, entry.key) });
    }
  }
  function dismiss() {
    if (inFlight.current) return;
    if (pending) { setPending(null); setError(null); return; }
    onClose();
  }
  async function submit() {
    if (!files || !pending || !writable || stale || nameMissing || inFlight.current) return;
    const source = files, exact = pending;
    inFlight.current = true; setBusy(true); setError(null); setStatus(null);
    try {
      const receipt = await desktopLayerPartitionMutate(exact.revision, operationFrom(exact));
      if (!mounted.current) return;
      if (!validReceipt(receipt, exact, source)) {
        // A write may have reached the backend. Never replay or claim success.
        setLockedSource(source); setPending(null);
        setError(t("desktopLayer.partition.resultUnknown")); onRefresh(); return;
      }
      onFiles(receipt.files, source);
      setLockedSource(source); setPending(null);
      setStatus(exact.type === "delete"
        ? t("desktopLayer.partition.deleted", { count: receipt.affected_assignment_count })
        : t("desktopLayer.partition.saved"));
    } catch (cause) {
      if (!mounted.current) return;
      setLockedSource(source); setPending(null);
      setError(t("desktopLayer.partition.reviewAgain") + " · " + errorMessage(cause));
      onRefresh();
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <Dialog open onClose={dismiss} dismissOnScrim={!busy} title={t("desktopLayer.partition.manage")}
      panelClassName="dlc-partition-dialog"
      footer={pending ? <>
        <button type="button" className={`btn ${pending.type === "delete" ? "danger" : "primary"}`}
          disabled={!writable || stale || nameMissing} onClick={() => void submit()}>
          {t(pending.type === "delete" ? "desktopLayer.partition.confirmDelete" : "desktopLayer.partition.save")}
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={dismiss}>{t("dialog.cancel")}</button>
      </> : <button type="button" className="btn ghost" disabled={busy} onClick={dismiss}>{t("dialog.close")}</button>}
    >
      <p className="dlc-partition-hint">{t("desktopLayer.partition.hint")}</p>
      {error ? <p role="alert" className="dlc-partition-error">{error}</p> : null}
      {status ? <p role="status">{status}</p> : null}
      {!canManagePartitions(files) ? <p role="status">{t("desktopLayer.partition.unavailable")}</p> : null}
      {stale ? <p role="alert">{t("desktopLayer.partition.reviewAgain")}</p> : null}
      {!pending ? <>
        <button type="button" className="btn primary" disabled={!writable} onClick={() => begin("create")}>
          {t("desktopLayer.partition.create")}
        </button>
        <ul className="dlc-partition-list">
          {catalog.entries.map(entry => (
            <li key={entry.key} className="dlc-partition-row" data-testid={`desktop-partition-row-${entry.key}`}>
              <b className="dlc-partition-name" title={partitionLabel(entry, t)}>{partitionLabel(entry, t)}</b>
              <small>{t(entry.kind === "builtin" ? "desktopLayer.partition.builtin" : "desktopLayer.partition.custom")}</small>
              {entry.kind === "custom" ? <div className="dlc-partition-actions">
                <button type="button" className="btn ghost" disabled={!writable} onClick={() => begin("rename", entry)}>
                  {t("desktopLayer.partition.rename")}
                </button>
                <button type="button" className="btn danger-ghost" disabled={!writable} onClick={() => begin("delete", entry)}>
                  {t("desktopLayer.partition.delete")}
                </button>
              </div> : null}
            </li>
          ))}
        </ul>
      </> : pending.type === "delete" ? (
        <p>{t("desktopLayer.partition.deleteDetail", { name: pending.name, count: pending.count })}</p>
      ) : (
        <label className="dlc-partition-field">
          <span>{t("desktopLayer.partition.name")}</span>
          <input className="input" value={pending.name} disabled={busy || stale} data-autofocus
            onChange={event => setPending(previous => previous && previous.type !== "delete" ? { ...previous, name: event.target.value } : previous)}
          />
        </label>
      )}
    </Dialog>
  );
}
