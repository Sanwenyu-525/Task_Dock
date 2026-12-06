//! 资源配置面板（中段）：基础信息 + 知识库 / Skill / MCP 工具 / 任务四类搜索选择器。
//!
//! 所有候选来自 `capabilityPickerOptions`；已选资源展示作用域与风险，不手输数据库 ID。

import { AlertTriangle } from "lucide-react";
import { Select } from "../../ui";
import { pickerScopeLabel } from "../pickerScopeLabel";
import type {
  CapabilityContextConfig,
  CapabilityPickerOptions,
} from "../../../lib/bridge";
import ResourcePicker, { type PickerOption } from "./ResourcePicker";
import { riskLabel, toolRefKey, type ContextDraft, type Translator } from "./shared";

export interface ResourceConfigPanelProps {
  t: Translator;
  draft: ContextDraft;
  options: CapabilityPickerOptions | null;
  optionsLoading: boolean;
  projects: readonly { id: string; name: string }[];
  busy: boolean;
  onDraftPatch: (patch: Partial<ContextDraft>) => void;
  onConfigPatch: (patch: Partial<CapabilityContextConfig>) => void;
  onOrphanToGlobal: () => void;
}

export default function ResourceConfigPanel({
  t,
  draft,
  options,
  optionsLoading,
  projects,
  busy,
  onDraftPatch,
  onConfigPatch,
  onOrphanToGlobal,
}: ResourceConfigPanelProps) {
  const kbOptions: PickerOption[] = (options?.knowledgeBases ?? []).map((kb) => ({
    value: kb.id,
    label: kb.name,
    hint: t("cap.ctx.scopeHint", { scope: pickerScopeLabel(t, kb.scope) }),
  }));

  const skillOptions: PickerOption[] = (options?.skills ?? []).map((skill) => ({
    value: skill.id,
    label: skill.name,
    hint: `${t("cap.ctx.scopeHint", { scope: pickerScopeLabel(t, skill.scope) })} · ${riskLabel(t, skill.riskLevel)}`,
  }));

  const toolOptions: PickerOption[] = (options?.mcpTools ?? []).map((tool) => ({
    value: toolRefKey(tool.serverId, tool.toolName),
    label: `${tool.serverName} / ${tool.toolName}`,
    hint: riskLabel(t, tool.riskLevel),
  }));

  const taskOptions: PickerOption[] = (options?.tasks ?? []).map((task) => ({
    value: task.id,
    label: task.title,
    hint: task.status,
  }));

  const selectedToolKeys = draft.config.mcpTools.map((ref) =>
    toolRefKey(ref.serverId, ref.toolName),
  );

  function onToolChange(nextKeys: string[]) {
    const next = nextKeys.map((key) => {
      const [serverId, toolName] = key.split("::");
      return { serverId, toolName };
    });
    onConfigPatch({ mcpTools: next });
  }

  return (
    <div className="cap-detail">
      <div className="cap-card">
        <div className="cap-card-title">{t("cap.ctx.resourceSection")}</div>
        <div className="cap-form">
          <label>
            {t("cap.name")}
            <input
              className="ws-input"
              value={draft.name}
              maxLength={80}
              disabled={busy}
              onChange={(event) => onDraftPatch({ name: event.target.value })}
            />
          </label>
          <label>
            {t("cap.description")}
            <textarea
              className="ws-input"
              rows={2}
              maxLength={1000}
              value={draft.description}
              disabled={busy}
              onChange={(event) => onDraftPatch({ description: event.target.value })}
            />
          </label>
          <label>
            {t("cap.project")}
            <Select
              value={draft.projectId}
              options={[
                { value: "", label: t("cap.ctx.noProject") },
                ...projects.map((project) => ({ value: project.id, label: project.name })),
              ]}
              onChange={(value) => onDraftPatch({ projectId: value })}
              ariaLabel={t("cap.project")}
              block
              disabled={busy}
            />
          </label>
          {draft.scopeKind === "orphaned" ? (
            <div className="cap-warning" role="alert">
              <AlertTriangle size={13} aria-hidden="true" />
              <span>
                {t("cap.ctx.orphan", { project: draft.orphanProjectId ?? "" })}
                {t("cap.ctx.orphanHint")}
              </span>
              <button type="button" className="btn sm" disabled={busy} onClick={onOrphanToGlobal}>
                {t("cap.ctx.toGlobal")}
              </button>
            </div>
          ) : null}
          <label>
            {t("cap.ctx.rules")}
            <textarea
              className="ws-input"
              rows={3}
              maxLength={4000}
              value={draft.config.rules}
              disabled={busy}
              onChange={(event) => onConfigPatch({ rules: event.target.value })}
            />
          </label>
        </div>
      </div>

      <div className="cap-card">
        <div className="cap-card-title">{t("cap.ctx.bindKb")}</div>
        {draft.projectId && <p className="cap-muted">{t("cap.ctx.projectKnowledgeHint")}</p>}
        <ResourcePicker
          t={t}
          options={kbOptions}
          selected={draft.config.kbIds}
          onChange={(kbIds) => onConfigPatch({ kbIds })}
          ariaLabel={t("cap.ctx.pickKb")}
          disabled={busy}
          loading={optionsLoading}
        />
      </div>

      <div className="cap-card">
        <div className="cap-card-title">{t("cap.ctx.bindSkills")}</div>
        <ResourcePicker
          t={t}
          options={skillOptions}
          selected={draft.config.skillIds}
          onChange={(skillIds) => onConfigPatch({ skillIds })}
          ariaLabel={t("cap.ctx.pickSkills")}
          disabled={busy}
          loading={optionsLoading}
        />
      </div>

      <div className="cap-card">
        <div className="cap-card-title">{t("cap.ctx.bindTools")}</div>
        <ResourcePicker
          t={t}
          options={toolOptions}
          selected={selectedToolKeys}
          onChange={onToolChange}
          ariaLabel={t("cap.ctx.pickTools")}
          disabled={busy}
          loading={optionsLoading}
        />
      </div>

      <div className="cap-card">
        <div className="cap-card-title">{t("cap.ctx.bindTasks")}</div>
        <ResourcePicker
          t={t}
          options={taskOptions}
          selected={draft.config.taskIds}
          onChange={(taskIds) => onConfigPatch({ taskIds })}
          ariaLabel={t("cap.ctx.pickTasks")}
          disabled={busy}
          loading={optionsLoading}
        />
      </div>
    </div>
  );
}
