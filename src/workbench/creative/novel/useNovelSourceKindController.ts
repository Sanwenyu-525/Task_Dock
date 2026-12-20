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
  useEffect(() => { setKindBusy(null); }, [params.projectId, params.activeRootId]);

  /** 预览载入时按默认规则同步分节勾选；用户手动改过的文件不覆盖。 */
  function syncPreviewDefaults(preview: NovelSourceFilePreview) {
    const { allKeys, selectedKeys } = defaultSectionSelection(preview.file.materialKind, preview.sections);
    latest.current.sectionSelection.syncDefaults(preview.file.id, selectedKeys, allKeys);
  }

  async function setFileKind(file: NovelSourceFile, kind: NovelSourceManualKind | null) {
    const current = latest.current;
    if (current.archived || kindBusy || kind === file.manualKind) return;
    setKindBusy(file.id);
    current.setError(null);
    try {
      const updated = await novelSourceFileSetKind(current.projectId, file.id, kind);
      const now = latest.current;
      if (!mounted.current || !now.open || now.projectId !== current.projectId ||
        now.activeRootId !== file.rootId) return;
      now.setFiles((prev) => prev.map((item) => item.id === updated.id ? updated : item));
      if (updated.materialKind === "chapter") now.selectFile(updated);
      else now.removeFile(updated.id);
      if (now.preview?.file.id === updated.id) now.reloadPreview();
      if (now.kindFilter) now.reloadFiles();
    } catch (err) {
      if (mounted.current) latest.current.setError(errorMessage(err));
    } finally {
      if (mounted.current) setKindBusy(null);
    }
  }

  async function setSectionKind(section: NovelSourceSection, kind: NovelSourceManualKind | null) {
    const current = latest.current;
    const preview = current.preview;
    if (current.archived || kindBusy || !preview || kind === section.manualKind) return;
    const fileId = preview.file.id;
    setKindBusy(`section:${section.key}`);
    current.setError(null);
    try {
      const result = await novelSourceSectionSetKind(current.projectId, fileId, section.key, kind);
      const now = latest.current;
      if (!mounted.current || !now.open || now.projectId !== current.projectId || now.preview?.file.id !== fileId) return;
      now.setPreview((prev) => prev && prev.file.id === fileId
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
        const allKeys = preview.sections.map((item) => item.key);
        now.sectionSelection.setSectionSelected(fileId, section.key, result.materialKind === "chapter", allKeys);
      }
    } catch (err) {
      if (mounted.current) latest.current.setError(errorMessage(err));
    } finally {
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
      for (const item of result) defaults.set(item.fileId, item);
    }
    const missing: string[] = [];
    const selections = files.map((file) => {
      const explicit = sectionSelection.keysFor(file.id);
      if (explicit !== undefined) return { fileId: file.id, sectionKeys: explicit };
      if (sectionSelection.hasExplicit(file.id) || file.materialKind !== "chapter") {
        return { fileId: file.id, sectionKeys: null };
      }
      const resolved = defaults.get(file.id);
      if (!resolved || resolved.total === 0 || resolved.keys.length === resolved.total) {
        return { fileId: file.id, sectionKeys: null };
      }
      if (resolved.keys.length === 0) missing.push(file.relativePath);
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