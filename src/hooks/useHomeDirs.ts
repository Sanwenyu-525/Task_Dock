import { useMemo } from "react";
import { readSettingsHomeDirs, safeArray, storeHoldsDirs, type HomeDirsState } from "../lib/filesWorkspace/homeDirs";
import type { HomeDirSection } from "../lib/filesWorkspace/persist";
import { useFilesWorkspaceStore } from "../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../store/useSettingsStore";

/** 胶囊首页与完整页共用的响应式读取（单一数据源）。 */
export function useHomeDirs(): HomeDirsState {
  const hydrated = useFilesWorkspaceStore((s) => s.hydrated);
  const storePinned = useFilesWorkspaceStore((s) => s.pinnedDirs);
  const storeSections = useFilesWorkspaceStore((s) => s.dirSections);
  const storeRecent = useFilesWorkspaceStore((s) => s.recentDirs);
  // 设置变化（未 hydrate 路径的真值）驱动重算。
  const settings = useSettingsStore((s) => s.settings);
  return useMemo(() => {
    const sections = safeArray<HomeDirSection>(storeSections);
    const pinned = safeArray<string>(storePinned);
    const recent = safeArray<string>(storeRecent);
    if (storeHoldsDirs(hydrated, pinned, recent, sections)) {
      return { pinned, sections, recent };
    }
    void settings;
    return readSettingsHomeDirs();
  }, [hydrated, storePinned, storeSections, storeRecent, settings]);
}
