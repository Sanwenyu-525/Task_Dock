import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, BookOpen, FileWarning, FolderOpen, ShieldAlert } from "lucide-react";
import {
  capabilitySkillDelete, capabilitySkillDocument, capabilitySkillSaveDocument,
  capabilitySkillSetEnabled, type SkillSummary,
} from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { errorMessage } from "../../../lib/errors";
import type { SkillDocument, SkillFileNode } from "../../../lib/contracts/models/capability-workspace";
import { ConfirmDialog, EmptyState, StatusBadge } from "../../ui";
import SkillFileTree from "./SkillFileTree";
import SkillFilePreview from "./SkillFilePreview";
import SkillInstallationInfo from "./SkillInstallationInfo";
import SkillGuideView from "./SkillGuideView";
import { buildSkillUsageGuide } from "./skillUsageGuide";
import { isSkillDescriptionMarker, type SkillRow } from "./types";
import { translatePrincipleText } from "../../../locales/zh-CN/skill-principle-terms";

type DetailView = "guide" | "files" | "source";
type SelectedFile = { relativePath: string; category?: SkillFileNode["category"]; heading?: string };

interface SkillDetailPaneProps {
  row: SkillRow | null;
  active: boolean;
  onRowChanged: () => void;
  onResolvedDescription?: (id: string, description: string) => void;
}

export default function SkillDetailPane({ row, active, onRowChanged, onResolvedDescription }: SkillDetailPaneProps) {
  const { locale, t } = useLocale();
  const [view, setView] = useState<DetailView>("guide");
  const [selectedFile, setSelectedFile] = useState<SelectedFile | null>(null);
  const [revision, setRevision] = useState(0);
  const [docDocument, setDocDocument] = useState<SkillDocument | null>(null);
  const [readError, setReadError] = useState("");
  const [docDraft, setDocDraft] = useState("");
  const [docEditing, setDocEditing] = useState(false);
  const [docSaving, setDocSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [editConfirmOpen, setEditConfirmOpen] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pendingLeaveRef = useRef<(() => void) | null>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const previewBack = useRef<HTMLButtonElement | null>(null);
  const previewRegion = useRef<HTMLDivElement | null>(null);
  const focusPreview = useRef(false);
  const rowId = row?.id;

  useEffect(() => {
    if (!active || !rowId) return;
    let current = true;
    setReadError("");
    setDocDocument(null);
    capabilitySkillDocument(rowId).then(doc => {
      if (current) setDocDocument(doc);
    }).catch((cause: unknown) => {
      if (current) setReadError(errorMessage(cause));
    });
    return () => { current = false; };
  }, [active, rowId, row?.updatedAt, revision]);

  const guide = useMemo(() => docDocument && buildSkillUsageGuide(docDocument.body), [docDocument]);
  const stored = row?.description ?? "";
  const resolved = useMemo(() => {
    if (!isSkillDescriptionMarker(stored) || docDocument?.installationId !== rowId || !docDocument) return "";
    const field = docDocument.frontmatterFields.find(f => f.key.toLowerCase() === "description")?.value;
    if (field && !isSkillDescriptionMarker(field)) return field;
    const block = /^description:[ \t]*[>|][-+]?[ \t]*\r?\n((?:[ \t]+[^\r\n]*(?:\r?\n|$))+)/mi.exec(docDocument.frontmatter);
    return block?.[1].trim().replace(/\s+/g, " ") ?? "";
  }, [stored, docDocument, rowId]);
  useEffect(() => {
    if (rowId && resolved) onResolvedDescription?.(rowId, resolved);
  }, [rowId, resolved, onResolvedDescription]);

  useLayoutEffect(() => {
    if (!origin.current) return;
    if (view === "files") previewBack.current?.focus();
    if (view === "guide") {
      origin.current.focus();
      origin.current = null;
    }
  }, [view]);

  useLayoutEffect(() => {
    if (focusPreview.current && previewRegion.current) {
      previewRegion.current.focus({ preventScroll: true });
      previewRegion.current.scrollIntoView?.({ block: "start" });
      focusPreview.current = false;
    }
  }, [selectedFile]);

  if (!row) {
    return (
      <section className="sk-detail">
        <EmptyState title={t("cap.skill.select")} hint={t("cap.skill.selectHint")} />
      </section>
    );
  }

  function leaveEditor(action?: () => void) {
    if (docSaving) return;
    const leave = () => {
      setDocEditing(false);
      setDirty(false);
      action?.();
    };
    if (dirty) {
      pendingLeaveRef.current = leave;
      setLeaveConfirmOpen(true);
    } else {
      leave();
    }
  }

  function openFromGuide(path: string, button: HTMLButtonElement, heading?: string) {
    origin.current = button;
    setSelectedFile({ relativePath: path, heading });
    setView("files");
  }

  function previewFile(file: SelectedFile) {
    leaveEditor(() => {
      focusPreview.current = true;
      setSelectedFile(file);
    });
  }

  async function openEditor() {
    if (!row) return;
    setError(null);
    try {
      const doc = await capabilitySkillDocument(row.id);
      setDocDocument(doc);
      setDocDraft(doc.rawContent);
      setDocEditing(true);
      setDirty(false);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function requestEditDocument() {
    if (!row) return;
    if (row.sourceKind === "discovered") {
      setEditConfirmOpen(true);
    } else {
      void openEditor();
    }
  }

  async function saveDocument() {
    if (!row || !docDocument) return;
    setDocSaving(true);
    setError(null);
    try {
      await capabilitySkillSaveDocument(row.id, docDraft);
      setNotice(t("cap.skill.docSaved"));
      setDirty(false);
      setRevision(value => value + 1);
      onRowChanged();
    } catch (e) {
      setError(t("cap.skill.docSaveError", { error: errorMessage(e) }));
    } finally {
      setDocSaving(false);
    }
  }

  async function toggleEnabled(enabled: boolean) {
    if (!row) return;
    try {
      await capabilitySkillSetEnabled(row.id, enabled);
      onRowChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function remove() {
    if (!row) return;
    try {
      await capabilitySkillDelete(row.id);
      setNotice(t("cap.skill.deleted"));
      onRowChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const description = guide?.purpose.split("\n")[0] || resolved || (!isSkillDescriptionMarker(stored) && stored) || guide?.excerpt.split("\n").find(text => text !== row.name) || t("cap.skill.noDescription");
  const introEnd = (guide?.commandGuide || guide?.principleGuide) && description.length > 240
    ? /^.{35,220}?(?=:\s|[。.!?](?:\s|$))/.exec(description)?.[0].length : undefined;
  const intro = introEnd ? description.slice(0, introEnd) : description;
  const parseError = docDocument?.parseError || row.parseError;
  return (
    <section className="sk-detail" aria-label={row.name}>
      {notice && <p className="sk-notice" role="status">{notice}</p>}
      {error && <div className="sk-detail-error" role="alert"><FileWarning size={13} />{error}</div>}
      <header className="sk-overview">
        <div className="sk-overview-head">
          <h2 className="sk-overview-name" tabIndex={-1}>{row.name}</h2>
          <StatusBadge tone={riskTone(row.riskLevel)} size="sm">
            {t(`cap.skill.risk.${row.riskLevel}` as "cap.skill.risk.low")}
          </StatusBadge>
          {row.missing && <StatusBadge tone="danger" size="sm">{t("cap.skill.missing")}</StatusBadge>}
          {!row.enabled && <StatusBadge tone="neutral" size="sm">{t("cap.skill.status.disabled")}</StatusBadge>}
        </div>
        <p className="sk-overview-desc">{guide?.principleGuide && locale === "zh-CN" ? translatePrincipleText(intro) : intro}</p>
        {introEnd && <details className="sk-guide-more"><summary>{t("cap.skill.commands.moreIntro")}</summary>
          <p className="sk-overview-desc">{description.slice(introEnd).replace(/^[:。.!?]\s*/, "")}</p></details>}
        {parseError && <div className="sk-overview-warning">
          <FileWarning size={13} />{t("cap.skill.parseError")} · {parseError}
        </div>}
      </header>
      <div className="sk-detail-nav ui-horizontal-tabs" role="group" aria-label={t("cap.skill.overviewTitle")}>
        {([
          ["guide", "cap.skill.guide.title", BookOpen],
          ["files", "cap.skill.filesTitle", FolderOpen],
          ["source", "cap.skill.guide.source", ShieldAlert],
        ] as const).map(([key, label, Icon]) => (
          <button key={key} type="button" aria-pressed={view === key} onClick={() => {
            if (view !== key) leaveEditor(() => { origin.current = null; setView(key); });
          }}>
            <span className="ui-horizontal-tab-label">
              <Icon size={14} aria-hidden="true" />{t(label)}
            </span>
          </button>
        ))}
      </div>
      <div hidden={view !== "guide"}>
        {guide ? <SkillGuideView guide={guide} description={description} onOpen={openFromGuide} installationId={row.id} skillName={row.name} />
          : readError ? <div className="sk-detail-error" role="alert">
            {t("cap.skill.guide.error", { error: readError })}
            <button type="button" className="btn sm" onClick={() => setRevision(value => value + 1)}>{t("common.retry")}</button>
          </div> : <p className="sk-muted" role="status">{t("cap.skill.previewLoading")}</p>}
      </div>
      {view === "source" && <SkillInstallationInfo row={row}
        onToggle={checked => void toggleEnabled(checked)} onRemove={() => void remove()} />}
      {view === "files" && <div className="sk-files">
        {origin.current && <button ref={previewBack} type="button" className="sk-guide-back"
          onClick={() => leaveEditor(() => setView("guide"))}>
          <ArrowLeft size={14} aria-hidden="true" />{t("cap.skill.guide.back")}
        </button>}
        {selectedFile && <div className="sk-preview-wrap" ref={previewRegion} tabIndex={-1}
          role="region" aria-label={t("cap.skill.previewTitle")}>
          {docEditing ? (
            <div className="sk-doc-editor">
              <div className="sk-preview-head">
                <span className="sk-preview-name">SKILL.md</span>
                <span className="sk-toolbar-spacer" />
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={docSaving}
                  onClick={() => void saveDocument()}
                >
                  {t("cap.skill.save")}
                </button>
                <button type="button" className="btn sm" onClick={() => leaveEditor()}>
                  {t("common.cancel")}
                </button>
              </div>
              <textarea
                className="sk-doc-textarea"
                aria-label={t("cap.skill.editDoc")}
                rows={16}
                value={docDraft}
                onChange={(event) => {
                  setDocDraft(event.target.value);
                  setDirty(true);
                }}
                spellCheck={false}
              />
              {docDocument?.parseError ? (
                <p className="sk-overview-warning">{t("cap.skill.parseError")}: {docDocument.parseError}</p>
              ) : null}
            </div>
          ) : (
            <SkillFilePreview
              key={selectedFile.relativePath}
              installationId={row.id}
              file={selectedFile}
              onOpenFile={path => previewFile({ relativePath: path })}
              onRequestEditDocument={requestEditDocument}
            />
          )}
        </div>}
        <SkillFileTree installationId={row.id} selectedPath={selectedFile?.relativePath ?? null}
          onSelectFile={previewFile} />
      </div>}
      <ConfirmDialog
        open={editConfirmOpen}
        title={t("cap.skill.discoveredEditTitle")}
        detail={t("cap.skill.discoveredEditDetail")}
        confirmLabel={t("cap.skill.editDoc")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          setEditConfirmOpen(false);
          void openEditor();
        }}
        onCancel={() => setEditConfirmOpen(false)}
      />
      <ConfirmDialog
        open={leaveConfirmOpen}
        title={t("cap.skill.dirtyTitle")}
        detail={t("cap.skill.dirtyDetail")}
        danger
        confirmLabel={t("cap.skill.confirmLeave")}
        cancelLabel={t("cap.skill.keepEditing")}
        onConfirm={() => {
          setLeaveConfirmOpen(false);
          const pending = pendingLeaveRef.current;
          pendingLeaveRef.current = null;
          pending?.();
        }}
        onCancel={() => {
          setLeaveConfirmOpen(false);
          pendingLeaveRef.current = null;
        }}
      />
    </section>
  );
}

function riskTone(risk: SkillSummary["riskLevel"]): "success" | "warning" | "danger" {
  return risk === "high" ? "danger" : risk === "medium" ? "warning" : "success";
}
