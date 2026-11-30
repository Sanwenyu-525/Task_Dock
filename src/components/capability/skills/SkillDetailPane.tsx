//! 右栏：概览 + 文件资源管理器 + 风险与来源 + 文件预览。
//!
//! - 概览展示 Adapter、来源根、作用域、Package/Manifest 哈希、Agent 加载状态、
//!   访问状态、风险提示与解析错误；加载状态 unknown 明确标注「无法验证」。
//! - SKILL.md 编辑：读取返回 rawContent/body/frontmatter，保存传完整 raw；
//!   发现型 Skill 进入编辑前必须提示会修改源目录；未保存草稿切换前显式确认。

import { useEffect, useRef, useState } from "react";
import { Copy, Check, FileWarning, ShieldAlert } from "lucide-react";
import {
  capabilitySkillDelete,
  capabilitySkillDocument,
  capabilitySkillSaveDocument,
  capabilitySkillSetEnabled,
  type SkillSummary,
} from "../../../lib/bridge";
import { useLocale } from "../../../hooks/useLocale";
import { errorMessage } from "../../../lib/errors";
import { copyText } from "../../../lib/clipboard";
import type {
  SkillDocument,
  SkillFileNode,
} from "../../../lib/contracts/models/capability-workspace";
import { ConfirmDialog, EmptyState, StatusBadge, Switch } from "../../ui";
import SkillFileTree from "./SkillFileTree";
import SkillFilePreview from "./SkillFilePreview";
import { rowScope, type SkillRow } from "./types";

interface SkillDetailPaneProps {
  row: SkillRow | null;
  onRowChanged: () => void;
}

const LOAD_STATE_KEY: Record<string, "unknown" | "loaded" | "notLoaded"> = {
  unknown: "unknown",
  loaded: "loaded",
  not_loaded: "notLoaded",
};

export default function SkillDetailPane({ row, onRowChanged }: SkillDetailPaneProps) {
  const { t } = useLocale();
  const [selectedFile, setSelectedFile] = useState<SkillFileNode | null>(null);

  const [docDocument, setDocDocument] = useState<SkillDocument | null>(null);
  const [docDraft, setDocDraft] = useState("");
  const [docEditing, setDocEditing] = useState(false);
  const [docSaving, setDocSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [editConfirmOpen, setEditConfirmOpen] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pendingLeaveRef = useRef<(() => void) | null>(null);

  // 切换安装实例时重置文件选择；有未保存草稿先弹确认。
  const lastRowRef = useRef<string | null>(null);
  useEffect(() => {
    const nextId = row?.id ?? null;
    if (lastRowRef.current && lastRowRef.current !== nextId) {
      if (dirty) {
        pendingLeaveRef.current = () => resetForRow();
        setLeaveConfirmOpen(true);
        return;
      }
      resetForRow();
    } else {
      resetForRow();
    }
    lastRowRef.current = nextId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.id]);

  function resetForRow() {
    setSelectedFile(null);
    setDocDocument(null);
    setDocDraft("");
    setDocEditing(false);
    setDirty(false);
    setEditConfirmOpen(false);
    setLeaveConfirmOpen(false);
    pendingLeaveRef.current = null;
  }

  if (!row) {
    return (
      <section className="sk-detail">
        <EmptyState title={t("cap.skill.select")} hint={t("cap.skill.selectHint")} />
      </section>
    );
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
      const refreshed = await capabilitySkillDocument(row.id);
      setDocDocument(refreshed);
      setDocDraft(refreshed.rawContent);
      onRowChanged();
    } catch (e) {
      setError(t("cap.skill.docSaveError", { error: errorMessage(e) }));
    } finally {
      setDocSaving(false);
    }
  }

  function requestCancelEdit() {
    if (dirty) {
      pendingLeaveRef.current = () => setDocEditing(false);
      setLeaveConfirmOpen(true);
    } else {
      setDocEditing(false);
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

  const loadStateKey = row.agentLoadState
    ? LOAD_STATE_KEY[row.agentLoadState] ?? "unknown"
    : "unknown";

  return (
    <section className="sk-detail">
      {notice ? <p className="sk-notice">{notice}</p> : null}
      {error ? (
        <div className="sk-detail-error" role="alert">
          <FileWarning size={13} className="sk-danger" /> {error}
        </div>
      ) : null}

      <div className="sk-overview">
        <div className="sk-overview-head">
          <span className="sk-overview-name">{row.name}</span>
          <StatusBadge tone={riskTone(row.riskLevel)} size="sm">
            {t(`cap.skill.risk.${row.riskLevel}` as "cap.skill.risk.low")}
          </StatusBadge>
          {row.missing ? (
            <StatusBadge tone="danger" size="sm">{t("cap.skill.missing")}</StatusBadge>
          ) : null}
          {!row.enabled ? (
            <StatusBadge tone="neutral" size="sm">{t("cap.skill.status.disabled")}</StatusBadge>
          ) : null}
        </div>
        <p className="sk-overview-desc">{row.description || t("cap.skill.noDescription")}</p>

        <dl className="sk-kv">
          <dt>{t("cap.skill.metaAdapter")}</dt>
          <dd>{row.adapterName || row.adapterId || "—"}</dd>
          <dt>{t("cap.skill.metaSourceRoot")}</dt>
          <dd data-tip={row.sourcePath}>{row.sourcePath || "—"}</dd>
          <dt>{t("cap.skill.metaSourceScope")}</dt>
          <dd>{t(`cap.skill.scope.${rowScope(row)}` as "cap.skill.scope.user")}</dd>
          <dt>{t("cap.skill.metaPackageId")}</dt>
          <dd className="sk-kv-code">{row.packageId || "—"}</dd>
          <dt>{t("cap.skill.metaManifestHash")}</dt>
          <dd className="sk-kv-code">
            {row.manifestHash || "—"}
            {row.manifestHash ? <CopyHashButton text={row.manifestHash} /> : null}
          </dd>
          <dt>{t("cap.skill.metaPackageHash")}</dt>
          <dd className="sk-kv-code">
            {row.packageHash || "—"}
            {row.packageHash ? <CopyHashButton text={row.packageHash} /> : null}
          </dd>
          <dt>{t("cap.skill.metaLoadState")}</dt>
          <dd>
            <StatusBadge tone={loadStateKey === "loaded" ? "success" : "neutral"} size="sm">
              {t(`cap.skill.loadState.${loadStateKey}` as "cap.skill.loadState.unknown")}
            </StatusBadge>
          </dd>
          <dt>{t("cap.skill.metaAccess")}</dt>
          <dd>{accessLabel(row.accessStatus, t)}</dd>
        </dl>

        {row.parseError ? (
          <div className="sk-overview-warning">
            <FileWarning size={12} className="sk-danger" />
            <span>{t("cap.skill.parseError")}: {row.parseError}</span>
          </div>
        ) : null}

        <div className="sk-overview-risk">
          <div className="sk-overview-risk-title">
            <ShieldAlert size={13} /> {t("cap.skill.riskNotes")}
          </div>
          {row.riskNotes.length === 0 ? (
            <p className="sk-muted">{t("cap.skill.riskNotesEmpty")}</p>
          ) : (
            row.riskNotes.map((note, index) => (
              <div key={`${note.kind}-${index}`} className="sk-risk-note">
                <strong>{note.kind}</strong> · {note.detail}（{note.file}）
              </div>
            ))
          )}
          <p className="sk-muted">{t("cap.skill.noExecution")}</p>
        </div>

        <div className="sk-overview-actions">
          <Switch
            checked={row.enabled}
            onChange={(checked) => void toggleEnabled(checked)}
            label={t("cap.skill.lifecycleEnable")}
            ariaLabel={t("cap.skill.lifecycleEnable")}
          />
          {row.sourceKind === "imported" ? (
            <button type="button" className="btn sm danger" onClick={() => void remove()}>
              {t("cap.skill.lifecycleDelete")}
            </button>
          ) : (
            <span className="sk-muted">{t("cap.skill.lifecycleDeleteHint")}</span>
          )}
        </div>
      </div>

      <div className="sk-files">
        <div className="sk-files-title">{t("cap.skill.filesTitle")}</div>
        <SkillFileTree
          installationId={row.id}
          selectedPath={selectedFile?.relativePath ?? null}
          onSelectFile={setSelectedFile}
        />
      </div>

      <div className="sk-preview-wrap">
        {docEditing ? (
          <div className="sk-doc-editor">
            <div className="sk-preview-head">
              <span className="sk-preview-name">SKILL.md</span>
              <span className="sk-toolbar-spacer" />
              <button type="button" className="btn sm" onClick={requestCancelEdit}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="btn sm primary"
                disabled={docSaving}
                onClick={() => void saveDocument()}
              >
                {t("cap.skill.save")}
              </button>
            </div>
            <textarea
              className="sk-doc-textarea"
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
            installationId={row.id}
            file={selectedFile}
            editingDocument={false}
            onRequestEditDocument={requestEditDocument}
          />
        )}
      </div>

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

function accessLabel(
  access: SkillRow["accessStatus"],
  t: (key: "cap.skill.access.ok" | "cap.skill.access.unreadable" | "cap.skill.access.permission_denied" | "cap.skill.access.unknown") => string,
): string {
  switch (access) {
    case "ok":
      return t("cap.skill.access.ok");
    case "unreadable":
      return t("cap.skill.access.unreadable");
    case "permission_denied":
      return t("cap.skill.access.permission_denied");
    default:
      return t("cap.skill.access.unknown");
  }
}

function CopyHashButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="sk-copy-btn"
      aria-label="copy"
      onClick={async () => {
        await copyText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }}
    >
      {copied ? <Check size={11} /> : <Copy size={11} />}
    </button>
  );
}
