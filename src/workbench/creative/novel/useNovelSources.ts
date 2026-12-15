//! 外部资料对话框的数据与动作层。
//!
//! 把 IPC 状态机从视图拆出来：目录加载、文件筛选、扫描轮询、导入计划、冲突解决。
//! 视图只负责呈现与触发，不直接拼请求；归档门禁仍由后端最终裁决。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { errorMessage } from "../../../lib/errors";
import {
  novelImportApply,
  novelImportConflictList,
  novelImportConflictResolve,
  novelImportPreview,
  novelSourceFileList,
  novelSourceFilePreview,
  novelSourceRootDelete,
  novelSourceRootList,
  novelSourceRootSave,
} from "../../../lib/novelSources";
import type {
  NovelImportConflict,
  NovelImportMode,
  NovelImportPlan,
  NovelSourceFile,
  NovelSourceFilePreview,
  NovelSourceParseStatus,
  NovelSourceRoot,
  NovelSourceScanRun,
} from "../../../lib/contracts/models/novel-sources";
import { canChooseSourceFile, scanLabel } from "./novelSourcesShared";
import { useNovelSourceScan } from "./useNovelSourceScan";
import { useNovelSourceFileSelection } from "./useNovelSourceFileSelection";

const SOURCE_OPERATIONS = ["novel.source_root", "novel.source_scan", "novel.chapter"] as const;
import { useSourceSectionSelection, type SourceSectionSelection } from "./useSourceSectionSelection";

export type NoticeTone = "ok" | "error" | "info";

export interface UseNovelSourcesOptions {
  open: boolean;
  projectId: string;
  archived: boolean;
  onNotice: (tone: NoticeTone, message: string) => void;
  onImported?: () => void;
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
}: UseNovelSourcesOptions): NovelSourcesController {
  const [roots, setRoots] = useState<NovelSourceRoot[]>([]);
  const [activeRootId, setActiveRootId] = useState<string | null>(null);
  const [files, setFiles] = useState<NovelSourceFile[]>([]);
  const [fileTotal, setFileTotal] = useState(0);
  const [fileQuery, setFileQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<NovelSourceParseStatus | "">("");
  const [importMode, changeImportMode] = useState<NovelImportMode>("new_chapters");
  const [targetVolumeId, setTargetVolumeId] = useState("");
  const [preview, setPreview] = useState<NovelSourceFilePreview | null>(null);
  const [previewRequest, setPreviewRequest] = useState<{ id: string } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [plan, setPlan] = useState<NovelImportPlan | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [conflicts, setConflicts] = useState<NovelImportConflict[]>([]);
  const [conflictTotal, setConflictTotal] = useState(0);
  const [resolveBusy, setResolveBusy] = useState<string | null>(null);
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
  const conflictRead = useRef(0);
  const filesScope = JSON.stringify([projectId, activeRootId, importMode, statusFilter, debouncedQuery, open]);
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

  const loadRoots = useCallback(async (ownsRead?: () => boolean) => {
    try {
      const result = await novelSourceRootList(projectId);
      if (!openRef.current || projectRef.current !== projectId || ownsRead?.() === false) return;
      setRoots(result.items);
      setActiveRootId((current) => {
        if (current && result.items.some((root) => root.id === current)) return current;
        return result.items[0]?.id ?? null;
      });
    } catch (err) {
      if (openRef.current && projectRef.current === projectId && ownsRead?.() !== false) setError(errorMessage(err));
    }
  }, [projectId]);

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
        query: debouncedQuery || null,
      });
      if (!isCurrent()) return;
      setFiles(result.items);
      setFileTotal(result.total);
      reconcileFiles(result.items, !statusFilter && !debouncedQuery && !result.truncated);
      setError(null);
    } catch (err) {
      if (isCurrent()) setError(errorMessage(err));
    } finally {
      if (matchesView()) setLoadingFiles(false);
    }
  }, [activeRootId, debouncedQuery, filesScope, projectId, reconcileFiles, statusFilter]);

  const loadConflicts = useCallback(async (ownsRead?: () => boolean) => {
    if (!openRef.current || projectRef.current !== projectId) return;
    const request = ++conflictRead.current;
    const isCurrent = () => conflictRead.current === request && openRef.current && projectRef.current === projectId &&
      ownsRead?.() !== false;
    try {
      const result = await novelImportConflictList(projectId, "open", 100);
      if (!isCurrent()) return;
      setConflicts(result.items);
      setConflictTotal(result.total);
    } catch (err) {
      if (isCurrent()) setError(errorMessage(err));
    }
  }, [projectId]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    void loadRoots();
    void loadConflicts();
  }, [open, loadRoots, loadConflicts]);

  useEffect(() => {
    if (!open) return;
    void loadFiles();
  }, [open, loadFiles]);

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
    setPreviewRequest(null);
    setPlan(null);
    setFileQuery("");
    setDebouncedQuery("");
    setStatusFilter("");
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

  const openPreview = (file: NovelSourceFile) => setPreviewRequest({ id: file.id });
  const fileToPreview = files.find((file) => file.id === previewRequest?.id && file.rootId === activeRootId
    && file.projectId === projectId && canChooseSourceFile(file.parseStatus, "chapter_files"));
  const previewId = fileToPreview?.id;
  const previewHash = fileToPreview?.contentHash;
  useEffect(() => {
    setPreview(null);
    if (!open || !previewId) {
      setPreviewBusy(false);
      return;
    }
    let active = true;
    setPreviewBusy(true);
    setError(null);
    void novelSourceFilePreview(projectId, previewId).then(
      (value) => { if (active) setPreview(value); },
      (err) => { if (active) setError(errorMessage(err)); },
    ).finally(() => { if (active) setPreviewBusy(false); });
    return () => { active = false; };
  }, [projectId, open, previewRequest, previewId, previewHash]);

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
      const value = await novelImportPreview(projectId, {
        mode: importMode,
        targetVolumeId: targetVolumeId || null,
        selections: currentFiles.map((file) => ({
          fileId: file.id,
          sectionKeys: importMode === "new_chapters" ? sectionSelection.keysFor(file.id) ?? null : null,
        })),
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

  const resolveConflict = async (
    conflict: NovelImportConflict,
    resolution: "keep_local" | "use_source" | "unlink",
  ) => {
    if (archived || resolveBusy) return;
    setResolveBusy(conflict.id);
    setError(null);
    try {
      const result = await novelImportConflictResolve(projectId, conflict.id, resolution);
      if (!openRef.current) return;
      await loadConflicts();
      const chapter = result.conflict.chapterTitle ? `「${result.conflict.chapterTitle}」` : "该章节";
      if (resolution === "use_source") {
        onNotice("ok", `${chapter}已用来源替换正文`);
        onImported?.();
      } else if (resolution === "unlink") {
        onNotice("info", `${chapter}已解除来源关联，正文已保留`);
      } else {
        onNotice("info", `${chapter}已保留本地正文`);
      }
    } catch (err) {
      if (openRef.current) setError(errorMessage(err));
    } finally {
      if (openRef.current) setResolveBusy(null);
    }
  };

  const deleteRoot = async () => {
    if (!rootToDelete || archived) return;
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
    preview,
    previewBusy,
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
    closePlan: () => {
      if (!applyBusy) setPlan(null);
    },
    reloadConflicts: loadConflicts,
  };
}
