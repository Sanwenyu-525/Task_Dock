//! Skill 专业工作台（v118 整改）。
//!
//! 三栏布局：Agent/目录来源导航 · Skill 安装实例列表 · 概览/文件树/预览。
//! 边界：路径解析、作用域校验、授权判定全部在后端；前端只按契约调用，
//! 不拼 Windows 路径、不截断文件列表、不把发现结果伪装成已加载。

import { useCallback, useEffect, useMemo, useState } from "react";
import {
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
import { detectNameConflicts, rowScope, type SkillRow } from "./skills/types";
import "./skills/skills.css";

export default function SkillsSection() {
  const { t } = useLocale();

  const [adapters, setAdapters] = useState<SkillAdapterInfo[]>([]);
  const [customRoots, setCustomRoots] = useState<SkillCustomRoot[]>([]);
  const [runs, setRuns] = useState<SkillScanRunRecord[]>([]);
  const [rows, setRows] = useState<SkillRow[]>([]);

  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [lastReport, setLastReport] = useState<SkillScanReportV2 | null>(null);

  const [query, setQuery] = useState("");
  const [scopeFilter, setScopeFilter] = useState("");
  const [riskFilter, setRiskFilter] = useState("");
  const [adapterFilter, setAdapterFilter] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [includeUserRoots, setIncludeUserRoots] = useState(true);

  const refreshList = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const list = await capabilitySkillList({
        query: query.trim() || undefined,
        risk: riskFilter || undefined,
      });
      const filtered = list.filter((row) => {
        if (adapterFilter && (row as SkillRow).adapterId !== adapterFilter) return false;
        if (scopeFilter && rowScope(row) !== scopeFilter) return false;
        return true;
      });
      setRows(filtered);
      setSelectedId((previous) =>
        previous && filtered.some((item) => item.id === previous)
          ? previous
          : filtered[0]?.id ?? null,
      );
    } catch (e) {
      setListError(errorMessage(e));
    } finally {
      setListLoading(false);
    }
  }, [query, riskFilter, adapterFilter, scopeFilter]);

  // 筛选条件变化时重新拉取列表。
  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  // 首次进入：Adapter 注册表、自定义目录、扫描历史、项目清单。
  useEffect(() => {
    void capabilitySkillAdapters().then(setAdapters).catch(() => undefined);
    void capabilitySkillCustomRoots().then(setCustomRoots).catch(() => undefined);
    void capabilitySkillScanRuns().then(setRuns).catch(() => undefined);
  }, []);

  const refreshRuns = useCallback(async () => {
    try {
      setRuns(await capabilitySkillScanRuns());
    } catch {
      // 历史刷新失败不阻断主流程。
    }
  }, []);

  const runScan = useCallback(
    async (mode: "all" | "selected", customRootId?: string) => {
      setScanBusy(true);
      try {
        const report = await capabilitySkillScan({
          scanAllProjects: mode === "all",
          includeUserRoots,
          agentIds: adapterFilter ? [adapterFilter] : undefined,
          projectIds: undefined,
          customRootIds: customRootId ? [customRootId] : undefined,
        });
        setLastReport(report);
        await refreshRuns();
        await refreshList();
      } catch (e) {
        setListError(t("cap.skill.scanFailed", { error: errorMessage(e) }));
      } finally {
        setScanBusy(false);
      }
    },
    [includeUserRoots, adapterFilter, refreshList, refreshRuns, t],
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
      await refreshList();
      setSelectedId(imported.id);
    } catch (e) {
      setListError(errorMessage(e));
    }
  }, [t, refreshList]);

  const toggleEnabled = useCallback(
    async (row: SkillRow, enabled: boolean) => {
      try {
        await capabilitySkillSetEnabled(row.id, enabled);
        await refreshList();
      } catch (e) {
        setListError(errorMessage(e));
      }
    },
    [refreshList],
  );

  const changeScope = useCallback(
    async (row: SkillRow, scope: SkillSummary["scope"]) => {
      try {
        await capabilitySkillSetScope(row.id, scope);
        await refreshList();
      } catch (e) {
        setListError(errorMessage(e));
      }
    },
    [refreshList],
  );

  const removeSkill = useCallback(
    async (row: SkillRow) => {
      try {
        await capabilitySkillDelete(row.id);
        await refreshList();
      } catch (e) {
        setListError(errorMessage(e));
      }
    },
    [refreshList],
  );

  const conflicts = useMemo(() => detectNameConflicts(rows), [rows]);
  const selectedRow = useMemo(
    () => rows.find((row) => row.id === selectedId) ?? null,
    [rows, selectedId],
  );

  return (
    <div className="cap-section sk-section">
      <div className="sk-workbench">
        <SkillSourceNav
          adapters={adapters}
          customRoots={customRoots}
          runs={runs}
          lastReport={lastReport}
          activeAgentId={adapterFilter}
          onSelectAgent={setAdapterFilter}
          scanBusy={scanBusy}
          onScanAll={() => void runScan("all")}
          onScanSelected={() => void runScan("selected")}
          includeUserRoots={includeUserRoots}
          onToggleIncludeUserRoots={setIncludeUserRoots}
          onAddCustomRoot={addCustomRoot}
          onRemoveCustomRoot={removeCustomRoot}
          onToggleCustomRoot={toggleCustomRoot}
          onRescanCustomRoot={(id) => void runScan("selected", id)}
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
          onSelect={setSelectedId}
          onToggleEnabled={toggleEnabled}
          onChangeScope={changeScope}
          onDelete={removeSkill}
          onImport={importSkill}
          onScanAll={() => void runScan("all")}
          onAddCustomRoot={addCustomRoot}
          staleScanId={lastReport?.scanId ?? null}
          conflicts={conflicts}
        />
        <SkillDetailPane row={selectedRow} onRowChanged={() => void refreshList()} />
      </div>
    </div>
  );
}
