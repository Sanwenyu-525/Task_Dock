//! 关联实体选择器。
//!
//! 规则（04 契约 §2.1 / 00 §6.3）：关联必须通过搜索选择器创建，内部 ID 仅作系统数据，
//! UI 不得要求用户手输数据库 ID。
//!
//! 已接入真实域接口：任务（capability_picker_options）、项目（workspace_project_list）、
//! 笔记（notes_list）、工作流（workflow_list）。Agent 会话与文件当前没有可用搜索接口，
//! UI 明确标注不支持并给出替代路径，同样不提供 ID 输入框。

import { useEffect, useState } from "react";
import { Link2 } from "lucide-react";
import { Combobox, Select } from "../../ui";
import {
  capabilityPickerOptions,
  notesList,
  workflowList,
  workspaceProjectList,
  type KnowledgeLink,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import type { Translator } from "./shared";

type TargetKind = KnowledgeLink["targetKind"];

interface PickerOption {
  value: string;
  label: string;
  hint?: string;
}

/** 当前具备搜索/列表接口的关联类型；其余类型显式标注不支持。 */
const SUPPORTED_KINDS: ReadonlyArray<TargetKind> = ["task", "project", "note", "workflow"];

const KIND_LABEL_KEY: Record<TargetKind,
  | "cap.kb.link.kind.task"
  | "cap.kb.link.kind.project"
  | "cap.kb.link.kind.note"
  | "cap.kb.link.kind.agent_session"
  | "cap.kb.link.kind.workflow"
  | "cap.kb.link.kind.file"> = {
  task: "cap.kb.link.kind.task",
  project: "cap.kb.link.kind.project",
  note: "cap.kb.link.kind.note",
  agent_session: "cap.kb.link.kind.agent_session",
  workflow: "cap.kb.link.kind.workflow",
  file: "cap.kb.link.kind.file",
};

interface LinkPickerFieldProps {
  t: Translator;
  projectId?: string | null;
  disabled?: boolean;
  /** 返回 true 表示父组件已完成添加；失败保留用户当前选择。 */
  onAdd: (kind: TargetKind, targetId: string, label: string) => Promise<boolean>;
}

export default function LinkPickerField({ t, projectId, disabled, onAdd }: LinkPickerFieldProps) {
  const [kind, setKind] = useState<TargetKind>("task");
  const [targetId, setTargetId] = useState("");
  const [label, setLabel] = useState("");
  const [options, setOptions] = useState<PickerOption[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const supported = SUPPORTED_KINDS.includes(kind);

  useEffect(() => {
    if (disabled) return;
    if (!supported) {
      setOptions([]);
      setOptionsError(null);
      return;
    }
    let cancelled = false;
    setLoadingOptions(true);
    setOptionsError(null);
    void (async () => {
      try {
        let next: PickerOption[] = [];
        if (kind === "task") {
          const picked = await capabilityPickerOptions(projectId ?? null);
          next = picked.tasks.map((task) => ({
            value: task.id,
            label: task.title,
            hint: task.status,
          }));
        } else if (kind === "project") {
          const response = await workspaceProjectList();
          next = response.projects.map((project) => ({ value: project.id, label: project.name }));
        } else if (kind === "note") {
          const notes = await notesList({ limit: 50 });
          next = notes.map((note) => ({
            value: note.id,
            label: note.title,
            hint: note.excerpt,
          }));
        } else if (kind === "workflow") {
          const workflows = await workflowList();
          next = workflows.map((workflow) => ({
            value: workflow.id,
            label: workflow.name,
            hint: workflow.description,
          }));
        }
        if (!cancelled) setOptions(next);
      } catch (e) {
        if (!cancelled) {
          setOptions([]);
          setOptionsError(errorMessage(e));
        }
      } finally {
        if (!cancelled) setLoadingOptions(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, projectId, disabled, supported]);

  function handleKindChange(next: string) {
    if (submitting) return;
    setKind(next as TargetKind);
    setTargetId("");
    setLabel("");
    setOptions([]);
    setOptionsError(null);
  }

  async function submit() {
    if (disabled || submitting) return;
    if (!supported) return;
    const target = targetId.trim();
    if (!target) return;
    setSubmitting(true);
    try {
      // 等待父组件真实完成添加：成功才清空，失败（false/抛出）保留选择与 label。
      const ok = await onAdd(kind, target, label.trim());
      if (ok) {
        setTargetId("");
        setLabel("");
      }
    } catch {
      // 父组件已负责错误 Toast；这里只保证选择不被清空。
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="kb-link-picker">
      <div className="cap-inline">
        <Select
          value={kind}
          options={(Object.keys(KIND_LABEL_KEY) as TargetKind[]).map((item) => ({
            value: item,
            label: t(KIND_LABEL_KEY[item]),
          }))}
          onChange={handleKindChange}
          ariaLabel={t("cap.doc.linkTarget")}
          size="sm"
          disabled={disabled || submitting}
        />
        <Combobox
          value={targetId}
          options={options}
          onChange={setTargetId}
          placeholder={t("cap.kb.link.pickerPlaceholder")}
          searchPlaceholder={t("cap.kb.link.pickerPlaceholder")}
          ariaLabel={t("cap.kb.link.pickerPlaceholder")}
          size="sm"
          disabled={disabled || submitting || !supported}
        />
      </div>
      {!supported ? (
        <p className="cap-muted">
          {kind === "agent_session" ? t("cap.kb.link.unsupported.session") : t("cap.kb.link.unsupported.file")}
        </p>
      ) : loadingOptions ? (
        <p className="cap-muted">{t("cap.kb.link.optionsLoading")}</p>
      ) : optionsError ? (
        <p className="cap-warning" role="alert">
          {t("cap.kb.link.optionsError")}: {optionsError}
        </p>
      ) : null}
      <label>
        {t("cap.doc.linkLabel")}
        <input
          className="ws-input"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder={t("cap.doc.linkLabel")}
          disabled={disabled || submitting}
        />
      </label>
      <button
        type="button"
        className="btn sm"
        disabled={disabled || submitting || !supported || !targetId.trim()}
        onClick={() => void submit()}
      >
        <Link2 size={12} aria-hidden="true" />
        {submitting ? t("cap.kb.link.adding") : t("cap.doc.addLink")}
      </button>
    </div>
  );
}
