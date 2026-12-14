//! 打开文件夹对话框：路径输入内嵌系统选择器为主操作，最近/固定/常用位置为辅。
//! 只负责视图与转发，路径解析与落点判定仍在 panel/usePanelOpenFolder。

import { AlertTriangle, FolderSearch } from "lucide-react";
import { Dialog } from "../../ui/Dialog";
import type { useLocale } from "../../../hooks/useLocale";
import type { WorkspaceProject } from "../../../lib/bridge";
import { samePath } from "../../../lib/filesWorkspace/pathUtils";
import type { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import OpenFolderLocations, { DirRow } from "../OpenFolderLocations";
import type { OpenFolderMode } from "./panelTypes";

type FolderTab = { path: string; showHidden: boolean };
type OpenFolderRequest = { paneId: string; mode: OpenFolderMode };

export interface OpenFolderDialogProps {
  openFolder: OpenFolderRequest | null;
  setOpenFolder: React.Dispatch<React.SetStateAction<OpenFolderRequest | null>>;
  openFolderPath: string;
  setFolderPath: (value: string) => void;
  pickBusy: boolean;
  pickError: string | null;
  setPickError: (value: string | null) => void;
  submitOpenFolder: () => Promise<void>;
  browseFolder: (paneId: string, mode: OpenFolderMode, fromDialog?: boolean) => Promise<void>;
  openFolderFromDialog: (path: string) => void;
  viewStateKey: string;
  project: WorkspaceProject | null;
  pinnedDirs: string[];
  recentDirs: string[];
  folderTab: FolderTab | undefined;
  viewDefaultRoot: string | null;
  t: ReturnType<typeof useLocale>["t"];
  store: typeof useFilesWorkspaceStore;
}

export function OpenFolderDialog({
  openFolder,
  setOpenFolder,
  openFolderPath,
  setFolderPath,
  pickBusy,
  pickError,
  setPickError,
  submitOpenFolder,
  browseFolder,
  openFolderFromDialog,
  viewStateKey,
  project,
  pinnedDirs,
  recentDirs,
  folderTab,
  viewDefaultRoot,
  t,
  store,
}: OpenFolderDialogProps) {
  return (
    <Dialog
      open={openFolder !== null}
      onClose={() => setOpenFolder(null)}
      title={t("fw.dialog.openFolder")}
      size="lg"
      ariaLabel={t("fw.dialog.openFolder")}
      footer={
        <>
          <button
            type="button"
            className="btn primary"
            disabled={!openFolderPath.trim()}
            onClick={() => void submitOpenFolder()}
          >
            {t("fw.dialog.openByPath")}
          </button>
          <button type="button" className="btn" onClick={() => setOpenFolder(null)}>
            {t("common.cancel")}
          </button>
        </>
      }
    >
      <div className="fw-open-folder">
        <div className="fw-open-folder-controls">
        <div className="fw-open-modes" role="radiogroup" aria-label={t("fw.toolbar.openMode")}>
          {(
            [
              ["newTab", t("fw.openMode.newTab")],
              ["replace", t("fw.openMode.replace")],
              ["left", t("fw.openMode.left")],
              ["right", t("fw.openMode.right")],
              ["top", t("fw.openMode.top")],
              ["bottom", t("fw.openMode.bottom")],
            ] as Array<[OpenFolderMode, string]>
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={openFolder?.mode === mode}
              className={`fw-mode-chip${openFolder?.mode === mode ? " is-on" : ""}`}
              onClick={() => setOpenFolder((prev) => (prev ? { ...prev, mode } : prev))}
            >
              {label}
            </button>
          ))}
        </div>

        {/* 目录路径与「浏览文件夹」合成同一个输入框：按钮是输入框内的后缀动作，
            左侧仍是完整可键入的绝对路径输入区（回车直接打开）。 */}
        <div className="fw-dialog-field">
          <span id="fw-open-folder-path-label">{t("fw.dialog.folderPath")}</span>
          <div className="fw-path-field">
            <input
              className="fw-path-input"
              aria-labelledby="fw-open-folder-path-label"
              value={openFolderPath}
              placeholder={t("fw.dialog.folderPlaceholder")}
              onChange={(e) => {
                setFolderPath(e.target.value);
                setPickError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitOpenFolder();
              }}
            />
            <button
              type="button"
              className="fw-path-browse"
              disabled={pickBusy || !openFolder}
              onClick={() => openFolder && void browseFolder(openFolder.paneId, openFolder.mode, true)}
            >
              <FolderSearch size={12} aria-hidden="true" />
              {pickBusy ? t("fw.dialog.browsing") : t("fw.dialog.browse")}
            </button>
          </div>
        </div>

        {pickError && (
          <p className="fw-pick-error" role="alert">
            <AlertTriangle size={12} aria-hidden="true" />
            {pickError}
          </p>
        )}
        </div>

        <div className="fw-open-folder-content">
        <OpenFolderLocations
          key={JSON.stringify([viewStateKey, project?.id, openFolder?.paneId])}
          pinnedDirs={pinnedDirs}
          onOpen={openFolderFromDialog}
          onPin={(path) => store.getState().togglePinnedDir(path)}
          browser={{
            initialPath: folderTab?.path || viewDefaultRoot || "",
            showHidden: folderTab?.showHidden ?? false,
            draftPath: openFolderPath,
            onPick: (path) => {
              setFolderPath(path);
              setPickError(null);
            },
          }}
          search={{
            currentPath: folderTab?.path || viewDefaultRoot || "",
            extraDirs: [
              ...recentDirs,
              ...pinnedDirs,
              ...(project?.rootPath ? [project.rootPath] : []),
            ],
          }}
        >
          {recentDirs.length > 0 && (
            <div className="fw-dir-section">
              <span className="fw-empty-label">{t("fw.pane.recentDirs")}</span>
              {recentDirs.map((path) => (
                <DirRow
                  key={path}
                  path={path}
                  pinned={pinnedDirs.some((pinnedPath) => samePath(pinnedPath, path))}
                  onOpen={() => openFolderFromDialog(path)}
                  onPin={() => store.getState().togglePinnedDir(path)}
                />
              ))}
            </div>
          )}

          {pinnedDirs.length > 0 && (
            <div className="fw-dir-section">
              <span className="fw-empty-label">{t("fw.pane.pinnedDirs")}</span>
              {pinnedDirs.map((path) => (
                <DirRow
                  key={path}
                  path={path}
                  pinned
                  onOpen={() => openFolderFromDialog(path)}
                  onPin={() => store.getState().togglePinnedDir(path)}
                />
              ))}
            </div>
          )}

          {project?.rootPath && (
            <div className="fw-dir-section">
              <span className="fw-empty-label">{t("fw.pane.projectRoot")}</span>
              <DirRow
                path={project.rootPath}
                name={project.name}
                pinned={pinnedDirs.some((pinnedPath) => samePath(pinnedPath, project.rootPath!))}
                onOpen={() => openFolderFromDialog(project.rootPath!)}
                onPin={() => store.getState().togglePinnedDir(project.rootPath!)}
              />
            </div>
          )}
        </OpenFolderLocations>
        </div>
      </div>
    </Dialog>
  );
}
