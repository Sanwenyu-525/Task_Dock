import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { fsCompressJobStart, fsExtractJobStart, fsPreviewZip, type FsArchiveResult } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { formatSize } from "../../lib/filesWorkspace/fileMeta";
import { finishArchiveFileJob, registerFileJob } from "../../lib/filesWorkspace/fileJobs";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import { parentOf, samePath } from "../../lib/filesWorkspace/pathUtils";
import { useFilesWorkspaceStore, type FileFilter } from "../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../store/useUiStore";
import type { DropdownMenuItem } from "../ui/DropdownMenu";
import type { FileMenuSource } from "./fileContextMenu";

interface ArchiveRequest {
  source: FileMenuSource;
  paths: string[];
  projectIdentity: string;
  search: string;
  filter: FileFilter;
}

export interface ZipExtractionPreview {
  request: ArchiveRequest;
  parent: string;
  preview: Awaited<ReturnType<typeof fsPreviewZip>>;
}

/** 归档交互只持有本次来源快照；异步完成不覆盖后来打开的目录或选区。 */
export function useFileArchiveActions(projectIdentity: string, available: boolean, focusResult?: (path: string) => void) {
  const { t } = useLocale();
  const showToast = useUiStore((state) => state.showToast);
  const identity = useRef(projectIdentity);
  identity.current = projectIdentity;
  const availableRef = useRef(available);
  availableRef.current = available;
  const live = useRef(true);
  const running = useRef(false);
  const archiveContextVersion = useRef(0);
  const previewContext = useRef<{ canReveal: () => boolean; stop: () => void } | null>(null);
  useLayoutEffect(() => () => {
    archiveContextVersion.current += 1;
    if (previewContext.current) {
      previewContext.current.stop();
      previewContext.current = null;
      running.current = false;
    }
  }, [available, projectIdentity]);
  const pendingRef = useRef<ZipExtractionPreview | null>(null);
  const [pending, setPending] = useState<ZipExtractionPreview | null>(null);
  const [status, setStatus] = useState<"compressing" | "previewing" | "extracting" | null>(null);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useLayoutEffect(() => {
    pendingRef.current = null;
    setPending(null);
    setStatus((current) => current === "previewing" ? null : current);
  }, [available, projectIdentity]);

  const currentTab = (
    request: Pick<ArchiveRequest, "paths" | "source" | "projectIdentity">,
    state = useFilesWorkspaceStore.getState(),
  ) => {
    const { source } = request;
    const pane = state.panes[source.paneId];
    const tab = pane?.tabs.find((item) => item.tabId === pane.activeTabId);
    const selection = state.selection[source.paneId]?.paths ?? [];
    const isCurrent = live.current && availableRef.current && identity.current === request.projectIdentity && state.stateKey === source.stateKey &&
      state.activePaneId === source.paneId && tab?.tabId === source.tabId && samePath(tab.path, source.dir) &&
      selection.length === request.paths.length && request.paths.every((path, index) => samePath(path, selection[index]));
    return isCurrent ? tab : undefined;
  };
  const validate = (request: ArchiveRequest) => {
    if (currentTab(request)) return true;
    showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
    return false;
  };
  const snapshot = (paths: string[], source: FileMenuSource | null): ArchiveRequest | null => {
    if (!source || !paths.length || running.current || pendingRef.current) return null;
    const request = { paths: [...paths], source: { ...source }, projectIdentity: identity.current };
    const tab = currentTab(request);
    if (tab) return { ...request, search: tab.search ?? "", filter: tab.filter ?? "all" };
    showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
    return null;
  };
  const watchResultContext = (request: ArchiveRequest, onInvalidated?: () => void): { canReveal: () => boolean; stop: () => void } => {
    const version = archiveContextVersion.current;
    const matches = (state: ReturnType<typeof useFilesWorkspaceStore.getState>) => {
      const tab = currentTab(request, state);
      return Boolean(tab && (tab.search ?? "") === request.search && (tab.filter ?? "all") === request.filter);
    };
    // 切走后即使回到原现场，也不让旧任务自动定位产物。
    let eligible = matches(useFilesWorkspaceStore.getState());
    const stop = useFilesWorkspaceStore.subscribe((state) => {
      if (eligible && !matches(state)) {
        eligible = false;
        onInvalidated?.();
      }
    });
    return { canReveal: () => eligible && version === archiveContextVersion.current, stop };
  };
  const finish = (request: ArchiveRequest, result: FsArchiveResult, extract: boolean, canReveal: () => boolean) => {
    const parent = parentOf(result.path);
    if (parent) useFilesWorkspaceStore.getState().notifyDirsChanged([parent]);
    const tab = canReveal() ? currentTab(request) : undefined;
    if (parent && tab && (tab.search ?? "") === request.search && (tab.filter ?? "all") === request.filter) {
      const state = useFilesWorkspaceStore.getState();
      const { paneId, tabId } = request.source;
      const changedDir = !samePath(parent, request.source.dir);
      if (!changedDir || state.openInPane(paneId, parent, "replace")) {
        // 从搜索现场进入产物浏览，源搜索条件不能带到目标目录或解压后的文件夹。
        if (request.search || request.filter !== "all") state.patchTab(paneId, tabId, { search: "", filter: "all" });
        state.setSelection(paneId, [result.path], result.path);
        focusResult?.(result.path);
      }
    }
    showToast(t(extract ? "fw.archive.extracted" : "fw.archive.created", {
      path: result.path, count: result.entryCount, size: formatSize(result.totalBytes),
    }), { kind: "success" });
  };
  const close = () => {
    if (running.current) return;
    previewContext.current?.stop();
    previewContext.current = null;
    pendingRef.current = null;
    setPending(null);
  };
  const run = async (request: ArchiveRequest, extraction?: { parent: string; sourceVersion: string }) => {
    const started = extraction
      ? await fsExtractJobStart(request.paths[0], extraction.parent, extraction.sourceVersion)
      : await fsCompressJobStart(request.paths);
    registerFileJob(started);
    const completed = await finishArchiveFileJob(started.id);
    if (completed.job?.status === "cancelled") {
      showToast(t("fw.archive.cancelled"), { kind: "warning" });
      return null;
    }
    if (completed.job?.status === "completed" && !completed.result) {
      // 任务已经写入，不能把结果明细不可读误报为操作失败。
      const parent = extraction?.parent ?? parentOf(request.paths[0]);
      if (parent) useFilesWorkspaceStore.getState().notifyDirsChanged([parent]);
      showToast(t("fw.archive.completedDetailsUnavailable"), { kind: "warning" });
      return null;
    }
    if (completed.job?.status !== "completed" || !completed.result) {
      throw new Error(completed.report?.entries.find((item) => item.status !== "ok")?.reason ?? completed.job?.failures[0]?.message ?? t("fw.archive.unfinished"));
    }
    return completed.result;
  };
  const create = async (paths: string[], source: FileMenuSource | null) => {
    const request = snapshot(paths, source);
    if (!request) return;
    running.current = true;
    setStatus("compressing");
    const context = watchResultContext(request);
    try {
      const result = await run(request);
      if (result) finish(request, result, false, context.canReveal);
    } catch (cause) {
      showToast(t("fw.archive.failed", { error: errorMessage(cause) }), { kind: "error" });
    } finally {
      context.stop();
      running.current = false;
      if (live.current) setStatus(null);
    }
  };
  const preview = async (paths: string[], source: FileMenuSource | null, chooseParent: boolean) => {
    const request = snapshot(paths, source);
    if (!request || paths.length !== 1 || !/\.zip$/i.test(paths[0])) return;
    running.current = true;
    setStatus("previewing");
    // Keep the same context guard through confirmation, not just until the preview returns.
    const context = watchResultContext(request, () => {
      if (previewContext.current !== context) return;
      previewContext.current = null;
      context.stop();
      // This context belongs only to a read-only preview, never to an active write.
      running.current = false;
      pendingRef.current = null;
      setPending(null);
      setStatus(null);
    });
    previewContext.current = context;
    const isStalePreview = () => previewContext.current !== context || !context.canReveal();
    try {
      let parent = parentOf(paths[0]) ?? request.source.dir;
      if (chooseParent) {
        const result = await pickFolder({ title: t("fw.archive.chooseParent"), defaultPath: parent });
        if (isStalePreview() || result.status === "cancelled" || !validate(request)) return;
        if (result.status === "invalid") {
          const key = result.reason === "invalid" ? "fw.pick.invalidPath"
            : result.reason === "error" ? "fw.pick.unreadable" : `fw.pick.${result.reason}` as const;
          showToast(t(key, { path: result.path, error: result.message ?? "" }), { kind: "error" });
          return;
        }
        parent = result.path;
      }
      const contents = await fsPreviewZip(paths[0]);
      if (isStalePreview() || !validate(request)) return;
      const value = { request, parent, preview: contents };
      pendingRef.current = value;
      setPending(value);
    } catch (cause) {
      if (!isStalePreview() && currentTab(request)) {
        showToast(t("fw.archive.failed", { error: errorMessage(cause) }), { kind: "error" });
      }
    } finally {
      if (previewContext.current === context) {
        if (!pendingRef.current) {
          context.stop();
          previewContext.current = null;
        }
        running.current = false;
        if (live.current) setStatus(null);
      }
    }
  };
  const extract = async () => {
    const value = pendingRef.current;
    if (!value || running.current) return;
    const authorization = previewContext.current;
    if (!validate(value.request) || !authorization?.canReveal()) { close(); return; }
    authorization.stop();
    previewContext.current = null;
    running.current = true;
    setStatus("extracting");
    pendingRef.current = null;
    setPending(null);
    const context = watchResultContext(value.request);
    try {
      const result = await run(value.request, { parent: value.parent, sourceVersion: value.preview.sourceVersion });
      if (result) finish(value.request, result, true, context.canReveal);
    } catch (cause) {
      showToast(t("fw.archive.failed", { error: errorMessage(cause) }), { kind: "error" });
    } finally {
      context.stop();
      running.current = false;
      if (live.current) setStatus(null);
    }
  };
  const menuItems = (paths: string[], source: FileMenuSource | null, file: boolean): DropdownMenuItem[] => {
    if (!paths.length || !source) return [];
    const disabled = Boolean(status || pending);
    return [
      { key: "createZip", label: t("fw.archive.create"), disabled, onSelect: () => void create(paths, source) },
      ...(file && paths.length === 1 && /\.zip$/i.test(paths[0]) ? [
        { key: "extractZip", label: t("fw.archive.extractHere"), disabled, onSelect: () => void preview(paths, source, false) },
        { key: "extractZipTo", label: t("fw.archive.extractTo"), disabled, onSelect: () => void preview(paths, source, true) },
      ] : []),
    ];
  };
  return { menuItems, status, dialog: { pending: available ? pending : null, onClose: close, onConfirm: () => void extract() } };
}
