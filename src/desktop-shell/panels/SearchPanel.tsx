//! 独立搜索面板：空状态（最近搜索 / 推荐应用 / 最近文件 / 快捷操作）+ 分组合并结果，
//! 右侧预览栏；↑↓ 跨分组循环选择、Enter 打开、Esc 先清空关键词再关闭。
//! 数据全部来自真实命令；失败逐项如实提示，不出现网页搜索与演示数据。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  desktopShellDesktopFiles,
  desktopShellOpenPanel,
  desktopShellOpenUrl,
  desktopShellSystemAction,
  fsOpen,
  type DesktopShellApp,
} from "../../lib/bridge";
import { desktopLayerOpenInWorkbench } from "../../lib/bridge/desktopLayer";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import ShellIcon from "../shellIcons";
import InstalledAppsNotice from "../InstalledAppsNotice";
import { useShellData } from "../useShellData";
import { useInstalledApps } from "../useInstalledApps";
import { useStartMenuHistory } from "../useStartMenuHistory";
import { useStartMenuSearch } from "../useStartMenuSearch";
import { useSearchResultSelection } from "../useSearchResultSelection";
import type { PanelSessionGuard } from "../panelSession";
import { usePanelActionGuard } from "../usePanelActionGuard";
import { setQuickPanelIntent } from "../quickPanelIntent";
import { planSearchOpen } from "../../services/searchOpenPlan";
import {
  filterApps,
  mergeInstalledApps,
} from "../shellModel";
import { nextWorkbenchRequestId } from "../startMenuSearchModel";
import type { GlobalSearchResult } from "../../lib/globalSearchBridge";
import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";
import {
  buildSearchRows,
  queryTokens,
  recentFiles,
  rowCounts,
  SEARCH_PANEL_RECENT_FILE_LIMIT,
  SEARCH_PANEL_RECOMMENDED_LIMIT,
  SEARCH_QUICK_ACTIONS,
  type SearchActionDef,
  type SearchRow,
  type SearchScope,
} from "../searchPanelModel";
import { SearchHomeView } from "./search/SearchHomeView";
import { SearchResultsView } from "./search/SearchResultsView";
import { SearchPreviewPane } from "./search/SearchPreviewPane";
import { actionLabel } from "./search/searchLabels";

interface SearchPanelProps {
  /** 浮层每次打开重新挂载：挂载时聚焦搜索框。 */
  focusSearchOnMount?: boolean;
  session?: PanelSessionGuard;
}

export default function SearchPanel({ focusSearchOnMount = true, session }: SearchPanelProps) {
  const { t } = useLocale();
  const { data } = useShellData();
  const { apps: installedApps, loading: installedLoading, error: installedError, refresh: refreshInstalled } = useInstalledApps();
  const {
    history, reading: historyReading, readFailed: historyReadFailed, recordFailed: historyRecordFailed,
    clearing: historyClearing, clearFailed: historyClearFailed, record, clear,
    retryRead: retryHistoryRead, retryRecord: retryHistoryRecord,
  } = useStartMenuHistory();

  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SearchScope>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const actions = usePanelActionGuard(session, setBusyId);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [files, setFiles] = useState<DesktopFileItem[]>([]);
  const [filesError, setFilesError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const rawQuery = query.trim();
  const searching = rawQuery.length > 0;
  const tokens = queryTokens(query);

  const allApps = useMemo(
    () => mergeInstalledApps(data?.all ?? [], installedApps),
    [data, installedApps],
  );
  const filteredApps = useMemo(
    () => (searching ? filterApps(allApps, query) : []),
    [allApps, searching, query],
  );

  const {
    groups: contentGroups,
    loading: contentLoading,
    error: contentError,
    retry: retryContent,
  } = useStartMenuSearch(rawQuery, searching);

  // 挂载时拉取桌面文件视图（只读枚举）；失败在文件区如实提示，不阻塞搜索。
  useEffect(() => {
    let alive = true;
    desktopShellDesktopFiles()
      .then((result) => {
        if (alive) setFiles(result.items);
      })
      .catch((cause) => {
        if (alive) setFilesError(errorMessage(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  // 打开面板时聚焦输入框；失焦收起由浮层窗口机制统一处理。
  useEffect(() => {
    if (!focusSearchOnMount) return;
    const focus = () => {
      const input = inputRef.current;
      if (!input) return;
      // 用户已在兜底定时器前聚焦并开始输入时不重复全选，避免吞掉首字符。
      if (document.activeElement === input) return;
      input.focus({ preventScroll: true });
      input.select();
    };
    const raf = requestAnimationFrame(focus);
    const timer = setTimeout(focus, 60);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [focusSearchOnMount]);

  const actionLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const def of SEARCH_QUICK_ACTIONS) labels[def.id] = actionLabel(def, t);
    return labels;
  }, [t]);

  const rows = useMemo(
    () =>
      buildSearchRows({
        apps: filteredApps,
        files,
        contentGroups,
        actions: SEARCH_QUICK_ACTIONS,
        scope,
        tokens,
        actionLabels,
        webQuery: rawQuery,
      }),
    [filteredApps, files, contentGroups, scope, tokens, actionLabels, rawQuery],
  );

  const counts = useMemo(
    () =>
      rowCounts({
        apps: filteredApps,
        files,
        contentGroups,
        actions: SEARCH_QUICK_ACTIONS,
        scope: "all",
        tokens,
        actionLabels,
        webQuery: rawQuery,
      }),
    [filteredApps, files, contentGroups, tokens, actionLabels, rawQuery],
  );

  const { selectedIndex, resetSelection, selectIndex, moveSelected } = useSearchResultSelection(rows);
  const selectedRow = selectedIndex >= 0 ? rows[selectedIndex] : undefined;

  // 结果变化后把选中行滚入可视区（jsdom 无 scrollIntoView 时安全跳过）。
  useEffect(() => {
    if (!searching || selectedIndex < 0) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-search-index="${selectedIndex}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [searching, selectedIndex, rows.length]);

  const recommendedApps = useMemo(
    () => (data?.pinned ?? []).slice(0, SEARCH_PANEL_RECOMMENDED_LIMIT),
    [data],
  );
  const recentFileList = useMemo(
    () => recentFiles(files, SEARCH_PANEL_RECENT_FILE_LIMIT),
    [files],
  );

  const launchApp = useCallback(
    async (app: DesktopShellApp) => {
      const ticket = actions.begin(app.target_id);
      if (!ticket) return;
      setLaunchError(null);
      try {
        const result = await ticket.launch(app.target_id);
        if (!result.success) {
          if (ticket.isCurrent()) setLaunchError(t("desktopShell.launchFailed", { reason: result.reason || "unknown" }));
        } else if (rawQuery) {
          record(rawQuery);
        }
      } catch (cause) {
        if (ticket.isCurrent()) setLaunchError(t("desktopShell.launchFailed", { reason: errorMessage(cause) }));
      } finally {
        ticket.finish();
      }
    },
    [actions, rawQuery, record, t],
  );

  const openFile = useCallback(
    async (file: DesktopFileItem) => {
      const ticket = actions.begin(file.id);
      if (!ticket) return;
      setLaunchError(null);
      try {
        // 用系统默认应用打开本地文件（路径先过后端本地校验与保护目录检查）。
        await fsOpen(file.path);
        if (rawQuery) record(rawQuery);
      } catch (cause) {
        if (ticket.isCurrent()) setLaunchError(t("desktopShell.searchFileOpenFailed", { reason: errorMessage(cause) }));
      } finally {
        ticket.finish();
      }
    },
    [actions, rawQuery, record, t],
  );

  const openContent = useCallback(
    async (item: GlobalSearchResult, category: string) => {
      if (!actions.canStart()) return;
      const plan = planSearchOpen(item, rawQuery);
      if (plan.kind === "unsupported") {
        setLaunchError(t("desktopShell.searchUnsupported"));
        return;
      }
      const ticket = actions.begin(`content:${category}:${item.id}`);
      if (!ticket) return;
      setLaunchError(null);
      try {
        if (plan.kind === "app") {
          const result = await ticket.launch(plan.targetId);
          if (!result.success) {
            if (ticket.isCurrent()) setLaunchError(t("desktopShell.launchFailed", { reason: result.reason || "unknown" }));
          } else if (rawQuery) {
            record(rawQuery);
          }
          return;
        }
        await desktopLayerOpenInWorkbench(plan.target, nextWorkbenchRequestId());
        if (rawQuery) record(rawQuery);
        await ticket.closeAfterSuccess();
      } catch (cause) {
        if (ticket.isCurrent()) setLaunchError(t("desktopShell.searchOpenFailed", { reason: errorMessage(cause) }));
      } finally {
        ticket.finish();
      }
    },
    [actions, rawQuery, record, t],
  );

  const openWeb = useCallback(
    async (query: string, url: string, key: string) => {
      const ticket = actions.begin(key);
      if (!ticket) return;
      setLaunchError(null);
      try {
        await desktopShellOpenUrl(url);
        if (query) record(query);
        await ticket.closeAfterSuccess();
      } catch (cause) {
        if (ticket.isCurrent()) setLaunchError(t("desktopShell.searchWebOpenFailed", { reason: errorMessage(cause) }));
      } finally {
        ticket.finish();
      }
    },
    [actions, record, t],
  );

  const runAction = useCallback(
    async (def: SearchActionDef) => {
      const ticket = actions.begin(`action:${def.id}`);
      if (!ticket) return;
      setLaunchError(null);
      try {
        if (def.kind === "system" && def.action) {
          await desktopShellSystemAction(def.action);
        } else if (def.kind === "quick" && def.intent) {
          setQuickPanelIntent(def.intent);
          await desktopShellOpenPanel("quick");
        }
      } catch (cause) {
        if (ticket.isCurrent()) setLaunchError(t("desktopShell.searchSystemActionFailed", { reason: errorMessage(cause) }));
      } finally {
        ticket.finish();
      }
    },
    [actions, t],
  );

  const activateRow = useCallback(
    (row: SearchRow | undefined) => {
      if (!row || !actions.canStart()) return;
      if (row.kind === "app") void launchApp(row.app);
      else if (row.kind === "file") void openFile(row.file);
      else if (row.kind === "content") void openContent(row.item, row.category);
      else if (row.kind === "web") void openWeb(row.query, row.url, row.key);
      else void runAction(row.action);
    },
    [actions, launchApp, openFile, openContent, openWeb, runAction],
  );

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (rows.length === 0) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      moveSelected(delta);
    } else if (event.key === "Enter") {
      if (selectedIndex < 0) return;
      event.preventDefault();
      activateRow(rows[selectedIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      // 优先清空关键词；无输入时才关闭面板。
      if (query.trim()) {
        setQuery("");
        resetSelection();
      } else {
        actions.closeManual();
      }
    }
  };

  const pickHistory = (term: string) => {
    setQuery(term);
    setScope("all");
    resetSelection();
    setLaunchError(null);
    inputRef.current?.focus({ preventScroll: true });
  };

  const switchScope = (next: SearchScope) => {
    setScope(next);
    resetSelection();
    setLaunchError(null);
    inputRef.current?.focus({ preventScroll: true });
  };

  return (
    <section className="ds-panel ds-sp-panel" role="dialog" aria-label={t("desktopShell.searchPanelTitle")}>
      <label className="ds-sp-head">
        <ShellIcon name="search" size={17} />
        <input
          ref={inputRef}
          className="ds-sp-input input-embedded"
          type="text"
          value={query}
          placeholder={t("desktopShell.searchPlaceholder")}
          aria-label={t("desktopShell.searchPlaceholder")}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setScope("all");
            resetSelection();
            setLaunchError(null);
          }}
          onKeyDown={onInputKeyDown}
        />
        {query.trim() ? (
          <button
            type="button"
            className="ds-sp-clear"
            aria-label={t("desktopShell.searchClearInput")}
            onClick={() => {
              setQuery("");
              resetSelection();
              inputRef.current?.focus({ preventScroll: true });
            }}
          >
            <ShellIcon name="close" size={13} />
          </button>
        ) : null}
      </label>

      {launchError ? (
        <div className="ds-search-error" role="alert">
          <span>{launchError}</span>
        </div>
      ) : null}

      <div className="ds-sp-body">
        <div className="ds-sp-main" ref={listRef}>
          {!searching && installedError ? (
            <InstalledAppsNotice loading={installedLoading} error={installedError} onRetry={() => void refreshInstalled()} showLoading />
          ) : null}
          {searching ? (
            <SearchResultsView
              rows={rows}
              counts={counts}
              scope={scope}
              selectedIndex={selectedIndex}
              busyId={busyId}
              contentLoading={contentLoading}
              contentError={contentError}
              filesError={filesError}
              installedLoading={installedLoading}
              installedError={installedError}
              onRetryInstalled={() => void refreshInstalled()}
              onSelect={selectIndex}
              onScopeChange={switchScope}
              onActivate={activateRow}
              onRetryContent={retryContent}
              t={t}
            />
          ) : (
            <SearchHomeView
              history={history}
              historyReading={historyReading}
              historyReadFailed={historyReadFailed}
              historyRecordFailed={historyRecordFailed}
              historyClearing={historyClearing}
              historyClearFailed={historyClearFailed}
              recommendedApps={recommendedApps}
              recentFiles={recentFileList}
              actions={SEARCH_QUICK_ACTIONS}
              actionLabels={actionLabels}
              busyId={busyId}
              onPickHistory={pickHistory}
              onClearHistory={clear}
              onRetryHistoryRead={retryHistoryRead}
              onRetryHistoryRecord={retryHistoryRecord}
              onLaunchApp={launchApp}
              onOpenFile={openFile}
              onRunAction={runAction}
              t={t}
            />
          )}
        </div>

        <aside className="ds-sp-side" aria-label={t("desktopShell.searchPreviewTitle")}>
          <SearchPreviewPane row={selectedRow} t={t} />
        </aside>
      </div>

      <div className="ds-sp-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> {t("desktopShell.keyboardTips")}</span>
        <span><kbd>Enter</kbd> {t("desktopShell.searchOpenAction")}</span>
        <span className="ds-sp-count">
          {t("desktopShell.resultCount", { count: searching ? rows.length : 0 })}
        </span>
      </div>
    </section>
  );
}
