import { useEffect, useRef, useState, type FormEvent } from "react";
import { Archive, GitCompare, ImagePlus, Maximize, Plus, Trash2 } from "lucide-react";
import { t } from "../../i18n";
import { localizedErrorMessage } from "../../i18n/errors";
import { normalizeError, type AppError } from "../../lib/errors";
import { Dialog } from "../ui/Dialog";
import {
  DESIGN_IMAGE_LIST_LIMIT, imagePreviewSource, nativeDesignImportApi, nativeProposalApi, validateDesignImageFile,
  type DesignImageInput, type DesignImageSummary, type ProposalContent, type ProposalDetail, type ProposalSession, type ProposalVersion, type ProposalWrite, type ProposalWriteResult,
} from "../../lib/componentLibrary/designImportApi";
import "./design-proposals.css";

const MAX_VERSION_IMAGES = 8;

const dateLabel = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

function ProposalImage({ projectId, id, title }: { projectId: string | null; id?: string; title: string }) {
  const [retry, setRetry] = useState(0);
  const [image, setImage] = useState<{ id?: string; src?: string; failed?: boolean }>({ id });
  useEffect(() => {
    let active = true;
    setImage({ id });
    if (id) void nativeDesignImportApi.readPreview(projectId, id).then(result => {
      if (!active) return;
      const src = imagePreviewSource(result);
      setImage(src ? { id, src } : { id, failed: true });
    }, () => { if (active) setImage({ id, failed: true }); });
    return () => { active = false; };
  }, [projectId, id, retry]);
  if (!id || (image.id === id && image.failed)) return <div className="cl-proposal-image-state">
    <span role="status">{t("cl.proposal.imageMissing")}</span>
    {id && <button type="button" className="btn sm" onClick={() => setRetry(count => count + 1)}>{t("cl.designImport.retry")}</button>}
  </div>;
  if (image.id !== id || !image.src) return <span role="status">{t("cl.designImport.previewLoading")}</span>;
  return <img src={image.src} alt={title} onError={() => setImage(current => current === image ? { id, failed: true } : current)} />;
}

type FormKind = { kind: "session" } | { kind: "scheme" } | { kind: "version"; parent: ProposalVersion };
type Draft = { name: string; description: string; requirement: string; visualFeatures: string; layoutDescription: string; interactionDescription: string };
type StagedPreview = { uploadId: string; input: DesignImageInput; imageId?: string; verifiedAt?: number };
type VersionWrite = Extract<ProposalWrite, { type: "createScheme" | "appendVersion" }>;

// Legacy errors can contain words such as “conflict” even when the acknowledgement was lost.
function rejectedWrite(error: AppError) {
  return !error.legacy && (error.code === "VALIDATION_ERROR" || error.code === "NOT_FOUND"
    || error.code === "CONFLICT" || error.code === "PERMISSION_DENIED" || error.code === "PERMISSION_REQUIRED");
}

function confirmsVersion(action: VersionWrite, before: ProposalDetail, receipt: Extract<ProposalWriteResult, { type: "detail" }>) {
  const { detail, committedVersionId: id } = receipt;
  if (!id || detail.session.id !== action.sessionId || before.session.id !== action.sessionId
    || !Number.isSafeInteger(detail.session.revision) || detail.session.revision <= action.expectedRevision
    || before.versions.some(row => row.id === id)) return false;
  // Replay returns the current snapshot. The committed version need not be the newest or the selected one.
  const matches = detail.versions.filter(row => row.id === id);
  const row = matches[0];
  if (matches.length !== 1 || !row?.schemeId || !detail.schemes.some(scheme => scheme.id === row.schemeId)) return false;
  if (action.type === "createScheme") {
    if (row.version !== 1 || row.parentVersionId !== null || before.schemes.some(scheme => scheme.id === row.schemeId)) return false;
  } else {
    const latest = before.versions.reduce((max, item) => item.schemeId === action.schemeId ? Math.max(max, item.version) : max, 0);
    if (row.schemeId !== action.schemeId || row.parentVersionId !== action.parentVersionId || row.version !== latest + 1) return false;
  }
  const equal = (a: string[], b: string[]) => Array.isArray(a) && a.length === b.length && b.every((value, i) => a[i] === value);
  return row.sourceType === action.sourceType && row.name === action.name
    && row.description === action.description.trim() && row.requirement === action.requirement.trim()
    && row.layoutDescription === action.layoutDescription.trim() && row.interactionDescription === action.interactionDescription.trim()
    && equal(row.visualFeatures, action.visualFeatures) && equal(row.previewIds, action.previewIds);
}

function initialDraft(form: FormKind, requirement: string): Draft {
  const parent = form.kind === "version" ? form.parent : undefined;
  return {
    name: parent?.name ?? "", description: parent?.description ?? "", requirement: parent?.requirement ?? requirement,
    visualFeatures: parent?.visualFeatures.join("\n") ?? "", layoutDescription: parent?.layoutDescription ?? "",
    interactionDescription: parent?.interactionDescription ?? "",
  };
}

function ProposalForm({ form, projectId, requirement, busy, error, writePending, readOnly, onCancel, onSubmit }: {
  form: FormKind; projectId: string | null; requirement: string; busy: boolean; error: string | null; writePending: boolean; readOnly: boolean;
  onCancel: () => void; onSubmit: (draft: Draft, files: readonly File[], legacyIds: readonly string[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => initialDraft(form, requirement));
  const [files, setFiles] = useState<File[]>([]);
  const [invalid, setInvalid] = useState(false);
  const [references, setReferences] = useState<{ rows: DesignImageSummary[]; hasMore: boolean; state: "loading" | "ready" | "failed" } | null>(null);
  const [legacyIds, setLegacyIds] = useState<string[]>([]);
  const [referenceRequest, setReferenceRequest] = useState<{ offset: number } | null>(null);
  useEffect(() => {
    if (!referenceRequest) return;
    let current = true;
    const offset = referenceRequest.offset;
    setReferences(previous => ({ rows: previous?.rows ?? [], hasMore: false, state: "loading" }));
    void nativeDesignImportApi.list(projectId, offset || undefined).then(rows => {
      if (current) setReferences(previous => ({ rows: offset && previous
        ? [...previous.rows, ...rows.filter(row => !previous.rows.some(item => item.id === row.id))] : rows,
      hasMore: rows.length === DESIGN_IMAGE_LIST_LIMIT, state: "ready" }));
    }, () => { if (current) setReferences(previous => ({ rows: previous?.rows ?? [], hasMore: false, state: "failed" })); });
    return () => { current = false; };
  }, [projectId, referenceRequest]);
  const session = form.kind === "session";
  const total = files.length + legacyIds.length;
  const disabled = busy || writePending;
  const heading = t(session ? "cl.proposal.newSession" : form.kind === "scheme" ? "cl.proposal.newScheme" : "cl.proposal.addVersion");
  const text = (field: keyof Draft, label: string, rows = 2) => <label>{label}
    <textarea value={draft[field]} rows={rows} maxLength={4000} disabled={disabled}
      onChange={event => setDraft({ ...draft, [field]: event.target.value })} />
  </label>;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft.name.trim() || busy || readOnly) return;
    if (!session && (!total || total > MAX_VERSION_IMAGES || files.some(file => !validateDesignImageFile(file)))) { setInvalid(true); return; }
    void onSubmit(draft, files, legacyIds);
  }
  return <Dialog open title={heading} onClose={() => { if (!busy) onCancel(); }} dismissOnScrim={!busy}>
    <form className="cl-design-import-form" onSubmit={submit}>
      <label>{t("cl.designImport.title")}
        <input type="text" value={draft.name} maxLength={120} required disabled={disabled}
          onChange={event => setDraft({ ...draft, name: event.target.value })} />
      </label>
      {text("requirement", t("cl.designImport.requirement"))}
      {!session && <>
        {text("description", t("cl.proposal.description"))}
        <details><summary>{t("cl.proposal.designSpec")}</summary>
          {text("visualFeatures", t("cl.proposal.visualFeatures"))}
          {text("layoutDescription", t("cl.proposal.layoutDescription"))}
          {text("interactionDescription", t("cl.proposal.interactionDescription"))}
        </details>
        <label>{t("cl.designImport.file")}
          <input type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" multiple disabled={disabled}
            onChange={event => {
              const chosen = Array.from(event.target.files ?? []);
              setFiles(chosen);
              setInvalid(chosen.some(file => !validateDesignImageFile(file)));
            }} />
        </label>
        {!references && <button className="btn sm" type="button" disabled={disabled}
          onClick={() => setReferenceRequest({ offset: 0 })}>{t("cl.proposal.chooseLegacy")}</button>}
        {references?.state === "loading" && <p role="status">{t("cl.designImport.loading")}</p>}
        {references?.state === "failed" && <p role="alert">{t("cl.designImport.listError")} <button className="btn sm" type="button" disabled={disabled}
          onClick={() => setReferenceRequest(current => ({ offset: current?.offset ?? 0 }))}>{t("cl.designImport.retry")}</button></p>}
        {references && (references.rows.length ? <ul className="cl-design-import-list" aria-label={t("cl.designImport.heading")}>
          {references.rows.map(row => <li key={row.id}><label>
            <input type="checkbox" checked={legacyIds.includes(row.id)} disabled={disabled || (!legacyIds.includes(row.id) && total >= MAX_VERSION_IMAGES)}
              onChange={() => setLegacyIds(ids => ids.includes(row.id) ? ids.filter(id => id !== row.id) : [...ids, row.id])} />
            {row.title} · {row.fileName}
          </label></li>)}
        </ul> : references.state === "ready" && <p>{t("cl.designImport.empty")}</p>)}
        {references?.hasMore && <button type="button" className="btn sm" disabled={disabled}
          onClick={() => setReferenceRequest(current => ({ offset: (current?.offset ?? 0) + DESIGN_IMAGE_LIST_LIMIT }))}>{t("cl.proposal.moreImages")}</button>}
        <p>{t("cl.proposal.imageLimit", { count: MAX_VERSION_IMAGES })} {t("cl.designImport.limits")}</p>
        {total > 0 && total <= MAX_VERSION_IMAGES && <ol aria-label={t("cl.proposal.imageOrder")}>
          {legacyIds.map(id => <li key={id}>{references?.rows.find(row => row.id === id)?.fileName ?? id}</li>)}
          {files.map((file, index) => <li key={index}>{file.name}</li>)}
        </ol>}
      </>}
      {(invalid || error || total > MAX_VERSION_IMAGES) && <p role="alert">{total > MAX_VERSION_IMAGES
        ? t("cl.proposal.imageLimit", { count: MAX_VERSION_IMAGES })
        : invalid ? t("cl.designImport.invalidFile") : writePending ? t("cl.proposal.retrySame") : error}</p>}
      <button className="btn primary sm" type="submit" disabled={busy || readOnly || !draft.name.trim() || (!session && (!total || total > MAX_VERSION_IMAGES || invalid))}>
        {t(busy ? "cl.designImport.importing" : writePending ? "cl.designImport.retry" : "cl.proposal.save")}
      </button>
    </form>
  </Dialog>;
}

/** Project scope has its own lifetime. No samples, browser substitutes, or external providers enter this state. */
export default function DesignProposalWorkbench({ projectId, onReadOnly }: { projectId: string | null; onReadOnly?: (readOnly: boolean) => void }) {
  return <ProposalScope key={JSON.stringify(projectId)} projectId={projectId} onReadOnly={onReadOnly} />;
}

function ProposalScope({ projectId, onReadOnly }: { projectId: string | null; onReadOnly?: (readOnly: boolean) => void }) {
  const [sessions, setSessions] = useState<ProposalSession[]>([]);
  const [listState, setListState] = useState<"loading" | "ready" | "failed">("loading");
  const [hasMore, setHasMore] = useState(false);
  const listOffset = useRef(0);
  const [readOnly, setReadOnly] = useState(false);
  const [detail, setDetail] = useState<ProposalDetail | null>(null);
  const [reading, setReading] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [comparison, setComparison] = useState<ProposalVersion[] | null>(null);
  const [enlarged, setEnlarged] = useState<ProposalVersion | null>(null);
  const [imageIndex, setImageIndex] = useState(0);
  const [showOlder, setShowOlder] = useState(false);
  const [form, setForm] = useState<FormKind | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [writePending, setWritePending] = useState(false);
  const [deletion, setDeletion] = useState<{ token: string; sessionId: string; revision: number } | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const lock = useRef(false);
  const readSequence = useRef(0);
  const listSequence = useRef(0);
  const uploaded = useRef(new Map<File, StagedPreview>());
  const pendingWrite = useRef<{ action: VersionWrite; requestId: string } | null>(null);
  const current = detail?.session;
  const writable = !readOnly && current?.archived !== true;

  async function loadList(append = false) {
    const seq = ++listSequence.current;
    const offset = append ? listOffset.current : 0;
    setListState("loading");
    try {
      const result = await nativeProposalApi.read(projectId, { type: "list", offset });
      if (!active.current || listSequence.current !== seq) return;
      if (result.type !== "list") throw new Error("Proposal list was not returned");
      setReadOnly(result.readOnly === true);
      onReadOnly?.(result.readOnly === true);
      setSessions(rows => append ? [...rows, ...result.sessions.filter(row => !rows.some(item => item.id === row.id))] : result.sessions);
      listOffset.current = offset + result.sessions.length;
      setHasMore(result.hasMore);
      setListState("ready");
    } catch { if (active.current && listSequence.current === seq) setListState("failed"); }
  }

  useEffect(() => {
    active.current = true;
    void loadList();
    return () => { active.current = false; readSequence.current += 1; listSequence.current += 1; };
  }, [projectId]);

  function accept(next: ProposalDetail) {
    setDetail(next);
    setSessions(rows => [next.session, ...rows.filter(row => row.id !== next.session.id)]);
    setSelection(ids => ids.filter(id => next.versions.some(version => version.id === id)));
  }

  async function readSession(id: string, seq: number) {
    const response = await nativeProposalApi.read(projectId, { type: "detail", sessionId: id });
    if (!active.current || seq !== readSequence.current) return;
    if (response.type !== "detail" || response.detail.session.id !== id) throw new Error("Wrong proposal session");
    setReadOnly(response.readOnly === true);
    onReadOnly?.(response.readOnly === true);
    setDetail(response.detail);
  }

  async function open(id: string) {
    if (lock.current) return;
    const seq = ++readSequence.current;
    setReading(true); setError(false); setFormError(null);
    if (current?.id !== id) { setDetail(null); setSelection([]); setShowOlder(false); }
    try { await readSession(id, seq); }
    catch { if (active.current && seq === readSequence.current) setError(true); }
    finally { if (active.current && seq === readSequence.current) setReading(false); }
  }

  async function perform(task: () => Promise<void>, editing = false) {
    if (lock.current || readOnly || reading) return;
    lock.current = true; setBusy(true); setError(false); setFormError(null);
    try { await task(); }
    catch (cause) {
      if (!active.current) return;
      const failure = normalizeError(cause);
      if (editing) setFormError(rejectedWrite(failure) ? localizedErrorMessage(failure) : t("cl.designImport.failure"));
      else setError(true);
    }
    finally { lock.current = false; if (active.current) setBusy(false); }
  }

  function clearPending() { pendingWrite.current = null; setWritePending(false); }
  function resetSubmission() { uploaded.current.clear(); clearPending(); }
  function openForm(next: FormKind) { resetSubmission(); setFormError(null); setForm(next); }

  async function stageFile(sessionId: string, input: DesignImageInput) {
    const { file, title, requirement } = input;
    const cached = uploaded.current.get(file);
    // The native digest includes the image title and requirement, not only the file bytes.
    let staged: StagedPreview = cached && cached.input.title === title && cached.input.requirement === requirement
      ? cached : { uploadId: crypto.randomUUID(), input };
    if (staged.imageId && staged.verifiedAt !== undefined && Date.now() - staged.verifiedAt <= 10 * 60_000) return staged.imageId;
    const send = () => nativeProposalApi.stagePreview(projectId, sessionId, staged.uploadId, staged.input);
    uploaded.current.set(file, staged);
    let image: DesignImageSummary;
    try { image = await send(); }
    catch (cause) {
      const error = normalizeError(cause);
      if (!active.current || error.legacy || (error.code !== "CONFLICT" && error.code !== "NOT_FOUND")) throw cause;
      uploaded.current.delete(file);
      if (staged !== cached) throw cause;
      // Only a definitively rejected cached upload may be replaced, once. Keep the other IDs.
      staged = { uploadId: crypto.randomUUID(), input };
      uploaded.current.set(file, staged);
      image = await send();
    }
    if (typeof image.id !== "string" || !image.id.trim()) throw new Error("Image upload receipt missing");
    staged.imageId = image.id;
    staged.verifiedAt = Date.now();
    return image.id;
  }

  function save(draft: Draft, files: readonly File[], legacyIds: readonly string[]) {
    return perform(async () => {
      if (!form) return;
      let action: VersionWrite | Extract<ProposalWrite, { type: "createSession" }>;
      const replay = pendingWrite.current;
      if (replay) action = replay.action;
      else if (form.kind === "session") action = { type: "createSession", title: draft.name.trim(), requirement: draft.requirement.trim() };
      else {
        const total = files.length + legacyIds.length;
        if (!current || !writable || !total || total > MAX_VERSION_IMAGES) return;
        const previewIds: string[] = [...legacyIds];
        for (const file of files) {
          const imageId = await stageFile(current.id, {
            title: draft.name.trim(), requirement: draft.requirement.trim(), file,
          });
          if (!active.current) return;
          previewIds.push(imageId);
        }
        const content: ProposalContent = { ...draft, name: draft.name.trim(),
          visualFeatures: draft.visualFeatures.split(/\r?\n/u).map(line => line.trim()).filter(Boolean),
          sourceType: "manual_import", previewIds,
        };
        const version = form.kind === "version" ? form.parent : null;
        action = version
          ? { type: "appendVersion", sessionId: current.id, expectedRevision: current.revision, schemeId: version.schemeId, parentVersionId: version.id, ...content }
          : { type: "createScheme", sessionId: current.id, expectedRevision: current.revision, ...content };
      }
      if (!replay && action.type !== "createSession") {
        pendingWrite.current = { action, requestId: crypto.randomUUID() };
        setWritePending(true);
      }
      let response: ProposalWriteResult;
      try {
        response = await nativeProposalApi.write(projectId, action, pendingWrite.current?.requestId);
      } catch (cause) {
        const failure = normalizeError(cause);
        if (!active.current || action.type === "createSession" || !rejectedWrite(failure)) throw cause;
        clearPending();
        if (failure.code === "CONFLICT" || failure.code === "NOT_FOUND") {
          for (const staged of uploaded.current.values()) staged.verifiedAt = undefined;
        }
        if (failure.code !== "VALIDATION_ERROR") {
          // Refresh the CAS token, never the open form or its parent version. Only a user can resubmit.
          try { await readSession(action.sessionId, ++readSequence.current); }
          catch { if (active.current) setError(true); }
        }
        throw cause;
      }
      if (!active.current) return;
      if (response.type !== "detail" || (action.type !== "createSession" && (!detail || !confirmsVersion(action, detail, response)))) {
        throw new Error("Proposal save receipt missing or mismatched");
      }
      accept(response.detail);
      resetSubmission();
      if (form.kind === "session") { setSelection([]); setShowOlder(false); setForm({ kind: "scheme" }); } else setForm(null);
    }, true);
  }

  function change(action: ProposalWrite) {
    return perform(async () => {
      const response = await nativeProposalApi.write(projectId, action);
      if (!active.current) return;
      if (response.type !== "detail") throw new Error("Proposal update receipt missing");
      accept(response.detail);
    });
  }

  function compare() {
    if (!current || reading || lock.current || selection.length < 2 || selection.length > 4) return;
    const seq = ++readSequence.current;
    const ids = selection.slice();
    setReading(true); setError(false);
    void nativeProposalApi.read(projectId, { type: "compare", sessionId: current.id, versionIds: ids }).then(response => {
      if (!active.current || seq !== readSequence.current) return;
      if (response.type !== "compare" || response.sessionId !== current.id || response.versions.length !== ids.length
        || !ids.every(id => response.versions.some(version => version.id === id))) { setError(true); return; }
      setComparison(ids.map(id => response.versions.find(version => version.id === id)!));
    }, () => { if (active.current && seq === readSequence.current) setError(true); }).finally(() => {
      if (active.current && seq === readSequence.current) setReading(false);
    });
  }

  function remove(confirm: boolean) {
    if (!current) return;
    const { id: sessionId, revision: expectedRevision } = current;
    void perform(async () => {
      if (confirm && !deletion) return;
      const action: ProposalWrite = !confirm ? { type: "prepareDelete", sessionId, expectedRevision }
        : { type: "deleteSession", sessionId: deletion!.sessionId, expectedRevision: deletion!.revision, token: deletion!.token };
      const response = await nativeProposalApi.write(projectId, action);
      if (!active.current) return;
      if (!confirm && response.type === "deleteConfirmation") setDeletion({ token: response.token, sessionId, revision: expectedRevision });
      else if (confirm && response.type === "deleted" && response.sessionId === sessionId) {
        setDetail(null); setSelection([]); setDeletion(null);
        setSessions(rows => rows.filter(row => row.id !== sessionId));
        void loadList();
      } else throw new Error("Unexpected proposal deletion receipt");
    });
  }

  const latest = new Map<string, number>();
  for (const version of detail?.versions ?? []) latest.set(version.schemeId, Math.max(latest.get(version.schemeId) ?? 0, version.version));
  const versions = detail?.versions.filter(row => showOlder || row.version === latest.get(row.schemeId)
    || row.id === current?.selectedVersionId) ?? [];
  const titleOf = (version: ProposalVersion) => `${version.name} · V${version.version}`;
  function card(version: ProposalVersion, comparing = false) {
    const chosen = current?.selectedVersionId === version.id;
    const compareChosen = selection.includes(version.id);
    return <article key={version.id} className="cl-design-proposal-card" data-selected={chosen || undefined}>
      <div className="cl-design-proposal-media"><ProposalImage key={version.id} projectId={projectId} id={version.previewIds[0]} title={titleOf(version)} /></div>
      <div className="cl-design-proposal-heading">
        <h4>{titleOf(version)}</h4>
        {chosen && <span className="cl-proposal-badge">{t("cl.proposal.selected")}</span>}
      </div>
      <p className="cl-design-proposal-meta"><time dateTime={version.createdAt}>{dateLabel(version.createdAt)}</time> · {t(version.sourceType === "manual_import" ? "cl.proposal.manual" : "cl.proposal.sample")}</p>
      {version.description && <p className="cl-design-proposal-summary">{version.description}</p>}
      <div className="cl-design-proposal-actions">
        <button type="button" className="btn sm" onClick={() => { setImageIndex(0); setEnlarged(version); }} aria-label={t("cl.designImport.open", { title: titleOf(version) })}><Maximize size={14} aria-hidden="true" />{t("cl.proposal.enlarge")}</button>
        {!comparing && <label><input type="checkbox" checked={compareChosen} disabled={reading || busy || (!compareChosen && selection.length >= 4)}
          onChange={() => setSelection(ids => ids.includes(version.id) ? ids.filter(id => id !== version.id) : [...ids, version.id].slice(0, 4))} />{t("cl.proposal.includeCompare")}</label>}
        {current && <button type="button" className="btn sm" disabled={!writable || busy || reading || chosen}
          onClick={() => void change({ type: "selectVersion", sessionId: current.id, expectedRevision: current.revision, versionId: version.id })}>{t("cl.proposal.selectExact")}</button>}
        {!comparing && writable && latest.get(version.schemeId) === version.version && <button type="button" className="btn sm" disabled={busy || reading}
          onClick={() => openForm({ kind: "version", parent: version })}>{t("cl.proposal.addVersion")}</button>}
      </div>
    </article>;
  }

  return <section className="cl-design-proposals" aria-label={t("cl.proposal.history")}>
    <header className="cl-design-proposal-header">
      <h2>{t("cl.proposal.history")}</h2>
      <button type="button" className="btn sm primary" disabled={listState !== "ready" || readOnly || busy || reading} onClick={() => openForm({ kind: "session" })}><Plus size={14} aria-hidden="true" />{t("cl.proposal.newSession")}</button>
    </header>
    {readOnly && <p role="status">{t("cl.proposal.readOnly")}</p>}
    {!current && <>
      {listState === "loading" && <p role="status">{t("cl.proposal.loading")}</p>}
      {listState === "failed" && <div role="alert">{t("cl.proposal.readFailure")} <button type="button" className="btn sm" onClick={() => void loadList()}>{t("cl.designImport.retry")}</button></div>}
      {listState === "ready" && sessions.length === 0 && <p>{t("cl.proposal.noSessions")}</p>}
      {sessions.length > 0 && <ul className="cl-design-proposal-sessions">
        {sessions.map(session => <li key={session.id}>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void open(session.id)}>{session.title}</button>
          {session.archived && <span className="cl-proposal-badge">{t("cl.proposal.archived")}</span>}
          <time dateTime={session.updatedAt}>{dateLabel(session.updatedAt)}</time>
        </li>)}
      </ul>}
      {hasMore && <button type="button" className="btn sm" disabled={listState === "loading"} onClick={() => void loadList(true)}>{t("cl.proposal.more")}</button>}
    </>}
    {reading && <p role="status">{t("cl.proposal.loading")}</p>}
    {error && !deletion && <p role="alert">{t("cl.proposal.operationError")}{current && <button type="button" className="btn sm" onClick={() => void open(current.id)}>{t("cl.designImport.retry")}</button>}</p>}
    {current && <>
      <header className="cl-design-proposal-header">
        <h3>{current.title}</h3>
        <div className="cl-design-proposal-actions">
          <button type="button" className="btn sm" disabled={busy || reading} onClick={() => { setDetail(null); setSelection([]); setError(false); setShowOlder(false); void loadList(); }}>{t("cl.proposal.back")}</button>
          {writable && <button type="button" className="btn sm primary" disabled={busy || reading} onClick={() => openForm({ kind: "scheme" })}><ImagePlus size={14} aria-hidden="true" />{t("cl.proposal.newScheme")}</button>}
          <button type="button" className="btn sm" disabled={busy || reading || readOnly} onClick={() => void change({ type: "archiveSession", sessionId: current.id, expectedRevision: current.revision, archived: !current.archived })}>
            <Archive size={14} aria-hidden="true" />{t(current.archived ? "cl.proposal.restore" : "cl.proposal.archive")}
          </button>
          <button type="button" className="btn sm" disabled={busy || reading || readOnly} onClick={() => remove(false)}><Trash2 size={14} aria-hidden="true" />{t("cl.proposal.delete")}</button>
        </div>
      </header>
      {current.archived && <p><span className="cl-proposal-badge">{t("cl.proposal.archived")}</span></p>}
      {current.requirement && <p className="cl-design-proposal-summary">{current.requirement}</p>}
      <div className="cl-design-proposal-actions">
        <label><input type="checkbox" checked={showOlder} onChange={event => setShowOlder(event.target.checked)} />{t("cl.proposal.showOlder")}</label>
        <button type="button" className="btn sm" disabled={selection.length < 2 || reading || busy} onClick={compare}><GitCompare size={14} aria-hidden="true" />{t("cl.proposal.compareCount", { count: selection.length })}</button>
      </div>
      {versions.length ? <div className="cl-design-proposal-grid">{versions.map(version => card(version))}</div> : <p>{t("cl.proposal.noVersions")}</p>}
    </>}
    {form && <ProposalForm key={form.kind} form={form} projectId={projectId} requirement={current?.requirement ?? ""} busy={busy} error={formError} writePending={writePending}
      readOnly={readOnly || (form.kind !== "session" && !writable)}
      onCancel={() => {
        const reloadSessionId = pendingWrite.current && current?.id;
        setForm(null); resetSubmission();
        if (reloadSessionId) void open(reloadSessionId);
      }} onSubmit={save} />}
    {comparison && <Dialog open size="lg" title={t("cl.proposal.compare")} onClose={() => { setComparison(null); setSelection([]); }}>
      <div className="cl-design-proposal-grid cl-design-proposal-comparison">{comparison.map(version => card(version, true))}</div>
    </Dialog>}
    {enlarged && <Dialog open size="lg" title={titleOf(enlarged)} onClose={() => setEnlarged(null)}>
      <div className="cl-design-proposal-media cl-design-proposal-enlarged"><ProposalImage key={imageIndex} projectId={projectId} id={enlarged.previewIds[imageIndex]} title={titleOf(enlarged)} /></div>
      {enlarged.previewIds.length > 1 && <div className="cl-design-proposal-actions">
        <button type="button" className="btn sm" disabled={imageIndex === 0} onClick={() => setImageIndex(index => Math.max(0, index - 1))}>{t("cl.proposal.previousImage")}</button>
        <span aria-live="polite">{t("cl.proposal.imagePosition", { index: imageIndex + 1, count: enlarged.previewIds.length })}</span>
        <button type="button" className="btn sm" disabled={imageIndex + 1 >= enlarged.previewIds.length} onClick={() => setImageIndex(index => Math.min(enlarged.previewIds.length - 1, index + 1))}>{t("cl.proposal.nextImage")}</button>
      </div>}
      {enlarged.description && <p>{enlarged.description}</p>}
      {enlarged.requirement && <p>{enlarged.requirement}</p>}
      {enlarged.visualFeatures.length > 0 && <ul>{enlarged.visualFeatures.map((feature, index) => <li key={index}>{feature}</li>)}</ul>}
      {enlarged.layoutDescription && <p>{enlarged.layoutDescription}</p>}
      {enlarged.interactionDescription && <p>{enlarged.interactionDescription}</p>}
    </Dialog>}
    {deletion && <Dialog open title={t("cl.proposal.confirmDelete")} onClose={() => { if (!busy) { setDeletion(null); setError(false); } }}
      footer={<button type="button" className="btn sm danger" disabled={busy} onClick={() => remove(true)}>{t("cl.proposal.confirmDelete")}</button>}>
      <p>{t("cl.proposal.deleteHint")}</p>
      {error && <p role="alert">{t("cl.proposal.deleteFailure")}</p>}
    </Dialog>}
  </section>;
}
