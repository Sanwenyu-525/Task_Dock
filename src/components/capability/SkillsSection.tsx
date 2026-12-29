//! Skill 专业工作台（v118 整改）。
//!
//! 三栏布局：Agent/目录来源导航 · Skill 安装实例列表 · 概览/文件树/预览。
//! 边界：路径解析、作用域校验、授权判定全部在后端；前端只按契约调用，
//! 不拼 Windows 路径、不截断文件列表、不把发现结果伪装成已加载。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  agentMcpList,
  workspaceProjectList,
  capabilitySkillAdapters,
  capabilitySkillCustomRootAdd,
  capabilitySkillCustomRootRemove,
  capabilitySkillCustomRootSetEnabled,
  capabilitySkillCustomRoots,
  capabilitySkillDelete,
  capabilitySkillImport,
  capabilitySkillList,
  capabilitySkillScan,
  capabilitySkillScanRuns,
  capabilitySkillSetEnabled,
  capabilitySkillSetScope,
  type SkillSummary,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import type {
  SkillAdapterInfo,
  SkillCustomRoot,
  SkillScanReportV2,
  SkillScanRunRecord,
} from "../../lib/contracts/models/capability-workspace";
import SkillSourceNav from "./skills/SkillSourceNav";
import SkillInstanceList from "./skills/SkillInstanceList";
import SkillDetailPane from "./skills/SkillDetailPane";
import { detectNameConflicts, isSkillDescriptionMarker, rowScope, type SkillRow } from "./skills/types";
import { Dialog, Select, type SelectOption } from "../ui";
import "./skills/skills.css";

export default function SkillsSection({ active = true }: { active?: boolean } = {}) {
  const { t } = useLocale();

  const [adapters, setAdapters] = useState<SkillAdapterInfo[]>([]);
  const [customRoots, setCustomRoots] = useState<SkillCustomRoot[]>([]);
  const [runs, setRuns] = useState<SkillScanRunRecord[]>([]);
  const [rows, setRows] = useState<SkillRow[]>([]);
  const resolveDescription = useCallback((id: string, description: string) => {
    setRows(values => values.map(row => row.id === id && isSkillDescriptionMarker(row.description) ? { ...row, description } : row));
  }, []);

  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [lastReport, setLastReport] = useState<SkillScanReportV2 | null>(null);

  const [query, setQuery] = useState("");
  const [scopeFilter, setScopeFilter] = useState("");
  const [riskFilter, setRiskFilter] = useState("");
  const [adapterFilter, setAdapterFilter] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compactPane, setCompactPane] = useState<"list" | "detail" | "nav">("list");
  const compactNav = useRef<HTMLDivElement>(null);
  const workbench = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!compactNav.current?.getClientRects().length) return;
    if (compactPane === "detail") workbench.current?.querySelector<HTMLElement>(".sk-overview-name")?.focus();
  }, [compactPane, selectedId]);
  const [includeUserRoots, setIncludeUserRoots] = useState(true);

  const [projects, setProjects] = useState<SelectOption[]>([]);
  const [agents, setAgents] = useState<SelectOption[]>([]);
  const [scanProject, setScanProject] = useState("");
  const [scopeEdit, setScopeEdit] = useState<{ row: SkillRow; scope: SkillSummary["scope"] } | null>(null);
  const listGeneration = useRef(0);
  const refreshList = useCallback(async (preferId?: string) => {
    const generation = ++listGeneration.current;
    if (!active) return;

    setListLoading(true);
    setListError(null);
    try {
      const list = await capabilitySkillList({
        query: query.trim() || undefined,
        risk: riskFilter || undefined,
      });
      if (generation !== listGeneration.current) return;
      const filtered = list.filter((row) => {
        if (adapterFilter && row.adapterId !== adapterFilter) return false;
        if (scopeFilter && rowScope(row) !== scopeFilter) return false;
        return true;
      });
      setRows(filtered);
      setSelectedId(previous => {
        const next = preferId ?? previous;
        return filtered.some(row => row.id === next) ? next : filtered[0]?.id ?? null;
      });
    } catch (e) {
      if (generation === listGeneration.current) setListError(errorMessage(e));
    } finally {
      if (generation === listGeneration.current) setListLoading(false);
    }
  }, [active, query, riskFilter, adapterFilter, scopeFilter]);
  const currentRefresh = useRef(refreshList);
  currentRefresh.current = refreshList;

  // 筛选条件变化时重新拉取列表。
  useEffect(() => {
    void refreshList();
    return () => { listGeneration.current++; };
  }, [refreshList]);

  // 首次进入：Adapter 注册表、自定义目录、扫描历史、项目清单。
  useEffect(() => {
    if (!active) return;
    let current = true;
    const failed = (e: unknown) => { if (current) setListError(errorMessage(e)); };
    void capabilitySkillAdapters().then(value => { if (current) setAdapters(value); }).catch(failed);
    void capabilitySkillCustomRoots().then(value => { if (current) setCustomRoots(value); }).catch(failed);
    void capabilitySkillScanRuns().then(value => { if (current) setRuns(value); }).catch(failed);
    void workspaceProjectList("active").then(({ projects: rows }) => {
      if (!current) return;
      setProjects(rows.map(row => ({ value: row.id, label: row.name })));
      setScanProject(id => rows.some(row => row.id === id) ? id : "");
    }).catch(failed);
    void agentMcpList().then(rows => {
      if (current) setAgents(rows.filter(row => !row.revoked_at).map(row => ({ value: row.id, label: row.display_name })));
    }).catch(failed);
    return () => { current = false; };
  }, [active]);

  const refreshRuns = useCallback(async () => {
    try {
      setRuns(await capabilitySkillScanRuns());
    } catch {
      // 历史刷新失败不阻断主流程。
    }
  }, []);

  const runScan = useCallback(
    async (mode: "all" | "selected" | "custom", customRootId?: string) => {
      if (mode === "selected" && !scanProject) return;
      setScanBusy(true);
      try {
        const report = await capabilitySkillScan({
          scanAllProjects: mode === "all",
          includeUserRoots: mode === "all" && includeUserRoots,
          agentIds: adapterFilter ? [adapterFilter] : undefined,
          projectIds: mode === "selected" ? [scanProject] : undefined,
          customRootIds: customRootId ? [customRootId] : mode === "all" ? undefined : [],
        });
        setLastReport(report);
        await refreshRuns();
        await currentRefresh.current();
      } catch (e) {
        setListError(t("cap.skill.scanFailed", { error: errorMessage(e) }));
      } finally {
        setScanBusy(false);
      }
    },
    [includeUserRoots, adapterFilter, scanProject, refreshRuns, t],
  );

  const addCustomRoot = useCallback(async () => {
    const picked = await pickFolder({ title: t("cap.skill.pickFolder") });
    if (picked.status === "cancelled") return;
    if (picked.status !== "ok") {
      setListError(t("cap.skill.pickFailed", { error: picked.message ?? picked.reason }));
      return;
    }
    try {
      await capabilitySkillCustomRootAdd(picked.path);
      setCustomRoots(await capabilitySkillCustomRoots());
    } catch (e) {
      setListError(errorMessage(e));
    }
  }, [t]);

  const removeCustomRoot = useCallback(async (id: string) => {
    try {
      await capabilitySkillCustomRootRemove(id);
      setCustomRoots(await capabilitySkillCustomRoots());
    } catch (e) {
      setListError(errorMessage(e));
    }
  }, []);

  const toggleCustomRoot = useCallback(async (id: string, enabled: boolean) => {
    try {
      await capabilitySkillCustomRootSetEnabled(id, enabled);
      setCustomRoots(await capabilitySkillCustomRoots());
    } catch (e) {
      setListError(errorMessage(e));
    }
  }, []);

  const importSkill = useCallback(async () => {
    const picked = await pickFolder({ title: t("cap.skill.pickFolder") });
    if (picked.status === "cancelled") return;
    if (picked.status !== "ok") {
      setListError(t("cap.skill.pickFailed", { error: picked.message ?? picked.reason }));
      return;
    }
    try {
      const imported = await capabilitySkillImport(picked.path);
      await currentRefresh.current(imported.id);
    } catch (e) {
      setListError(errorMessage(e));
    }
  }, [t]);

  const toggleEnabled = useCallback(
    async (row: SkillRow, enabled: boolean) => {
      try {
        await capabilitySkillSetEnabled(row.id, enabled);
        await currentRefresh.current();
      } catch (e) {
        setListError(errorMessage(e));
      }
    },
    [],
  );

  const changeScope = useCallback(
    async (row: SkillRow, scope: SkillSummary["scope"], target: string | null) => {
      try {
        await capabilitySkillSetScope(row.id, scope,
          scope === "project" ? target : null,
          scope === "workspace" ? target : null,
          scope === "agent" ? target : null);
        setScopeEdit(null);
        await currentRefresh.current();
      } catch (e) {
        setListError(errorMessage(e));
      }
    },
    [],
  );

  const removeSkill = useCallback(
    async (row: SkillRow) => {
      try {
        await capabilitySkillDelete(row.id);
        await currentRefresh.current();
      } catch (e) {
        setListError(errorMessage(e));
      }
    },
    [],
  );

  const conflicts = useMemo(() => detectNameConflicts(rows), [rows]);
  const selectedRow = useMemo(
    () => rows.find((row) => row.id === selectedId) ?? null,
    [rows, selectedId],
  );

  return (
    <div className="cap-section sk-section">
      <div className="sk-compact-nav ui-horizontal-tabs" ref={compactNav} role="group" aria-label={t("cap.skill.guide.browse")}>
        {([
          ["nav", "cap.skill.navTitle"], ["list", "cap.skill.instancesTitle"], ["detail", "cap.skill.guide.detail"],
        ] as const).map(([key, label]) => <button key={key} type="button" aria-pressed={compactPane === key}
          disabled={key === "detail" && !selectedRow} onClick={() => setCompactPane(key)}><span className="ui-horizontal-tab-label">{t(label)}</span></button>)}
      </div>
      <div className="sk-workbench" ref={workbench} data-pane={compactPane}>
        <SkillSourceNav
          adapters={adapters}
          customRoots={customRoots}
          runs={runs}
          lastReport={lastReport}
          activeAgentId={adapterFilter}
          onSelectAgent={id => { setAdapterFilter(id); setCompactPane("list"); }}
          scanBusy={scanBusy}
          onScanAll={() => void runScan("all")}
          onScanSelected={() => void runScan("selected")}
          projects={projects}
          scanProject={scanProject}
          onScanProjectChange={setScanProject}
          includeUserRoots={includeUserRoots}
          onToggleIncludeUserRoots={setIncludeUserRoots}
          onAddCustomRoot={addCustomRoot}
          onRemoveCustomRoot={removeCustomRoot}
          onToggleCustomRoot={toggleCustomRoot}
          onRescanCustomRoot={(id) => void runScan("custom", id)}
        />
        <SkillInstanceList
          rows={rows}
          loading={listLoading}
          listError={listError}
          query={query}
          onQueryChange={setQuery}
          scopeFilter={scopeFilter}
          onScopeFilterChange={setScopeFilter}
          riskFilter={riskFilter}
          onRiskFilterChange={setRiskFilter}
          selectedId={selectedId}
          onSelect={id => { setSelectedId(id); setCompactPane("detail"); }}
          onToggleEnabled={toggleEnabled}
          onChangeScope={(row, scope) => {
            if (scope === "global") void changeScope(row, scope, null);
            else setScopeEdit({ row, scope });
          }}
          onDelete={removeSkill}
          onImport={importSkill}
          onScanAll={() => void runScan("all")}
          onAddCustomRoot={addCustomRoot}
          scanReport={lastReport}
          conflicts={conflicts}
        />
        <SkillDetailPane key={selectedRow?.id} row={selectedRow} active={active} onRowChanged={() => void refreshList()} onResolvedDescription={resolveDescription} />
      </div>
      {scopeEdit && (
        <Dialog open title={scopeEdit.row.name} onClose={() => setScopeEdit(null)}>
          <Select
            ariaLabel={t("cap.skill.scopeTarget")}
            placeholder={t("cap.skill.scopeTarget")}
            value={null}
            options={scopeEdit.scope === "agent" ? agents : projects}
            onChange={id => void changeScope(scopeEdit.row, scopeEdit.scope, id)}
          />
        </Dialog>
      )}
    </div>
  );
}
