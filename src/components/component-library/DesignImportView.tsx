import { useEffect, useRef, useState } from "react";
import { Maximize } from "lucide-react";
import { t } from "../../i18n";
import { Dialog } from "../ui/Dialog";
import { DESIGN_IMAGE_LIST_LIMIT, type DesignImportApi, type DesignImageSummary, imagePreviewSource } from "../../lib/componentLibrary/designImportApi";
import "./design-import.css";

type PreviewState =
  | { record: DesignImageSummary; state: "loading" }
  | { record: DesignImageSummary; state: "ready"; src: string }
  | { record: DesignImageSummary; state: "failed" };

type HistoryProps = { api: Pick<DesignImportApi, "list" | "readPreview">; projectId: string | null };

/** Old specimens stay accessible as references, without a second upload entry point. */
export default function DesignImportView({ api, projectId }: HistoryProps) {
  return <DesignImportScope key={JSON.stringify(projectId)} api={api} projectId={projectId} />;
}

function DesignImportScope({ api, projectId }: HistoryProps) {
  const [rows, setRows] = useState<DesignImageSummary[]>([]);
  const [listing, setListing] = useState<"loading" | "ready" | "failed">("loading");
  const [retry, setRetry] = useState(0);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const previewSequence = useRef(0);
  const live = useRef(false);

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; previewSequence.current += 1; };
  }, []);

  useEffect(() => {
    let current = true;
    setListing("loading");
    void api.list(projectId, offset || undefined).then(items => {
      if (!current) return;
      setRows(rows => offset ? [...rows, ...items.filter(item => !rows.some(row => row.id === item.id))] : items);
      setHasMore(items.length === DESIGN_IMAGE_LIST_LIMIT);
      setListing("ready");
    }, () => {
      if (current) setListing("failed");
    });
    return () => { current = false; };
  }, [api, projectId, offset, retry]);

  function closePreview() {
    previewSequence.current += 1;
    setPreview(null);
  }

  async function showPreview(record: DesignImageSummary) {
    const seq = ++previewSequence.current;
    setPreview({ record, state: "loading" });
    try {
      const image = await api.readPreview(projectId, record.id);
      if (seq !== previewSequence.current || !live.current) return;
      const src = imagePreviewSource(image);
      setPreview(src ? { record, state: "ready", src } : { record, state: "failed" });
    } catch {
      if (seq === previewSequence.current && live.current) setPreview({ record, state: "failed" });
    }
  }

  return (
    <section className="cl-design-import" aria-label={t("cl.designImport.heading")}>
      <p>{t("cl.designImport.hint")}</p>
      {listing === "loading" ? <p role="status">{t("cl.designImport.loading")}</p> : null}
      {listing === "failed" ? <div className="cl-design-import-error">
        <span role="alert">{t("cl.designImport.listError")}</span>
        <button type="button" className="btn sm" onClick={() => setRetry(value => value + 1)}>{t("cl.designImport.retry")}</button>
      </div> : null}
      {listing === "ready" && !rows.length ? <p>{t("cl.designImport.empty")}</p> : null}
      {rows.length > 0 ? <ul className="cl-design-import-list">
        {rows.map(record => <li key={record.id}>
          <div>
            <strong>{record.title}</strong>
            <span className="cl-design-import-meta">{record.fileName} · {record.width} × {record.height}</span>
          </div>
          <button type="button" className="btn sm" aria-label={t("cl.designImport.open", { title: record.title })}
            onClick={() => void showPreview(record)}>
            <Maximize size={13} aria-hidden="true" />{t("cl.proposal.enlarge")}
          </button>
        </li>)}
      </ul> : null}
      {hasMore && listing === "ready" && <button type="button" className="btn sm"
        onClick={() => setOffset(value => value + DESIGN_IMAGE_LIST_LIMIT)}>{t("cl.proposal.moreImages")}</button>}
      <Dialog open={preview !== null} onClose={closePreview} size="lg"
        title={preview?.record.title ?? t("cl.designImport.heading")}>
        {preview?.state === "loading" ? <p role="status">{t("cl.designImport.previewLoading")}</p> : null}
        {preview?.state === "failed" ? <div className="cl-design-import-error">
          <span role="alert">{t("cl.designImport.previewError")}</span>
          <button type="button" className="btn sm" onClick={() => void showPreview(preview.record)}>{t("cl.designImport.retry")}</button>
        </div> : null}
        {preview?.state === "ready" ? <img className="cl-design-import-image" src={preview.src}
          alt={preview.record.title} onError={() => setPreview(current => current === preview ? { record: preview.record, state: "failed" } : current)} /> : null}
        {preview?.record.requirement ? <p className="cl-design-import-requirement">{preview.record.requirement}</p> : null}
      </Dialog>
    </section>
  );
}
