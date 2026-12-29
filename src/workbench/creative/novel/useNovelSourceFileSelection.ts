import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { novelSourceFileList } from "../../../lib/novelSources";
import type { NovelImportMode, NovelSourceFile } from "../../../lib/contracts/models/novel-sources";
import { chapterCandidateIds, isChapterCandidate } from "./novelSourceKinds";
import { canChooseSourceFile } from "./novelSourcesShared";

export const MAX_SELECTED_SOURCE_FILES = 200;
const EMPTY_FILES = new Map<string, NovelSourceFile>();

/** 已选文件独立于当前搜索页；快照只在本项目、来源根和建章方式内有效。 */
export function useNovelSourceFileSelection(projectId: string, rootId: string | null, mode: NovelImportMode,
  clearSections: (fileId: string) => void, onError: (message: string | null) => void) {
  const scope = JSON.stringify([projectId, rootId, mode]);
  const scopeRef = useRef({ key: scope, version: 0 });
  if (scopeRef.current.key !== scope) scopeRef.current = { key: scope, version: scopeRef.current.version + 1 };
  useEffect(() => () => { scopeRef.current.version += 1; }, []);
  const [state, setState] = useState({ scope, files: EMPTY_FILES });
  const stateRef = useRef(state);
  const selected = state.scope === scope ? state.files : EMPTY_FILES;
  const selectedFiles = useMemo(() => [...selected.values()], [selected]);
  const selectedFileIds = useMemo(() => new Set(selected.keys()), [selected]);

  const replace = useCallback((files: Map<string, NovelSourceFile>) => {
    if (scopeRef.current.key !== scope) return;
    const next = { scope, files };
    stateRef.current = next;
    setState(next);
  }, [scope]);
  const clear = useCallback(() => replace(new Map()), [replace]);
  useEffect(() => {
    if (stateRef.current.scope !== scope) clear();
  }, [clear, scope]);
  const reconcileFiles = useCallback((files: NovelSourceFile[], complete = false) => {
    if (scopeRef.current.key !== scope) return [];
    const changed: NovelSourceFile[] = [];
    const latest = new Map(files.map(file => [file.id, file]));
    const current = stateRef.current.scope === scope ? stateRef.current.files : EMPTY_FILES;
    const next = new Map(current);
    for (const [id, old] of current) {
      const fresh = latest.get(id);
      if ((!fresh && complete) || (fresh && (fresh.projectId !== projectId || fresh.rootId !== rootId ||
          !canChooseSourceFile(fresh.parseStatus, mode)))) {
        next.delete(id); clearSections(id);
      } else if (fresh && fresh.contentHash !== old.contentHash) {
        // Section keys can survive a rewrite. Never reuse the author's old
        // selection (including explicit full-file consent) on new content.
        next.delete(id); clearSections(id); changed.push(fresh);
      } else if (fresh) next.set(id, fresh);
      else next.set(id, old);
    }
    replace(next);
    return changed;
  }, [clearSections, mode, projectId, replace, rootId, scope]);

  function toggleFile(file: NovelSourceFile) {
    if (file.projectId !== projectId || file.rootId !== rootId || !canChooseSourceFile(file.parseStatus, mode)) return;
    const current = stateRef.current.scope === scope ? stateRef.current.files : EMPTY_FILES;
    const next = new Map(current);
    if (next.delete(file.id)) clearSections(file.id);
    else {
      if (next.size >= MAX_SELECTED_SOURCE_FILES) { onError("每批最多选择 200 个文件，请先取消部分已选文件。"); return; }
      next.set(file.id, file);
    }
    replace(next);
  }
  /** 单文件设为正文候选后的显式勾选（不反向取消）；受每批 200 个上限约束。 */
  function selectFile(file: NovelSourceFile) {
    if (file.projectId !== projectId || file.rootId !== rootId || !canChooseSourceFile(file.parseStatus, mode)) return false;
    const current = stateRef.current.scope === scope ? stateRef.current.files : EMPTY_FILES;
    if (current.has(file.id)) {
      const previous=current.get(file.id)!;
      if (previous.contentHash!==file.contentHash) clearSections(file.id);
      if (previous!==file) {
        const next=new Map(current); next.set(file.id,file); replace(next);
      }
      return true;
    }
    if (current.size >= MAX_SELECTED_SOURCE_FILES) { onError("每批最多选择 200 个文件，请先取消部分已选文件。"); return false; }
    const next = new Map(current);
    next.set(file.id, file);
    replace(next);
    return true;
  }
  function removeFile(fileId: string) {
    const current = stateRef.current.scope === scope ? stateRef.current.files : EMPTY_FILES;
    if (!current.has(fileId)) return;
    const next = new Map(current);
    next.delete(fileId);
    clearSections(fileId);
    replace(next);
  }
  /** 首次加载后默认只勾选正文候选，返回实际新增数与是否被 200 上限截断。 */
  function selectChapterCandidates(files: NovelSourceFile[]) {
    const current = stateRef.current.scope === scope ? stateRef.current.files : EMPTY_FILES;
    const ids = chapterCandidateIds(files.filter(file => file.projectId === projectId && file.rootId === rootId &&
      canChooseSourceFile(file.parseStatus, mode)), MAX_SELECTED_SOURCE_FILES);
    const next = new Map(current);
    let added = 0;
    let truncated = false;
    for (const file of files) {
      if (!isChapterCandidate(file)) continue;
      if (!ids.includes(file.id)) {
        if (!current.has(file.id) && file.projectId === projectId && file.rootId === rootId &&
          canChooseSourceFile(file.parseStatus, mode)) truncated = true;
        continue;
      }
      if (!next.has(file.id) && next.size < MAX_SELECTED_SOURCE_FILES) {
        next.set(file.id, file);
        added += 1;
      }
    }
    if (added > 0) replace(next);
    return { added, truncated };
  }
  /** 全选/取消只作用于当前列表的正文候选；设定、大纲、未判断需逐个手动勾选。 */
  function toggleAllFiles(files: NovelSourceFile[]) {
    const available = files.filter(file => file.projectId === projectId && file.rootId === rootId &&
      canChooseSourceFile(file.parseStatus, mode) && isChapterCandidate(file));
    if (!available.length) return;
    const current = stateRef.current.scope === scope ? stateRef.current.files : EMPTY_FILES;
    const allSelected = available.every(file => current.has(file.id));
    const next = new Map(current);
    if (allSelected) {
      for (const file of available) { next.delete(file.id); clearSections(file.id); }
    } else {
      for (const file of available) next.set(file.id, file);
      if (next.size > MAX_SELECTED_SOURCE_FILES) {
        onError(`每批最多选择 200 个文件，当前已选 ${current.size} 个；请缩小当前列表或先取消部分选择。`);
        return;
      }
    }
    replace(next);
  }

  /** 预览前只分页读取元数据；搜索页未返回的文件不能被当作已删除。 */
  async function readCurrentSelection(stillCurrent: () => boolean = () => true) {
    const captured = stateRef.current;
    const version = scopeRef.current.version;
    const ids = new Set(captured.files.keys());
    const found: NovelSourceFile[] = [];
    let offset = 0;
    while (ids.size > 0) {
      const result = await novelSourceFileList({ projectId, rootId, limit: 500, offset });
      if (!stillCurrent() || scopeRef.current.key !== scope || scopeRef.current.version !== version) return null;
      for (const file of result.items) if (ids.delete(file.id)) found.push(file);
      offset += result.items.length;
      if (!result.truncated || result.items.length === 0) break;
    }
    const current = stateRef.current;
    if (current.scope !== captured.scope || current.files.size !== captured.files.size ||
        [...current.files.keys()].some(id => !captured.files.has(id))) {
      throw new Error("文件选择已变化，请按当前选择重新预览导入。");
    }
    const changed = new Set(reconcileFiles(found, true).map(file => file.id));
    if (changed.size) onError(`${changed.size} 个已选文件的原文已变化，旧选择已取消；请重新查看后选择。`);
    const available = new Map(found.filter(file => !changed.has(file.id) && file.projectId === projectId && file.rootId === rootId &&
      canChooseSourceFile(file.parseStatus, mode)).map(file => [file.id, file]));
    return [...captured.files.keys()].flatMap(id => available.has(id) ? [available.get(id)!] : []);
  }

  return { selectedFiles, selectedFileIds, reconcileFiles, clear, toggleFile, toggleAllFiles, selectFile, removeFile,
    selectChapterCandidates, readCurrentSelection };
}
