//! MCP 子页：TaskDock MCP Server 总览（Server 端，只读）+ 外部 stdio MCP Server 工作台（Client 端）。
//!
//! 两个方向严格区分：
//! - Server 端（外部 Agent 连 TaskDock）沿用设置页认证/授权/审计，这里只读总览；
//! - Client 端（TaskDock 连外部 Server）在本页新增/测试/调用，风险授权以后端策略为准。
//! 工具返回内容按不可信数据展示，不自动执行。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Plug, Plus, RefreshCw, Settings2, Trash2 } from "lucide-react";
import {
  agentMcpStatus,
  capabilityMcpServerDelete,
  capabilityMcpServerSave,
  capabilityMcpServerSetAllowHighRisk,
  capabilityMcpServerSetEnabled,
  capabilityMcpServerTest,
  capabilityMcpServersList,
  type ExternalMcpServer,
  type McpConnectionReport,
  type McpStatus,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { requestSettingsSectionReveal } from "../../lib/settingsSections";
import { useUiStore } from "../../store/useUiStore";
import { ConfirmDialog, Dialog, EmptyState, StatusBadge, Switch } from "../ui";
import McpServerList from "./mcp/McpServerList";
import McpDetailPanel from "./mcp/McpDetailPanel";
import { exportableArgs, maskArgs } from "./mcp/format";
import "./mcp/mcp.css";

interface EnvRow {
  key: string;
  value: string;
  hasValue: boolean;
}

export default function McpServersSection({ active = true }: { active?: boolean } = {}) {
  const { t } = useLocale();
  const [sideStatus, setSideStatus] = useState<McpStatus | null>(null);
  const [servers, setServers] = useState<ExternalMcpServer[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tested, setTested] = useState<{ id: string; report: McpConnectionReport } | null>(null);
  const listGeneration = useRef(0);
  const testGeneration = useRef(0);
  const selection = useRef<string | null>(null);
  const [testing, setTesting] = useState(false);
  const selectServer = useCallback((id: string | null) => {
    if (selection.current === id) return;
    selection.current = id;
    testGeneration.current++;
    setSelectedId(id);
    setTesting(false);
    setTested(null);
    setError(null);
    setNotice(null);
  }, []);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [dialog, setDialog] = useState<{ mode: "create" | "edit" } | null>(null);
  const [formName, setFormName] = useState("");
  const [formCommand, setFormCommand] = useState("");
  const [formArgs, setFormArgs] = useState("");
  const [formEnv, setFormEnv] = useState<EnvRow[]>([]);
  const [formAllowHighRisk, setFormAllowHighRisk] = useState(false);
  const [formArgsTouched, setFormArgsTouched] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportIncludeSecrets, setExportIncludeSecrets] = useState(false);

  const selected = useMemo(
    () => servers.find((item) => item.id === selectedId) ?? null,
    [servers, selectedId],
  );

  const load = useCallback(async (keepSelection = true) => {
    const generation = ++listGeneration.current;
    setLoading(true);
    setError(null);
    try {
      const [nextServers, nextStatus] = await Promise.all([
        capabilityMcpServersList(),
        agentMcpStatus().catch(() => null),
      ]);
      if (generation !== listGeneration.current) return;
      setServers(nextServers);
      setSideStatus(nextStatus);
      if (!keepSelection || !nextServers.some(item => item.id === selection.current)) {
        selectServer(nextServers[0]?.id ?? null);
      }
    } catch (e) {
      if (generation === listGeneration.current) setError(errorMessage(e));
    } finally {
      if (generation === listGeneration.current) setLoading(false);
    }
  }, [selectServer]);

  useEffect(() => {
    if (active) {
      setTesting(false);
      setTested(null);
      void load();
    }
    return () => {
      listGeneration.current++;
      testGeneration.current++;
    };
  }, [active, load]);

  function openCreate() {
    setFormName("");
    setFormCommand("");
    setFormArgs("");
    setFormEnv([]);
    setFormAllowHighRisk(false);
    setFormArgsTouched(false);
    setDialog({ mode: "create" });
  }

  function openEdit() {
    if (!selected) return;
    setFormName(selected.name);
    setFormCommand(selected.command);
    // 参数默认不回显原值：敏感参数（token/api-key/password…）不进入表单明文。
    setFormArgs("");
    setFormArgsTouched(false);
    setFormEnv(
      selected.env.map((entry) => ({ key: entry.key, value: "", hasValue: entry.hasValue })),
    );
    setFormAllowHighRisk(selected.allowHighRisk);
    setDialog({ mode: "edit" });
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const args =
        dialog?.mode === "edit" && !formArgsTouched
          ? selected?.args ?? []
          : formArgs
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean);
      const saved = await capabilityMcpServerSave({
        id: dialog?.mode === "edit" ? selected?.id : undefined,
        name: formName,
        command: formCommand,
        args,
        env: formEnv
          .filter((row) => row.key.trim())
          .map((row) => ({ key: row.key.trim(), value: row.value })),
      });
      if (formAllowHighRisk !== saved.allowHighRisk) {
        await capabilityMcpServerSetAllowHighRisk(saved.id, formAllowHighRisk);
      }
      setNotice(t("cap.mcp.saved"));
      setDialog(null);
      selectServer(saved.id);
      await load(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    if (!selected) return;
    const generation = ++testGeneration.current;
    const current = () => generation === testGeneration.current && selection.current === selected.id;
    setTesting(true);
    setError(null);
    setTested(null);
    try {
      const report = await capabilityMcpServerTest(selected.id);
      if (!current()) return;
      setTested({ id: selected.id, report });
      if (report.ok) {
        setNotice(
          t("cap.mcp.testOk", {
            tools: report.tools.length,
            duration: report.durationMs,
          }),
        );
      }
      await load(true);
    } catch (e) {
      if (current()) setError(errorMessage(e));
    } finally {
      if (current()) setTesting(false);
    }
  }

  async function removeServer() {
    if (!selected) return;
    setBusy(true);
    try {
      await capabilityMcpServerDelete(selected.id);
      setDeleteOpen(false);
      selectServer(null);
      setNotice(t("cap.mcp.deleted"));
      await load(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(enabled: boolean) {
    if (!selected) return;
    try {
      await capabilityMcpServerSetEnabled(selected.id, enabled);
      await load(true);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function toggleAllowHighRisk(allow: boolean) {
    if (!selected) return;
    try {
      await capabilityMcpServerSetAllowHighRisk(selected.id, allow);
      await load(true);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const exportJson = selected
    ? JSON.stringify(
        {
          name: selected.name,
          transport: selected.transport,
          command: selected.command,
          args: exportIncludeSecrets ? selected.args : exportableArgs(selected.args),
          envKeys: selected.env.map((entry) => entry.key),
        },
        null,
        2,
      )
    : "";

  return (
    <div className="cap-section">
      {/* Server 端总览（只读）：认证/Agent 身份/Token/授权/审计仍在设置页管理。 */}
      <div className="cap-card">
        <div className="cap-card-title">
          <Plug size={13} /> {t("cap.mcp.serverSide")}
          <span className="cap-toolbar-spacer" />
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              requestSettingsSectionReveal("agent");
              useUiStore.getState().setTab("settings");
            }}
          >
            <Settings2 size={12} /> {t("cap.mcp.openSettings")}
          </button>
        </div>
        <p className="cap-muted">{t("cap.mcp.serverSideHint")}</p>
        {sideStatus ? (
          <div className="cap-inline">
            <StatusBadge tone={sideStatus.running ? "success" : "neutral"} size="sm">
              {sideStatus.running ? t("cap.mcp.running") : t("cap.mcp.stopped")}
            </StatusBadge>
            <span className="cap-muted">
              {t("cap.mcp.sideSummary", {
                port: sideStatus.port ?? "—",
                agents: sideStatus.active_agent_count,
              })}
            </span>
            {sideStatus.last_call ? (
              <span className="cap-muted">
                {t("cap.mcp.lastCall", {
                  action: sideStatus.last_call.action,
                  agent: sideStatus.last_call.agentId,
                })}
              </span>
            ) : null}
          </div>
        ) : (
          <p className="cap-muted">{t("cap.mcp.sideUnavailable")}</p>
        )}
      </div>

      <div className="cap-toolbar">
        <strong className="cap-card-title">{t("cap.mcp.external")}</strong>
        <span className="cap-toolbar-spacer" />
        <button type="button" className="btn sm" disabled={loading || busy} onClick={() => void load(true)}>
          <RefreshCw size={13} /> {t("cap.refresh")}
        </button>
        <button type="button" className="btn sm primary" onClick={openCreate}>
          <Plus size={13} /> {t("cap.mcp.add")}
        </button>
      </div>

      {notice ? <p className="cap-muted">{notice}</p> : null}
      {error ? (
        <div className="cap-warning" role="alert">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="cap-split two">
        <McpServerList
          servers={servers}
          selectedId={selectedId}
          loading={loading}
          onSelect={selectServer}
          onAdd={openCreate}
        />

        {selected ? (
          <McpDetailPanel
            key={selected.id}
            active={active}
            server={selected}
            busy={busy || testing}
            testReport={tested?.id === selected.id ? tested.report : null}
            onTest={() => void test()}
            onEdit={openEdit}
            onExport={() => setExportOpen(true)}
            onDelete={() => setDeleteOpen(true)}
            onToggleEnabled={toggleEnabled}
            onToggleAllowHighRisk={toggleAllowHighRisk}
          />
        ) : (
          <div className="cap-col">
            <EmptyState title={t("cap.mcp.select")} hint={t("cap.mcp.selectHint")} />
          </div>
        )}
      </div>

      <Dialog
        open={dialog !== null}
        onClose={() => setDialog(null)}
        title={dialog?.mode === "edit" ? t("cap.mcp.editTitle") : t("cap.mcp.addTitle")}
        size="md"
        footer={
          <>
            <button type="button" className="btn" onClick={() => setDialog(null)}>
              {t("common.cancel")}
            </button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
              {t("cap.save")}
            </button>
          </>
        }
      >
        <div className="cap-form">
          <label>
            {t("cap.name")}
            <input
              className="ws-input"
              value={formName}
              maxLength={80}
              autoFocus
              onChange={(event) => setFormName(event.target.value)}
            />
          </label>
          <label>
            {t("cap.mcp.command")}
            <input
              className="ws-input"
              value={formCommand}
              placeholder="npx / node / C:\\path\\server.exe"
              onChange={(event) => setFormCommand(event.target.value)}
            />
          </label>
          <label>
            {t("cap.mcp.args")}
            <span className="cap-muted">
              {dialog?.mode === "edit" ? t("cap.mcp.argsKeepHint") : t("cap.mcp.argsHint")}
            </span>
          </label>
          {dialog?.mode === "edit" && selected && selected.args.length > 0 ? (
            <div className="cap-sources">
              <span data-tip={t("cap.mcp.argsSecretHint")}>
                {maskArgs(selected.args).join(" ")}
              </span>
            </div>
          ) : null}
          <textarea
            className="ws-input"
            rows={4}
            value={formArgs}
            placeholder={t("cap.mcp.argsHint")}
            onChange={(event) => {
              setFormArgs(event.target.value);
              setFormArgsTouched(true);
            }}
          />
          <label>
            {t("cap.mcp.env")}
            <span className="cap-muted">{t("cap.mcp.envHint")}</span>
          </label>
          <div className="cap-sources">
            {formEnv.map((row, index) => (
              <div key={`${row.key}-${index}`} className="cap-inline">
                <input
                  className="ws-input"
                  value={row.key}
                  placeholder={t("cap.mcp.envKey")}
                  onChange={(event) =>
                    setFormEnv((current) =>
                      current.map((item, i) =>
                        i === index ? { ...item, key: event.target.value } : item,
                      ),
                    )
                  }
                />
                <input
                  className="ws-input"
                  type="password"
                  value={row.value}
                  placeholder={
                    row.hasValue ? t("cap.mcp.envKeepHint") : t("cap.mcp.envValue")
                  }
                  onChange={(event) =>
                    setFormEnv((current) =>
                      current.map((item, i) =>
                        i === index ? { ...item, value: event.target.value } : item,
                      ),
                    )
                  }
                />
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label={t("cap.delete")}
                  onClick={() =>
                    setFormEnv((current) => current.filter((_, i) => i !== index))
                  }
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn sm"
              onClick={() => setFormEnv((current) => [...current, { key: "", value: "", hasValue: false }])}
            >
              <Plus size={12} /> {t("cap.mcp.addEnv")}
            </button>
          </div>
          <Switch
            checked={formAllowHighRisk}
            onChange={setFormAllowHighRisk}
            label={t("cap.mcp.allowHighRisk")}
          />
          <p className="cap-muted">{t("cap.mcp.allowHighRiskHint")}</p>
        </div>
      </Dialog>

      <Dialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        title={t("cap.mcp.exportTitle")}
        size="md"
        footer={
          <button type="button" className="btn" onClick={() => setExportOpen(false)}>
            {t("common.close")}
          </button>
        }
      >
        <div className="cap-form">
          <p className="cap-muted">{t("cap.mcp.exportHint")}</p>
          <Switch
            checked={exportIncludeSecrets}
            onChange={setExportIncludeSecrets}
            label={t("cap.mcp.exportIncludeSecrets")}
          />
          <pre className="cap-content">{exportJson}</pre>
        </div>
      </Dialog>

      <ConfirmDialog
        open={deleteOpen}
        title={t("cap.mcp.deleteTitle", { name: selected?.name ?? "" })}
        detail={t("cap.mcp.deleteDetail")}
        danger
        busy={busy}
        confirmLabel={t("cap.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void removeServer()}
        onCancel={() => setDeleteOpen(false)}
      />
    </div>
  );
}
