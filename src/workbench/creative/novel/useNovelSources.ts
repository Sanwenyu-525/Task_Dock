//! 外部资料对话框的数据与动作层。
//!
//! 把 IPC 状态机从视图拆出来：目录加载、文件筛选、扫描轮询、导入计划、冲突解决。
//! 视图只负责呈现与触发，不直接拼请求；归档门禁仍由后端最终裁决。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { errorMessage } from "../../../lib/errors";
import {
  novelImportApply, novelImportPreview, novelSourceFileList, novelSourceRootDelete,
  novelSourceRootList, novelSourceRootSave,
} from "../../../lib/novelSources";
import type {
  NovelImportConflict,
  NovelImportMode,
  NovelImportPlan,
  NovelSourceFile,
  NovelSourceFilePreview,
  NovelSourceManualKind,
  NovelSourceMaterialKind,
  NovelSourceParseStatus,
  NovelSourceRoot,
  NovelSourceScanRun,
  NovelSourceSection,
} from "../../../lib/contracts/models/novel-sources";
import { canChooseSourceFile, scanLabel } from "./novelSourcesShared";
import { findWorkspaceRoot, preferredRootId, useNovelWorkspaceRootSync, workspaceRootKey } from "./useNovelWorkspaceRoot";
import { useNovelSourceScan } from "./useNovelSourceScan";
import { useNovelSourceAutoSelect } from "./useNovelSourceAutoSelect";
import { useNovelSourceConflicts } from "./useNovelSourceConflicts";
import { useNovelSourcePreview } from "./useNovelSourcePreview";
import { useNovelSourceFileSelection } from "./useNovelSourceFileSelection";
import { useNovelSourceKindController } from "./useNovelSourceKindController";
import { useSourceSectionSelection, type SourceSectionSelection } from "./useSourceSectionSelection";

const SOURCE_OPERATIONS = ["novel.source_root", "novel.source_scan", "novel.chapter"] as const;

export type NoticeTone = "ok" | "error" | "info";

export interface UseNovelSourcesOptions {
  open: boolean;
  projectId: string;
  archived: boolean;
  onNotice: (tone: NoticeTone, message: string) => void;
  onImported?: () => void;
  /** 项目设置里绑定的工作目录；存在且可访问时自动登记为默认来源目录（不自动扫描）。 */
  workspaceRootPath?: string | null;
  workspaceRootExists?: boolean;
}

export interface NovelSourcesController {
  roots: NovelSourceRoot[];
  activeRoot: NovelSourceRoot | null;
  activeRootId: string | null;
  setActiveRootId: (id: string | null) => void;
  files: NovelSourceFile[];
  fileTotal: number;
  fileQuery: string;
  setFileQuery: (value: string) => void;
  statusFilter: NovelSourceParseStatus | "";
  setStatusFilter: (value: NovelSourceParseStatus | "") => void;
  kindFilter: NovelSourceMaterialKind | "";
  setKindFilter: (value: NovelSourceMaterialKind | "") => void;
  kindBusy: string | null;
  setFileKind: (file: NovelSourceFile, kind: NovelSourceManualKind | null) => Promise<void>;
  setSectionKind: (section: NovelSourceSection, kind: NovelSourceManualKind | null) => Promise<void>;
  selectedFileIds: Set<string>;
  selectedFiles: NovelSourceFile[];
  selectableFiles: NovelSourceFile[];
  importMode: NovelImportMode;
  setImportMode: (mode: NovelImportMode) => void;
  targetVolumeId: string;
  setTargetVolumeId: (id: string) => void;
  sectionSelection: SourceSectionSelection;
  toggleFile: (file: NovelSourceFile) => void;
  toggleAllFiles: () => void;
  preview: NovelSourceFilePreview | null;
  previewBusy: boolean;
  scan: NovelSourceScanRun | null;
  scanning: boolean;
  scanBusy: boolean;
  loadingFiles: boolean;
  plan: NovelImportPlan | null;
  planBusy: boolean;
  applyBusy: boolean;
  conflicts: NovelImportConflict[];
  conflictTotal: number;
  resolveBusy: string | null;
  error: string | null;
  setError: (value: string | null) => void;
  rootToDelete: NovelSourceRoot | null;
  setRootToDelete: (root: NovelSourceRoot | null) => void;
  addBusy: boolean;
  canImport: boolean;
  addRoot: () => Promise<void>;
  startScan: (mode?: "incremental" | "verify") => Promise<void>;
  cancelScan: () => Promise<void>;
  openPreview: (file: NovelSourceFile) => void;
  buildPlan: () => Promise<void>;
  applyPlan: () => Promise<void>;
  resolveConflict: (
    conflict: NovelImportConflict,
    resolution: "keep_local" | "use_source" | "unlink",
  ) => Promise<void>;
  deleteRoot: () => Promise<void>;
  closePlan: () => void;
  reloadConflicts: () => Promise<void>;
}

export function useNovelSources({
  open,
  projectId,
  archived,
  onNotice,
  onImported,
  workspaceRootPath = null, workspaceRootExists = false,
}: UseNovelSourcesOptions): NovelSourcesController {
  const [roots, setRoots] = useState<NovelSourceRoot[]>([]);
  const [rootsLoaded, setRootsLoaded] = useState(false);
  const [activeRootId, setActiveRootId] = useState<string | null>(null);
  const workspaceKey = workspaceRootKey(workspaceRootPath);
  const [files, setFiles] = useState<NovelSourceFile[]>([]);
  const [fileTotal, setFileTotal] = useState(0);
  const [fileQuery, setFileQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<NovelSourceParseStatus | "">("");
  const [kindFilter, setKindFilter] = useState<NovelSourceMaterialKind | "">("");
  const [importMode, changeImportMode] = useState<NovelImportMode>("new_chapters");
  const [targetVolumeId, setTargetVolumeId] = useState("");
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [plan, setPlan] = useState<NovelImportPlan | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rootToDelete, setRootToDelete] = useState<NovelSourceRoot | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  const addLock = useRef(false);
  const applyInFlight = useRef(false);
  const dialogMounted = useRef(false);
  const dialogScope = JSON.stringify([open, projectId, archived]);
  const dialogScopeRef = useRef({ key: dialogScope });
  if (dialogScopeRef.current.key !== dialogScope) dialogScopeRef.current = { key: dialogScope };
  useEffect(() => {
    dialogMounted.current = true;
    return () => { dialogMounted.current = false; };
  }, []);
  const openRef = useRef(open);
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const fileRead = useRef(0);
  const filesScope = JSON.stringify([projectId, activeRootId, importMode, statusFilter, kindFilter, debouncedQuery, open]);
  const filesScopeRef = useRef(filesScope);
  filesScopeRef.current = filesScope;
  const sectionSelection = useSourceSectionSelection();
  const selection = useNovelSourceFileSelection(projectId, activeRootId, importMode, sectionSelection.clearFile, setError);
  const { selectedFiles, selectedFileIds, reconcileFiles, clear: clearSelection } = selection;
  const planScope = JSON.stringify([projectId, activeRootId, importMode, targetVolumeId, open,
    selectedFiles.map(file => [file.id, file.contentHash, sectionSelection.keysFor(file.id)])]);
  const planScopeRef = useRef({ key: planScope, version: 0 });
  if (planScopeRef.current.key !== planScope) planScopeRef.current = { key: planScope, version: planScopeRef.current.version + 1 };
  const planRequest = useRef(0);
  const planLock = useRef(false);
  useEffect(() => {
    planRequest.current += 1; planLock.current = false;
    setPlanBusy(false); setPlan(null);
    return () => { planRequest.current += 1; planLock.current = false; };
  }, [planScope]);

  openRef.current = open;

  const activeRoot = useMemo(
    () => roots.find((root) => root.id === activeRootId) ?? null,
    [roots, activeRootId],
  );
  const selectableFiles = files.filter((file) => file.rootId === activeRootId && canChooseSourceFile(file.parseStatus, importMode));
  const changingFiles = loadingFiles || fileQuery.trim() !== debouncedQuery;

  const loadRoots = useCallback(async (ownsRead?: () => boolean, preferWorkspace = false) => {
    try {
      const result = await novelSourceRootList(projectId);
      if (!openRef.current || projectRef.current !== projectId || ownsRead?.() === false) return;
      setRoots(result.items);
      setRootsLoaded(true);
      const workspace = findWorkspaceRoot(result.items, workspaceKey);
      setActiveRootId((current) => preferredRootId(current, result.items, workspace, preferWorkspace));
    } catch (err) {
      if (openRef.current && projectRef.current === projectId && ownsRead?.() !== false) setError(errorMessage(err));
    }
  }, [projectId, workspaceKey]);

  const loadFiles = useCallback(async (ownsRead?: () => boolean) => {
    const request = ++fileRead.current;
    const matchesView = () => fileRead.current === request && filesScopeRef.current === filesScope && openRef.current;
    const isCurrent = () => matchesView() && ownsRead?.() !== false;
    if (!activeRootId) {
      setFiles([]);
      setFileTotal(0);
      setLoadingFiles(false);
      return;
    }
    setLoadingFiles(true);
    try {
      const result = await novelSourceFileList({
        projectId,
        rootId: activeRootId,
        status: statusFilter || null,
        kind: kindFilter || null,
        query: debouncedQuery || null,
      });
      if (!isCurrent()) return;
      setFiles(result.items);
      setFileTotal(result.total);
      reconcileFiles(result.items, !statusFilter && !kindFilter && !debouncedQuery && !result.truncated);
      setError(null);
    } catch (err) {
      if (isCurrent()) setError(errorMessage(err));
    } finally {
      if (matchesView()) setLoadingFiles(false);
    }
  }, [activeRootId, debouncedQuery, filesScope, kindFilter, projectId, reconcileFiles, statusFilter]);

  const kindSyncRef = useRef<((value: NovelSourceFilePreview) => void) | null>(null);
  const previewState = useNovelSourcePreview({
    open, projectId, activeRootId, files, setError,
    onLoaded: (value) => kindSyncRef.current?.(value),
  });
  const kindController = useNovelSourceKindController({
    open, archived, projectId, activeRootId, kindFilter, files, setFiles,
    selectedFileIds, selectFile: selection.selectFile, removeFile: selection.removeFile,
    sectionSelection, preview: previewState.preview, setPreview: previewState.setPreview,
    reloadPreview: previewState.reloadPreview,
    reloadFiles: () => { void loadFiles(); }, setError,
  });
  kindSyncRef.current = kindController.syncPreviewDefaults;
  const { conflicts, conflictTotal, resolveBusy, loadConflicts, resolveConflict } = useNovelSourceConflicts({
    open, projectId, archived, setError, onNotice, onImported,
  });
  const { openPreview } = previewState;

  useEffect(() => {
    if (!open) return;
    setError(null); setRootsLoaded(false);
    void loadRoots(undefined, true);
    void loadConflicts();
  }, [open, loadRoots, loadConflicts]);

  useNovelWorkspaceRootSync({
    open, archived, projectId, roots, rootsLoaded, workspaceRootPath, workspaceRootExists,
    scopeKey: dialogScope, scopeRef: dialogScopeRef, mountedRef: dialogMounted, openRef, projectRef,
    onSaved: (saved) => { setActiveRootId(saved.id); void loadRoots(undefined, true); }, onError: setError,
  });

  useEffect(() => {
    if (!open) return;
    void loadFiles();
  }, [open, loadFiles]);

  useNovelSourceAutoSelect({
    open, archived, projectId, activeRootId, loadingFiles, changingFiles, statusFilter, kindFilter,
    debouncedQuery, files, selectChapterCandidates: selection.selectChapterCandidates, onNotice,
  });

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => setDebouncedQuery(fileQuery.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [fileQuery, open]);

  const { scan, scanBusy, scanning, startScan, cancelScan, refreshScan } = useNovelSourceScan({
    projectId, rootId: activeRootId, open, archived, onError: setError,
    onStarted: () => onNotice("info", "开始扫描来源目录"),
    onSettled: (value) => {
      void loadRoots();
      void loadFiles();
      void loadConflicts();
      if (value.status === "failed") {
        onNotice("error", `扫描失败：${value.errorMessage ?? value.errorCode ?? "未知原因"}`);
      } else {
        onNotice("info", scanLabel(value));
      }
    },
  });
  useProjectOperationRefresh(projectId, SOURCE_OPERATIONS, () => {
    void loadRoots();
    void loadFiles();
    void loadConflicts();
    void refreshScan();
  }, !open);

  useEffect(() => {
    clearSelection();
    previewState.resetPreviewRequest();
    setPlan(null);
    setFileQuery("");
    setDebouncedQuery("");
    setStatusFilter("");
    setKindFilter("");
    setTargetVolumeId("");
    setPlanBusy(false);
    sectionSelection.reset();
    // 只在来源根切换时重置；sectionSelection 的 reset 是稳定回调。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRootId, projectId]);

  const addRoot = async () => {
    const scope = dialogScopeRef.current;
    if (!open || archived || addLock.current) return;
    const isCurrent = () => dialogMounted.current && dialogScopeRef.current === scope;
    addLock.current = true;
    setAddBusy(true);
    try {
      const picked = await openDialog({ directory: true, multiple: false, title: "选择资料来源目录" });
      if (!isCurrent() || typeof picked !== "string" || !picked.trim()) return;
      const saved = await novelSourceRootSave(projectId, { folderPath: picked });
      if (!isCurrent()) {
        // Reopening the same project while saving may have loaded the old roots.
        if (dialogMounted.current && openRef.current && projectRef.current === projectId) await loadRoots();
        return;
      }
      await loadRoots();
      if (!isCurrent()) return;
      setActiveRootId(saved.id);
      onNotice("ok", "来源目录已登记，请扫描");
    } catch (err) {
      if (isCurrent()) setError(errorMessage(err));
    } finally {
      addLock.current = false;
      if (dialogMounted.current) setAddBusy(false);
    }
  };

  const setImportMode = (mode: NovelImportMode) => {
    changeImportMode(mode);
    if (mode !== importMode) {
      clearSelection();
      setPlan(null); setPlanBusy(false);
      sectionSelection.reset();
    }
  };

  const toggleAllFiles = () => {
    if (archived || changingFiles || selectableFiles.length === 0) return;
    selection.toggleAllFiles(selectableFiles);
  };

  const toggleFile = (file: NovelSourceFile) => {
    if (archived || changingFiles || !canChooseSourceFile(file.parseStatus, importMode)) return;
    selection.toggleFile(file);
  };

  const buildPlan = async () => {
    if (!canImport || planLock.current) return;
    const request = ++planRequest.current;
    const scope = planScopeRef.current.version;
    const isCurrent = () => openRef.current && planScopeRef.current.version === scope && planRequest.current === request;
    planLock.current = true;
    setPlanBusy(true);
    setError(null);
    try {
      const currentFiles = await selection.readCurrentSelection(isCurrent);
      if (!currentFiles || !isCurrent()) return;
      if (currentFiles.length !== selectedFiles.length) {
        setError("部分已选文件已不可用，已从选择中移除；请确认已选总数后重新预览。");
        return;
      }
      let selections;
      try {
        selections = await kindController.buildSelections(currentFiles, importMode, isCurrent);
      } catch (err) {
        if (isCurrent()) setError(errorMessage(err));
        return;
      }
      if (!selections || !isCurrent()) return;
      const value = await novelImportPreview(projectId, {
        mode: importMode,
        targetVolumeId: targetVolumeId || null,
        selections,
      });
      if (!isCurrent()) return;
      setPlan(value);
      if (value.summary.create + value.summary.update + value.summary.link + value.summary.conflict === 0) {
        onNotice("info", `所选${importMode === "chapter_files" ? "文件" : "分节"}未发现可导入项，请查看跳过原因`);
      }
    } catch (err) {
      if (isCurrent()) setError(errorMessage(err));
    } finally {
      if (isCurrent()) { planLock.current = false; setPlanBusy(false); }
    }
  };

  const applyPlan = async () => {
    if (!open || archived || !plan || applyInFlight.current) return;
    const scope = dialogScopeRef.current;
    const isCurrent = () => dialogMounted.current && dialogScopeRef.current === scope;
    // 已提交的写入不随弹窗关闭而取消；等它结束才允许下一次提交。
    applyInFlight.current = true;
    setApplyBusy(true);
    setError(null);
    try {
      const result = await novelImportApply(projectId, plan.planId);
      if (!isCurrent()) return;
      if (result.conflicts > 0 && result.created + result.updated + result.linked === 0) {
        onNotice("info", `已登记 ${result.conflicts} 个冲突，正文保留`);
      } else {
        onNotice("ok", `导入完成：新建 ${result.created}，更新 ${result.updated}，关联 ${result.linked}，冲突 ${result.conflicts}`);
      }
      setPlan(null);
      clearSelection();
      await loadFiles(isCurrent);
      if (!isCurrent()) return;
      await loadRoots(isCurrent);
      if (!isCurrent()) return;
      await loadConflicts(isCurrent);
      if (isCurrent()) onImported?.();
    } catch (err) {
      if (isCurrent()) setError(errorMessage(err));
    } finally {
      applyInFlight.current = false;
      if (dialogMounted.current) setApplyBusy(false);
    }
  };

  const deleteRoot = async () => {
    if (!rootToDelete || archived || (workspaceKey && findWorkspaceRoot([rootToDelete], workspaceKey))) return;
    try {
      await novelSourceRootDelete(projectId, rootToDelete.id);
      if (!openRef.current) return;
      setRootToDelete(null);
      setActiveRootId(null);
      await loadRoots();
      onNotice("info", "来源目录已解除登记，已导入章节不受影响");
    } catch (err) {
      if (openRef.current) setError(errorMessage(err));
    }
  };

  const hasEmptySelection = importMode === "new_chapters" && selectedFiles.some((file) => sectionSelection.isEmpty(file.id));
  const canImport = selectedFiles.length > 0 && !archived && !scanning && !scanBusy && !changingFiles && !hasEmptySelection;

  return {
    roots,
    activeRoot,
    activeRootId,
    setActiveRootId,
    files,
    fileTotal,
    fileQuery,
    setFileQuery,
    statusFilter,
    setStatusFilter,
    kindFilter,
    setKindFilter,
    kindBusy: kindController.kindBusy,
    setFileKind: kindController.setFileKind,
    setSectionKind: kindController.setSectionKind,
    selectedFileIds,
    selectedFiles,
    selectableFiles,
    importMode,
    setImportMode,
    targetVolumeId,
    setTargetVolumeId,
    sectionSelection,
    toggleFile,
    toggleAllFiles,
    preview: previewState.preview,
    previewBusy: previewState.previewBusy,
    scan,
    scanning,
    scanBusy,
    loadingFiles,
    plan,
    planBusy,
    applyBusy,
    conflicts,
    conflictTotal,
    resolveBusy,
    error,
    setError,
    rootToDelete,
    setRootToDelete,
    addBusy,
    canImport,
    addRoot,
    startScan,
    cancelScan,
    openPreview,
    buildPlan,
    applyPlan,
    resolveConflict,
    deleteRoot,
    closePlan: () => { if (!applyBusy) setPlan(null); },
    reloadConflicts: loadConflicts,
  };
}
