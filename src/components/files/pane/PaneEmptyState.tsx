import { FolderOpen } from "lucide-react";
import type { ComponentProps } from "react";
import { useLocale } from "../../../hooks/useLocale";
import { basename } from "../../../lib/filesWorkspace/pathUtils";

type PaneEmptyStateProps = {
  pinnedDirs: string[];
  recentDirs: string[];
  projectRoot?: string | null;
  onOpenDir: (path: string) => void;
  onBrowse: () => void;
  onPickPath: () => void;
  onContextMenu?: ComponentProps<"div">["onContextMenu"];
};

/** 未打开目录时的空窗格引导：浏览按钮 / 已固定目录 / 最近目录 / 项目根。 */
export default function PaneEmptyState({
  pinnedDirs,
  recentDirs,
  projectRoot,
  onOpenDir,
  onBrowse,
  onPickPath,
  onContextMenu,
}: PaneEmptyStateProps) {
  const { t } = useLocale();
  const pinnedOnly = pinnedDirs.slice(0, 4);
  const recentOnly = recentDirs
    .filter((p) => !pinnedOnly.some((x) => x.toLowerCase() === p.toLowerCase()))
    .slice(0, 4);
  const chip = (path: string) => (
    <button
      key={path}
      type="button"
      className="fw-empty-chip"
      onClick={() => onOpenDir(path)}
      title={path}
    >
      <FolderOpen size={12} aria-hidden="true" />
      <span>{basename(path) || path}</span>
    </button>
  );

  return (
    <div className="fw-empty-pane" onContextMenu={onContextMenu}>
      <span className="fw-empty-icon" aria-hidden="true">
        <FolderOpen size={26} strokeWidth={1.4} />
      </span>
      <h3 className="fw-empty-title">{t("fw.pane.noDir")}</h3>
      <p className="fw-empty-hint">{t("fw.pane.emptyHint")}</p>
      <div className="fw-empty-actions">
        <button type="button" className="btn sm primary" onClick={onBrowse}>
          <FolderOpen size={13} aria-hidden="true" />
          {t("fw.pane.browseFolder")}
        </button>
        <button type="button" className="btn sm" onClick={onPickPath}>
          {t("fw.pane.inputPath")}
        </button>
      </div>
      {pinnedOnly.length > 0 && (
        <div className="fw-empty-group">
          <span className="fw-empty-label">{t("fw.pane.pinnedDirs")}</span>
          <div className="fw-empty-chips">{pinnedOnly.map(chip)}</div>
        </div>
      )}
      {recentOnly.length > 0 && (
        <div className="fw-empty-group">
          <span className="fw-empty-label">{t("fw.pane.recentDirs")}</span>
          <div className="fw-empty-chips">{recentOnly.map(chip)}</div>
        </div>
      )}
      {projectRoot && (
        <div className="fw-empty-group">
          <span className="fw-empty-label">{t("fw.pane.projectRoot")}</span>
          <div className="fw-empty-chips">{chip(projectRoot)}</div>
        </div>
      )}
      <p className="fw-empty-drop">{t("fw.pane.dropFolderHint")}</p>
    </div>
  );
}
