//! 单个配方步骤的编排卡片：上移/下移/删除 + 三类步骤专属配置。
//!
//! 知识检索（知识库多选 + query + limit）、MCP 工具调用（Server/工具选择 + 参数 JSON + 风险提示）、
//! 保存笔记（标题/内容模板）。保存前校验由 `shared.validateRecipe` 统一完成。

import { useState } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { Select, StatusBadge } from "../../ui";
import type {
  CapabilityPickerOptions,
  CapabilityRecipeStep,
} from "../../../lib/bridge";
import MultiPicker, { type PickerOption } from "./MultiPicker";
import { riskLabel, stepLabel, type Translator } from "./shared";
import { pickerScopeLabel } from "../pickerScopeLabel";

export interface StepEditorProps {
  t: Translator;
  step: CapabilityRecipeStep;
  index: number;
  total: number;
  options: CapabilityPickerOptions | null;
  argsText: string | undefined;
  disabled: boolean;
  issues: readonly string[];
  onStepChange: (index: number, next: CapabilityRecipeStep) => void;
  onArgsText: (index: number, text: string) => void;
  onRemove: (index: number) => void;
  onMove: (index: number, delta: -1 | 1) => void;
}

const TOOL_SEP = "::";

export default function StepEditor({
  t,
  step,
  index,
  total,
  options,
  argsText,
  disabled,
  issues,
  onStepChange,
  onArgsText,
  onRemove,
  onMove,
}: StepEditorProps) {
  const kbOptions: PickerOption[] = (options?.knowledgeBases ?? []).map((kb) => ({
    value: kb.id,
    label: kb.name,
    hint: pickerScopeLabel(t, kb.scope),
  }));

  const toolOptions: PickerOption[] = (options?.mcpTools ?? []).map((tool) => ({
    value: `${tool.serverId}${TOOL_SEP}${tool.toolName}`,
    label: `${tool.serverName} / ${tool.toolName}`,
    hint: riskLabel(t, tool.riskLevel),
  }));

  const currentToolValue =
    step.type === "mcp_tool" ? `${step.serverId}${TOOL_SEP}${step.toolName}` : "";
  const currentTool =
    step.type === "mcp_tool"
      ? options?.mcpTools.find(
          (tool) => tool.serverId === step.serverId && tool.toolName === step.toolName,
        )
      : undefined;

  const [expanded, setExpanded] = useState(() => step.type === "knowledge_search" ? !step.query
    : step.type === "mcp_tool" ? !step.toolName : !step.title);
  let summary: string;
  if (step.type === "knowledge_search") {
    const sources = step.kbIds.map(id => kbOptions.find(kb => kb.value === id)?.label ?? t("cap.recipe.unavailableKb"));
    const scope = !sources.length ? t("cap.recipe.visibleSources") : !options
      ? t("cap.recipe.sourceCount", { count: sources.length }) : sources.join(t("cap.recipe.separator"));
    summary = step.query.trim() ? t("cap.recipe.searchSummary", { scope, query: step.query, count: step.limit })
      : t("cap.recipe.searchSetup");
  } else if (step.type === "save_note") {
    summary = t(index > 0 ? "cap.recipe.noteSummary" : "cap.recipe.firstNoteSummary", { title: step.title || t("cap.recipe.untitled") });
  } else {
    summary = step.toolName ? t("cap.recipe.toolSummary", { tool: currentTool ? currentTool.serverName + " / " + currentTool.toolName : step.toolName })
      : t("cap.recipe.toolSetup");
  }
  return (
    <div className="cap-step rcp-step">
      <div className="cap-step-head">
        <strong>
          {index + 1}. {stepLabel(t, step.type)}
        </strong>
        <span className="cap-toolbar-spacer" />
        <button
          type="button"
          className="icon-btn sm"
          aria-label={t("cap.recipe.moveUp")}
          disabled={disabled || index === 0}
          onClick={() => onMove(index, -1)}
        >
          <ArrowUp size={12} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          aria-label={t("cap.recipe.moveDown")}
          disabled={disabled || index === total - 1}
          onClick={() => onMove(index, 1)}
        >
          <ArrowDown size={12} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          aria-label={t("cap.recipe.removeStep")}
          disabled={disabled}
          onClick={() => onRemove(index)}
        >
          <Trash2 size={12} aria-hidden="true" />
        </button>
      </div>

      <p className="rcp-step-summary">{summary}</p>
      <details className="rcp-step-settings" open={expanded || issues.length > 0} onToggle={e => setExpanded(e.currentTarget.open)}>
        <summary>{t("cap.recipe.stepSettings")}</summary>
      {step.type === "knowledge_search" ? (
        <div className="cap-form">
          <label>
            {t("cap.recipe.kb")}
            <MultiPicker
              t={t}
              options={kbOptions}
              selected={step.kbIds}
              loading={!options}
              onChange={(kbIds) => onStepChange(index, { ...step, kbIds })}
              ariaLabel={t("cap.recipe.kb")}
              disabled={disabled}
            />
          </label>
          <p className="cap-muted">{t("cap.recipe.kbScopeHint")}</p>
          <label>
            {t("cap.recipe.query")}
            <input
              className="ws-input"
              value={step.query}
              disabled={disabled}
              onChange={(event) => onStepChange(index, { ...step, query: event.target.value })}
            />
          </label>
          <label>
            {t("cap.recipe.limit")}
            <input
              className="ws-input"
              type="number"
              min={1}
              max={20}
              value={step.limit}
              disabled={disabled}
              onChange={(event) =>
                onStepChange(index, { ...step, limit: Number(event.target.value) || 1 })
              }
            />
          </label>
        </div>
      ) : null}

      {step.type === "mcp_tool" ? (
        <div className="cap-form">
          <label>
            {t("cap.recipe.tool")}
            <Select
              value={currentToolValue}
              options={toolOptions}
              onChange={(value) => {
                const [serverId, toolName] = value.split(TOOL_SEP);
                const tool = options?.mcpTools.find(
                  (item) => item.serverId === serverId && item.toolName === toolName,
                );
                onStepChange(index, {
                  ...step,
                  serverId,
                  toolName,
                  highRisk: tool?.riskLevel === "high",
                });
              }}
              ariaLabel={t("cap.recipe.tool")}
              block
              disabled={disabled}
            />
          </label>
          <label>
            {t("cap.recipe.argsJson")}
            <textarea
              className="ws-input cap-json"
              rows={4}
              value={argsText ?? JSON.stringify(step.args ?? {}, null, 2)}
              disabled={disabled}
              aria-label={t("cap.recipe.argsEditor")}
              onChange={(event) => onArgsText(index, event.target.value)}
            />
          </label>
          {currentTool ? (
            <StatusBadge tone={currentTool.riskLevel === "high" ? "danger" : "neutral"} size="sm">
              {riskLabel(t, currentTool.riskLevel)}
            </StatusBadge>
          ) : null}
          {step.highRisk ? (
            <div className="cap-warning">
              <span>{t("cap.recipe.highRiskHint")}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {step.type === "save_note" ? (
        <label className="cap-form">
          {t("cap.recipe.noteTitle")}
          <input
            className="ws-input"
            value={step.title}
            maxLength={200}
            disabled={disabled}
            onChange={(event) => onStepChange(index, { ...step, title: event.target.value })}
          />
        </label>
      ) : null}

      </details>
      {issues.length > 0 ? (
        <div className="cap-danger" role="alert">
          {issues.map((issue) => (
            <p key={issue}>{issue}</p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
