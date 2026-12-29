//! 外部资料来源类型交互：筛选、文件/分节手动改判与默认正文候选分节推导。
//! 从 useNovelSources 拆出的独立职责，避免继续膨胀对话框数据层。

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import {
  novelSourceDefaultSectionKeys,
  novelSourceFileSetKind,
  novelSourceSectionSetKind,
} from "../../../lib/novelSources";
import type {
  NovelImportMode,
  NovelSourceFile,
  NovelSourceFilePreview,
  NovelSourceManualKind,
  NovelSourceMaterialKind,
  NovelSourceSection,
} from "../../../lib/contracts/models/novel-sources";
import { errorMessage } from "../../../lib/errors";
import { defaultSectionSelection } from "./novelSourceKinds";
import type { SourceSectionSelection } from "./useSourceSectionSelection";

export interface NovelSourceKindControllerParams {
  open: boolean;
  archived: boolean;
  projectId: string;
  activeRootId: string | null;
  kindFilter: NovelSourceMaterialKind | "";
  files: NovelSourceFile[];
  setFiles: Dispatch<SetStateAction<NovelSourceFile[]>>;
  selectedFileIds: Set<string>;
  selectFile: (file: NovelSourceFile) => boolean;
  removeFile: (fileId: string) => void;
  sectionSelection: SourceSectionSelection;
  preview: NovelSourceFilePreview | null;
  setPreview: Dispatch<SetStateAction<NovelSourceFilePreview | null>>;
  reloadPreview: () => void;
  reloadFiles: () => void;
  setError: (value: string | null) => void;
}

export interface SectionSelectionRequest {
  fileId: string;
  sectionKeys: string[] | null;
}

export function useNovelSourceKindController(params: NovelSourceKindControllerParams) {
  const [kindBusy, setKindBusy] = useState<string | null>(null);
  const latest = useRef(params);
  latest.current = params;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const scopeKey=JSON.stringify([params.open,params.projectId,params.activeRootId,params.archived]);
  const scopeRef=useRef({key:scopeKey});
  if(scopeRef.current.key!==scopeKey) scopeRef.current={key:scopeKey};
  const kindLock=useRef(false);

  /** 预览载入时按默认规则同步分节勾选；用户手动改过的文件不覆盖。 */
  function syncPreviewDefaults(preview: NovelSourceFilePreview) {
    const { allKeys, selectedKeys } = defaultSectionSelection(preview.file.materialKind, preview.sections);
    latest.current.sectionSelection.syncDefaults(preview.file.id, selectedKeys, allKeys);
  }

  async function setFileKind(file: NovelSourceFile, kind: NovelSourceManualKind | null) {
    const current = latest.current;
    if (!current.open || current.archived || kindLock.current || kind === file.manualKind ||
        file.projectId !== current.projectId || file.rootId !== current.activeRootId) return;
    const visible = current.files.find(row=>row.id===file.id);
    if (visible && visible.contentHash !== file.contentHash) {
      current.setError("资料版本已变化，请重新读取后改判。"); return;
    }
    const scope=scopeRef.current;
    const valid=()=>mounted.current && scopeRef.current===scope;
    kindLock.current=true;
    setKindBusy(file.id);
    current.setError(null);
    try {
      const updated = await novelSourceFileSetKind(current.projectId, file.id, kind);
      const now = latest.current;
      if (!valid()) {
        if (mounted.current && now.open && now.projectId===current.projectId && now.activeRootId===file.rootId) now.reloadFiles();
        return;
      }
      if (updated.id !== file.id || updated.projectId !== current.projectId || updated.rootId !== file.rootId ||
          updated.contentHash !== file.contentHash ||
          now.files.some(row=>row.id===file.id && row.contentHash!==file.contentHash)) {
        now.reloadFiles();
        throw new Error("资料已变化，请重新核对文件类型；旧回包未覆盖当前选择。");
      }
      now.setFiles((prev) => prev.map((item) => item.id === updated.id ? updated : item));
      if (updated.materialKind === "chapter") now.selectFile(updated);
      else now.removeFile(updated.id);
      if (now.preview?.file.id === updated.id) now.reloadPreview();
      if (now.kindFilter) now.reloadFiles();
    } catch (err) {
      if (valid()) latest.current.setError(errorMessage(err));
    } finally {
      kindLock.current=false;
      if (mounted.current) setKindBusy(null);
    }
  }

  async function setSectionKind(section: NovelSourceSection, kind: NovelSourceManualKind | null) {
    const current = latest.current;
    const preview = current.preview;
    if (!current.open || current.archived || kindLock.current || !preview || kind === section.manualKind ||
        preview.file.projectId !== current.projectId || preview.file.rootId !== current.activeRootId ||
        !preview.sections.some(row=>row.key===section.key && row.contentHash===section.contentHash)) return;
    const fileId = preview.file.id;
    const scope=scopeRef.current;
    const valid=()=>mounted.current && scopeRef.current===scope;
    kindLock.current=true;
    setKindBusy(`section:${section.key}`);
    current.setError(null);
    try {
      const result = await novelSourceSectionSetKind(current.projectId, fileId, section.key, kind);
      const now = latest.current;
      if (!valid()) return;
      if (result.fileId!==fileId || result.sectionKey!==section.key || now.preview?.file.id!==fileId ||
          now.preview.file.contentHash!==preview.file.contentHash ||
          !now.preview.sections.some(row=>row.key===section.key && row.contentHash===section.contentHash)) {
        if (now.preview?.file.id===fileId) now.reloadPreview();
        throw new Error("分节或资料版本已变化，请重新读取后核对类型。");
      }
      now.setPreview((prev) => prev && prev.file.id === fileId && prev.file.contentHash === preview.file.contentHash
        ? {
          ...prev,
          sections: prev.sections.map((item) => item.key === section.key ? {
            ...item,
            manualKind: result.manualKind,
            materialKind: result.materialKind,
            materialSource: result.materialSource,
          } : item),
        }
        : prev);
      if (now.selectedFileIds.has(fileId)) {
        const allKeys = now.preview.sections.map((item) => item.key);
        now.sectionSelection.setSectionSelected(fileId, section.key, result.materialKind === "chapter", allKeys);
      }
    } catch (err) {
      if (valid()) latest.current.setError(errorMessage(err));
    } finally {
      kindLock.current=false;
      if (mounted.current) setKindBusy(null);
    }
  }

  /**
   * 构造导入预览的 selections：
   * - 按文件名建章：始终整文件；
   * - 分节建章：用户显式改过/预览已同步的用显式键；非正文文件（手动勾选）整文件；
   *   其余正文候选向后台推导正文节，排除设定/大纲/未判断节。
   */
  async function buildSelections(
    files: NovelSourceFile[],
    mode: NovelImportMode,
    isCurrent: () => boolean,
  ): Promise<SectionSelectionRequest[] | null> {
    if (mode !== "new_chapters") return files.map((file) => ({ fileId: file.id, sectionKeys: null }));
    const { projectId, sectionSelection } = latest.current;
    const needsDefault = files.filter((file) => file.materialKind === "chapter" &&
      sectionSelection.keysFor(file.id) === undefined && !sectionSelection.hasExplicit(file.id));
    const defaults = new Map<string, { keys: string[]; total: number }>();
    if (needsDefault.length > 0) {
      const result = await novelSourceDefaultSectionKeys(projectId, needsDefault.map((file) => file.id));
      if (!isCurrent()) return null;
      const expected = new Set(needsDefault.map(file => file.id));
      for (const item of result) {
        if (!expected.has(item.fileId) || defaults.has(item.fileId) || !Number.isSafeInteger(item.total) || item.total < 0 ||
          !Array.isArray(item.keys) || item.keys.some(key => typeof key !== "string" || !key) ||
          item.keys.length > item.total || new Set(item.keys).size !== item.keys.length) {
          throw new Error("正文候选分节结果无效，请重新读取后预览。");
        }
        defaults.set(item.fileId, item);
      }
    }
    const missing: string[] = [];
    const selections = files.map((file) => {
      const explicit = sectionSelection.keysFor(file.id);
      if (explicit !== undefined) return { fileId: file.id, sectionKeys: explicit };
      if (sectionSelection.hasExplicit(file.id) || file.materialKind !== "chapter") {
        return { fileId: file.id, sectionKeys: null };
      }
      const resolved = defaults.get(file.id);
      if (!resolved) throw new Error(`未取得「${file.relativePath}」的正文候选分节，请重新读取；不会自动改为整文件导入。`);
      if (resolved.keys.length === 0) missing.push(file.relativePath);
      else if (resolved.keys.length === resolved.total) return { fileId: file.id, sectionKeys: null };
      return { fileId: file.id, sectionKeys: resolved.keys };
    });
    if (missing.length > 0) {
      throw new Error(`没有正文候选分节：${missing.slice(0, 3).join("、")}${missing.length > 3 ? " 等" : ""}；请预览后手动勾选分节或修改资料类型。`);
    }
    return selections;
  }

  return {
    kindBusy,
    syncPreviewDefaults,
    setFileKind,
    setSectionKind,
    buildSelections,
  };
}