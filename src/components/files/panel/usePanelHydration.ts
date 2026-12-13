//! 文件工作区现场 hydration：从设置库恢复布局现场，代际令牌防串位。
//! 项目切换与全局作用域共用同一通道；设置晚到（异步加载）时补一次恢复，避免空布局覆盖已存现场。

import { useEffect, useMemo } from "react";
import type { Dispatch, SetStateAction } from "react";
import { defaultTree, paneIds } from "../../../lib/filesWorkspace/model";
import {
  FILE_WORKSPACE_SETTING_KEY,
  isOwnFilesWorkspaceState,
  normalizePersisted,
} from "../../../lib/filesWorkspace/persist";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../../store/useSettingsStore";

export interface PanelHydrationDeps {
  /** 现场键：项目现场 `project:<id>`，全局现场固定键。 */
  viewStateKey: string;
  projectScoped: boolean;
  viewDefaultRoot: string | null;
  hydrateGenRef: { current: number };
  savedHydratedRef: { current: boolean };
  settingsRevision: number;
  setSettingsRevision: Dispatch<SetStateAction<number>>;
}

export function usePanelHydration({
  viewStateKey,
  projectScoped,
  viewDefaultRoot,
  hydrateGenRef,
  savedHydratedRef,
  settingsRevision,
  setSettingsRevision,
}: PanelHydrationDeps) {
  const store = useFilesWorkspaceStore;

  useEffect(() => {
    const gen = ++hydrateGenRef.current;
    const persisted = normalizePersisted(
      (useSettingsStore.getState().settings as unknown as Record<string, unknown> | null)?.[
        FILE_WORKSPACE_SETTING_KEY
      ],
    );
    const saved = persisted.states[viewStateKey];
    if (saved) {
      savedHydratedRef.current = true;
      store.getState().hydrate(saved, viewStateKey);
    } else {
      // 无已存现场：单窗格空布局；仅项目现场且存在项目根目录时，第一窗格打开根目录。
      // 全局现场不自动打开当前项目根目录，避免把项目现场混进全局浏览。
      // （设置若尚未加载完成，下面的订阅会在设置到达后补一次恢复。）
      const freshTree = defaultTree();
      store.getState().hydrate({ tree: freshTree, panes: [], activePaneId: paneIds(freshTree)[0] }, viewStateKey);
      if (viewDefaultRoot) {
        store.getState().openInPane(paneIds(freshTree)[0], viewDefaultRoot, "newTab");
      }
    }
    if (gen === hydrateGenRef.current) {
      store.getState().setStateKey(viewStateKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewStateKey, projectScoped, viewDefaultRoot]);

  // 模板列表读取：设置变化时刷新（修订号触发）。
  const persisted = useMemo(
    () => normalizePersisted(
      (useSettingsStore.getState().settings as unknown as Record<string, unknown> | null)?.[
        FILE_WORKSPACE_SETTING_KEY
      ],
    ),
    // settingsRevision 作为依赖：设置写入后重建模板列表。
    [settingsRevision],
  );

  /**
   * 工具栏快捷模板：最近使用优先（过滤已删除模板），不足 2 个按模板顺序补齐；
   * 只取前 2 个，其余走紧凑菜单。无模板时整个入口不渲染。
   */
  const quickTemplates = useMemo(() => {
    const byId = new Map(persisted.templates.map((tpl) => [tpl.id, tpl]));
    const picked: Array<{ id: string; name: string }> = [];
    const seen = new Set<string>();
    for (const id of persisted.recentTemplates) {
      if (picked.length >= 2) break;
      const tpl = byId.get(id);
      if (!tpl || seen.has(id)) continue;
      seen.add(id);
      picked.push({ id: tpl.id, name: tpl.name });
    }
    for (const tpl of persisted.templates) {
      if (picked.length >= 2) break;
      if (seen.has(tpl.id)) continue;
      seen.add(tpl.id);
      picked.push({ id: tpl.id, name: tpl.name });
    }
    return picked;
  }, [persisted]);

  /** 未进入快捷按钮的模板：宽栏从下拉箭头进入，窄栏从「模板」图标菜单进入。 */
  const remainingTemplates = useMemo(() => {
    const quick = new Set(quickTemplates.map((tpl) => tpl.id));
    return persisted.templates.filter((tpl) => !quick.has(tpl.id));
  }, [persisted.templates, quickTemplates]);
  useEffect(() => {
    const unsub = useSettingsStore.subscribe(() => {
      setSettingsRevision((n) => n + 1);
      // P0 竞态：settings 异步加载晚于面板挂载时，首次 hydrate 用的是空设置——
      // 已存布局若不在此补恢复，用户一操作就会被空布局覆盖。
      if (!savedHydratedRef.current) {
        const settings = useSettingsStore.getState().settings;
        if (settings) {
          const stateKey = store.getState().stateKey;
          const normalized = normalizePersisted(
            (settings as unknown as Record<string, unknown> | null)?.[FILE_WORKSPACE_SETTING_KEY],
          );
          const saved = normalized.states[stateKey];
          if (saved && !isOwnFilesWorkspaceState(stateKey, saved)) {
            savedHydratedRef.current = true;
            store.getState().hydrate(saved, stateKey);
          }
        }
      }
    });
    return () => unsub();
  }, [store]);

  return { persisted, quickTemplates, remainingTemplates };
}
