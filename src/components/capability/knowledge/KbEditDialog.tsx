//! 新建 / 编辑知识库对话框。
//!
//! 只负责表单收集与校验提示；创建、更新与归属恢复由外壳组件调用桥接命令。

import { useEffect, useState } from "react";
import { Dialog, Select } from "../../ui";
import type { KnowledgeBase, KnowledgeBaseKind } from "../../../lib/bridge";
import type { Translator } from "./shared";

export interface KbEditPayload {
  name: string;
  description: string;
  kind: KnowledgeBaseKind;
  projectId: string | null;
  workspaceId: string | null;
}

interface KbEditDialogProps {
  t: Translator;
  open: boolean;
  mode: "create" | "edit";
  base: KnowledgeBase | null;
  projects: ReadonlyArray<{ id: string; name: string }>;
  activeProjectId?: string | null;
  defaultProjectId: string | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: KbEditPayload) => Promise<boolean>;
}

export default function KbEditDialog({
  t,
  open,
  mode,
  base,
  projects,
  activeProjectId,
  defaultProjectId,
  busy,
  onClose,
  onSubmit,
}: KbEditDialogProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<KnowledgeBaseKind>("personal");
  const [projectId, setProjectId] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  // 打开时按目标对象回填；新建对话框清空上次残留。
  useEffect(() => {
    if (!open) return;
    setFormError(null);
    if (mode === "edit" && base) {
      setName(base.name);
      setDescription(base.description);
      setKind(base.kind);
      setProjectId(base.projectId ?? "");
      setWorkspaceId(base.workspaceId ?? "");
    } else {
      setName("");
      setDescription("");
      setKind(defaultProjectId ? "project" : "personal");
      setProjectId(defaultProjectId ?? "");
      setWorkspaceId("");
    }
  }, [open, mode, base, defaultProjectId]);

  function handleKindChange(next: KnowledgeBaseKind) {
    setKind(next);
    setFormError(null);
    if (next !== "project") setProjectId("");
    else if (mode === "create" && !projectId && projects.some(({ id }) => id === activeProjectId)) {
      setProjectId(activeProjectId ?? "");
    }
    if (next !== "workspace") setWorkspaceId("");
  }

  async function submit() {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError(t("cap.kb.nameRequired"));
      return;
    }
    if (kind === "project" && !projectId) {
      setFormError(t("cap.kb.projectRequired"));
      return;
    }
    if (kind === "workspace" && !workspaceId) {
      setFormError(t("cap.kb.workspaceRequired"));
      return;
    }
    setFormError(null);
    await onSubmit({
      name: trimmedName,
      description: description.trim(),
      kind,
      projectId: kind === "project" ? projectId || null : null,
      workspaceId: kind === "workspace" ? workspaceId || null : null,
    });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={mode === "edit" ? t("cap.kb.editTitle") : t("cap.kb.newTitle")}
      size="sm"
      footer={
        <>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void submit()}>
            {t("cap.save")}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
        </>
      }
    >
      <div className="cap-form">
        <label>
          {t("cap.name")}
          <input
            className="ws-input"
            value={name}
            autoFocus
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          {t("cap.description")}
          <textarea
            className="ws-input"
            rows={3}
            maxLength={500}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <label>
          {t("cap.kb.kindLabel")}
          <Select
            value={kind}
            options={[
              { value: "personal", label: t("cap.kb.kind.personal") },
              { value: "project", label: t("cap.kb.kind.project") },
              { value: "workspace", label: t("cap.kb.kind.workspace") },
            ]}
            onChange={(value) => handleKindChange(value as KnowledgeBaseKind)}
            ariaLabel={t("cap.kb.kindLabel")}
            block
          />
        </label>
        {kind === "project" ? (
          <label>
            {t("cap.kb.projectLabel")}
            <Select
              value={projectId}
              options={[
                { value: "", label: t("cap.kb.projectPlaceholder") },
                ...projects.map((project) => ({ value: project.id, label: project.name })),
              ]}
              onChange={setProjectId}
              ariaLabel={t("cap.kb.projectLabel")}
              block
            />
          </label>
        ) : null}
        {kind === "workspace" ? (
          <label>
            {t("cap.kb.workspaceLabel")}
            <Select
              value={workspaceId}
              options={[
                { value: "", label: t("cap.kb.workspacePlaceholder") },
                ...projects.map((project) => ({ value: project.id, label: project.name })),
              ]}
              onChange={setWorkspaceId}
              ariaLabel={t("cap.kb.workspaceLabel")}
              block
            />
          </label>
        ) : null}
        <p className="cap-muted">
          {t(`cap.kb.bindingHint.${kind}` as "cap.kb.bindingHint.personal")}
        </p>
        {formError ? (
          <p className="cap-danger" role="alert">
            {formError}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
