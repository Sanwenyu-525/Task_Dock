//! 工具调试器：请求/响应分离的专业调用界面。
//!
//! - 参数双模式：Schema 表单 / 原始 JSON，切换时保留内容；提交前做真实校验，无效请求不发出。
//! - 授权流程以后端返回为准：`confirmation_required` 弹确认面板，用一次性 authorizationId 再次调用；
//!   前端布尔值、工具描述与 allowHighRisk 偏好都不构成授权。
//! - 响应区支持格式化 JSON / 原始文本切换、复制与错误诊断（耗时、错误码/消息）。

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  capabilityMcpServerCall,
  type ExternalMcpServer,
  type McpCallOutcome,
  type McpToolInfo,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { copyText } from "../../../lib/clipboard";
import { useLocale } from "../../../hooks/useLocale";
import { StatusBadge, Switch, type StatusTone } from "../../ui";
import {
  fieldType,
  parseArgsJson,
  parseSchema,
  serializeFormValues,
  validateArgs,
  type FieldType,
  type ValidationIssue,
} from "./schema";
import { annotationsEntries, prettyJson, truncateMiddle } from "./format";
import JsonBlock from "./JsonBlock";

interface McpCallDebuggerProps {
  server: ExternalMcpServer;
  tool: McpToolInfo;
  onCallCompleted: () => void;
}

type Mode = "form" | "json";
type ResponseView = "formatted" | "raw";

const RISK_TONE: Record<McpToolInfo["riskLevel"], StatusTone> = {
  low: "success",
  medium: "warning",
  high: "danger",
  unknown: "neutral",
};

const FIELD_TYPE_KEY: Record<FieldType, string> = {
  string: "cap.mcp.fieldType.string",
  number: "cap.mcp.fieldType.number",
  boolean: "cap.mcp.fieldType.boolean",
  enum: "cap.mcp.fieldType.enum",
  array: "cap.mcp.fieldType.array",
  object: "cap.mcp.fieldType.object",
  unknown: "cap.mcp.fieldType.unknown",
};

export default function McpCallDebugger({ server, tool, onCallCompleted }: McpCallDebuggerProps) {
  const { t } = useLocale();
  const schema = useMemo(() => parseSchema(tool.inputSchema), [tool.inputSchema]);
  const disabled = !server.enabled || server.status === "disabled";

  const [mode, setMode] = useState<Mode>("form");
  const [formValues, setFormValues] = useState<Record<string, unknown>>({});
  const [jsonText, setJsonText] = useState("{}");
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<McpCallOutcome | null>(null);
  const [confirmation, setConfirmation] = useState<{ outcome: McpCallOutcome; argsJson: string } | null>(
    null,
  );
  const [responseView, setResponseView] = useState<ResponseView>("formatted");
  const [copied, setCopied] = useState(false);
  const [responseError, setResponseError] = useState<string | null>(null);

  // 切换工具时重置调试会话；表单按 schema 初始化为空值。
  useEffect(() => {
    const initial: Record<string, unknown> = {};
    for (const [field, prop] of Object.entries(schema.properties)) {
      const type = fieldType(prop);
      if (type === "boolean") initial[field] = false;
      else if (type === "array" || type === "object") initial[field] = "[]";
      else initial[field] = "";
    }
    setFormValues(initial);
    setJsonText("{}");
    setIssues([]);
    setOutcome(null);
    setConfirmation(null);
    setResponseError(null);
    setResponseView("formatted");
    setCopied(false);
  }, [tool.name, schema]);

  const annotations = useMemo(() => annotationsEntries(tool.annotations), [tool.annotations]);

  function issueMessage(issue: ValidationIssue): string {
    const field = issue.field || t("cap.mcp.argsJson");
    switch (issue.code) {
      case "required":
        return t("cap.mcp.validation.required", { field });
      case "type":
        return t("cap.mcp.validation.type", { field, type: issue.expected ?? "unknown" });
      case "enum":
        return t("cap.mcp.validation.enum", { field });
      case "number":
        return t("cap.mcp.validation.number", { field });
      case "invalidJson":
        return t("cap.mcp.validation.invalidJson", { field });
    }
  }

  /** 汇总当前模式下的参数；返回 argsJson 或校验问题。 */
  function collectArgs(): { argsJson: string; issues: ValidationIssue[] } | null {
    if (mode === "form") {
      const { value, issues: formIssues } = serializeFormValues(schema, formValues);
      if (formIssues.length > 0) return { argsJson: "", issues: formIssues };
      return { argsJson: JSON.stringify(value), issues: [] };
    }
    const parsed = parseArgsJson(jsonText);
    if (!parsed.ok) {
      return { argsJson: "", issues: [{ field: "", code: "invalidJson" }] };
    }
    const validationIssues = validateArgs(schema, parsed.value);
    if (validationIssues.length > 0) return { argsJson: "", issues: validationIssues };
    const normalized =
      typeof parsed.value === "object" && parsed.value !== null
        ? JSON.stringify(parsed.value)
        : jsonText.trim();
    return { argsJson: normalized, issues: [] };
  }

  function switchMode(next: Mode) {
    if (next === mode) return;
    if (next === "json") {
      // 模式切换只做内容搬运，不阻断；必填/类型校验在提交时统一进行。
      const { value } = serializeFormValues(schema, formValues);
      setJsonText(JSON.stringify(value, null, 2));
      setIssues([]);
      setMode("json");
    } else {
      const parsed = parseArgsJson(jsonText);
      if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null) {
        setIssues([{ field: "", code: "invalidJson" }]);
        return;
      }
      const nextValues: Record<string, unknown> = {};
      for (const [field, prop] of Object.entries(schema.properties)) {
        const raw = (parsed.value as Record<string, unknown>)[field];
        const type = fieldType(prop);
        if (type === "array" || type === "object") {
          nextValues[field] = raw === undefined ? "" : JSON.stringify(raw, null, 2);
        } else {
          nextValues[field] = raw === undefined ? "" : (raw as unknown);
        }
      }
      setFormValues(nextValues);
      setIssues([]);
      setMode("form");
    }
  }

  async function call(authorizationId?: string | null, argsJson?: string) {
    const payload = argsJson ?? collectArgs()?.argsJson;
    if (!payload) return;
    setBusy(true);
    setResponseError(null);
    try {
      const next = await capabilityMcpServerCall(server.id, tool.name, payload, authorizationId ?? null);
      if (next.status === "confirmation_required") {
        setConfirmation({ outcome: next, argsJson: payload });
        setOutcome(null);
      } else {
        setOutcome(next);
        setConfirmation(null);
      }
      onCallCompleted();
    } catch (e) {
      setResponseError(errorMessage(e));
      onCallCompleted();
    } finally {
      setBusy(false);
    }
  }

  function submit() {
    const collected = collectArgs();
    if (!collected || collected.issues.length > 0) {
      setIssues(collected?.issues ?? [{ field: "", code: "invalidJson" }]);
      return;
    }
    setIssues([]);
    void call(null, collected.argsJson);
  }

  async function copyResponse() {
    const text = responseText();
    if (!text) return;
    const ok = await copyText(text);
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 1500);
  }

  function responseText(): string {
    if (outcome?.report) {
      const content = outcome.report.content;
      return typeof content === "string" ? content : prettyJson(content);
    }
    return "";
  }

  const report = outcome?.report ?? null;
  const outcomeStatus = outcome?.status ?? null;
  const succeeded = outcomeStatus === "ok" && report?.ok && !report.isError && !report.error && !outcome?.error;
  const riskReasons = tool.riskReasons ?? [];

  return (
    <div className="mcp-debugger">
      {/* 风险与授权提示 */}
      <div className="mcp-risk">
        <div className="mcp-risk-head">
          <StatusBadge tone={RISK_TONE[tool.riskLevel]} size="sm">
            {t(`cap.mcp.risk.${tool.riskLevel}` as "cap.mcp.risk.low")}
          </StatusBadge>
          {tool.trusted ? (
            <StatusBadge tone="success" size="sm">
              <ShieldCheck size={11} /> {t("cap.mcp.tool.trusted")}
            </StatusBadge>
          ) : null}
          <span className="cap-muted">{t("cap.mcp.tool.annotationsHint")}</span>
        </div>
        {riskReasons.length > 0 ? (
          <ul className="mcp-risk-reasons">
            {riskReasons.map((reason) => (
              <li key={reason} className="cap-danger">
                {reason}
              </li>
            ))}
          </ul>
        ) : null}
        {tool.riskLevel === "high" ? (
          <p className="cap-warning">
            <ShieldAlert size={13} aria-hidden="true" /> {t("cap.mcp.risk.highEveryConfirm")}
          </p>
        ) : tool.riskLevel === "medium" || tool.riskLevel === "unknown" ? (
          <p className="cap-warning">
            <AlertTriangle size={13} aria-hidden="true" />{" "}
            {t(
              tool.riskLevel === "medium"
                ? "cap.mcp.risk.mediumFirstConfirm"
                : "cap.mcp.risk.unknownFirstConfirm",
            )}
          </p>
        ) : null}
        <p className="cap-muted">{t("cap.mcp.allowHighRiskIsPreference")}</p>
        {annotations.length > 0 ? (
          <div className="mcp-annotations">
            <span className="cap-muted">{t("cap.mcp.tool.annotations")}:</span>
            {annotations.map((entry) => (
              <span key={entry.key} className="mcp-annotation-tag">
                {entry.key}={entry.value}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      {/* 请求区 */}
      <div className="mcp-request">
        <div className="mcp-pane-head">
          <strong>{t("cap.mcp.request")}</strong>
          <span className="mcp-mode-switch" role="tablist" aria-label={t("cap.mcp.argsMode")}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "form"}
              className={mode === "form" ? "is-active" : ""}
              onClick={() => switchMode("form")}
            >
              {t("cap.mcp.schemaForm")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "json"}
              className={mode === "json" ? "is-active" : ""}
              onClick={() => switchMode("json")}
            >
              {t("cap.mcp.jsonMode")}
            </button>
          </span>
        </div>

        {mode === "form" ? (
          <div className="cap-form mcp-form-fields">
            {Object.keys(schema.properties).length === 0 ? (
              <p className="cap-muted">{t("cap.mcp.noSchema")}</p>
            ) : (
              Object.entries(schema.properties).map(([field, prop]) => {
                const type = fieldType(prop);
                const required = schema.required.includes(field);
                const value = formValues[field];
                const fieldIssue = issues.find((issue) => issue.field === field);
                return (
                  <label key={field} className="mcp-field">
                    <span className="mcp-field-label">
                      {field}
                      {required ? <span className="mcp-required"> *</span> : null}
                      <span className="cap-muted">
                        {" "}
                        · {t(FIELD_TYPE_KEY[type] as "cap.mcp.fieldType.string")}
                      </span>
                    </span>
                    {prop.description ? (
                      <span className="cap-muted mcp-field-desc">{prop.description}</span>
                    ) : null}
                    {type === "enum" ? (
                      <select
                        className="ws-input"
                        value={typeof value === "string" ? value : ""}
                        disabled={disabled}
                        onChange={(event) =>
                          setFormValues((current) => ({ ...current, [field]: event.target.value }))
                        }
                      >
                        <option value="">—</option>
                        {(prop.enum ?? []).map((option) => (
                          <option key={String(option)} value={String(option)}>
                            {String(option)}
                          </option>
                        ))}
                      </select>
                    ) : type === "boolean" ? (
                      <Switch
                        checked={Boolean(value)}
                        disabled={disabled}
                        onChange={(checked) =>
                          setFormValues((current) => ({ ...current, [field]: checked }))
                        }
                      />
                    ) : type === "array" || type === "object" ? (
                      <textarea
                        className="ws-input cap-json"
                        rows={3}
                        value={typeof value === "string" ? value : ""}
                        disabled={disabled}
                        placeholder={type === "array" ? "[]" : "{}"}
                        onChange={(event) =>
                          setFormValues((current) => ({ ...current, [field]: event.target.value }))
                        }
                      />
                    ) : (
                      <input
                        className="ws-input"
                        type={type === "number" ? "number" : "text"}
                        value={typeof value === "string" || typeof value === "number" ? String(value) : ""}
                        disabled={disabled}
                        onChange={(event) =>
                          setFormValues((current) => ({ ...current, [field]: event.target.value }))
                        }
                      />
                    )}
                    {fieldIssue ? (
                      <span className="mcp-field-error" role="alert">
                        {issueMessage(fieldIssue)}
                      </span>
                    ) : null}
                  </label>
                );
              })
            )}
          </div>
        ) : (
          <textarea
            className="ws-input cap-json mcp-json-editor"
            rows={8}
            value={jsonText}
            disabled={disabled}
            onChange={(event) => setJsonText(event.target.value)}
            aria-label={t("cap.mcp.argsJson")}
          />
        )}

        {mode === "json" && issues.length > 0 ? (
          <ul className="mcp-issues" role="alert">
            {issues.map((issue, index) => (
              <li key={`${issue.field}-${index}`} className="mcp-field-error">
                {issueMessage(issue)}
              </li>
            ))}
          </ul>
        ) : issues.some((issue) => issue.field === "") ? (
          <p className="mcp-field-error" role="alert">
            {issueMessage(issues.find((issue) => issue.field === "")!)}
          </p>
        ) : null}

        <div className="cap-inline">
          <button
            type="button"
            className="btn sm primary"
            disabled={busy || disabled}
            onClick={submit}
          >
            {busy ? <Loader2 size={12} className="spin" aria-hidden="true" /> : null}
            {t("cap.mcp.call")}
          </button>
          {disabled ? (
            <span className="cap-danger">{t("cap.mcp.outcome.disabled")}</span>
          ) : (
            <span className="cap-muted">{t("cap.mcp.untrusted")}</span>
          )}
        </div>
      </div>

      {/* 确认面板：后端要求一次性令牌时展示 */}
      {confirmation ? (
        <div className="mcp-confirm" role="alertdialog" aria-label={t("cap.mcp.confirmPanel.title")}>
          <div className="mcp-risk-head">
            <AlertTriangle size={13} className="cap-danger" aria-hidden="true" />
            <strong>{t("cap.mcp.confirmPanel.title")}</strong>
          </div>
          <p className="cap-muted">
            {t("cap.mcp.confirmPanel.detail", {
              tool: tool.name,
              risk: t(`cap.mcp.risk.${confirmation.outcome.riskLevel}` as "cap.mcp.risk.low"),
              args: truncateMiddle(confirmation.argsJson, 120),
            })}
          </p>
          {confirmation.outcome.confirmationReason ? (
            <p className="cap-muted">{confirmation.outcome.confirmationReason}</p>
          ) : null}
          <div className="cap-inline">
            <button
              type="button"
              className="btn sm primary"
              disabled={busy}
              onClick={() => void call(confirmation.outcome.authorizationId, confirmation.argsJson)}
            >
              {busy ? <Loader2 size={12} className="spin" aria-hidden="true" /> : null}
              {t("cap.mcp.confirmPanel.confirm")}
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => setConfirmation(null)}
            >
              <X size={12} /> {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {/* 响应区 */}
      <div className="mcp-response">
        <div className="mcp-pane-head">
          <strong>{t("cap.mcp.response")}</strong>
          {report ? (
            <>
              <StatusBadge
                tone={succeeded ? "success" : "danger"}
                size="sm"
              >
                {outcomeStatus === "indeterminate" ? t("cap.mcp.outcome.indeterminate") :
                  succeeded ? t("cap.mcp.callOk") : t("cap.mcp.callFailed")}
              </StatusBadge>
              <span className="cap-muted">{t("cap.mcp.response.duration", { duration: report.durationMs })}</span>
              <span className="mcp-mode-switch">
                <button
                  type="button"
                  className={responseView === "formatted" ? "is-active" : ""}
                  onClick={() => setResponseView("formatted")}
                >
                  {t("cap.mcp.response.formatted")}
                </button>
                <button
                  type="button"
                  className={responseView === "raw" ? "is-active" : ""}
                  onClick={() => setResponseView("raw")}
                >
                  {t("cap.mcp.response.raw")}
                </button>
              </span>
              <button type="button" className="btn sm" onClick={() => void copyResponse()}>
                {copied ? <Check size={12} /> : <Copy size={12} />} {t("cap.mcp.response.copy")}
              </button>
            </>
          ) : null}
        </div>

        {responseError ? (
          <p className="mcp-field-error" role="alert">
            {responseError}
          </p>
        ) : outcomeStatus === "disabled" ? (
          <p className="cap-danger" role="alert">
            {t("cap.mcp.outcome.disabled")}
            {outcome?.error ? `：${outcome.error}` : ""}
          </p>
        ) : outcomeStatus === "denied" ? (
          <p className="cap-danger" role="alert">
            {t("cap.mcp.outcome.denied")}
            {outcome?.error ? `：${outcome.error}` : ""}
          </p>
        ) : outcomeStatus === "error" || outcomeStatus === "indeterminate" || outcomeStatus === "failed" ? (
          <p className="mcp-field-error" role="alert">
            {t(outcomeStatus === "indeterminate" ? "cap.mcp.outcome.indeterminate" : "cap.mcp.outcome.error")}
            {outcome?.error ? `：${outcome.error}` : ""}
          </p>
        ) : report ? (
          <>
            {report.isError && report.error ? (
              <p className="mcp-field-error" role="alert">
                {t("cap.mcp.response.isError")}：{report.error}
              </p>
            ) : null}
            {responseView === "formatted" ? (
              <JsonBlock code={prettyJson(report.content)} />
            ) : (
              <pre className="mcp-code">{responseText()}</pre>
            )}
          </>
        ) : (
          <p className="cap-muted">{t("cap.mcp.response.empty")}</p>
        )}
      </div>
    </div>
  );
}
