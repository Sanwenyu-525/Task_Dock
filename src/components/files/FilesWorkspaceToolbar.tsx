import type { ReactNode } from "react";
import { FolderOpen, FolderTree, Globe, Trash2 } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";

interface Props {
  source: "files" | "recycle";
  project: { name: string; rootPath?: string | null } | null;
  projectScoped: boolean;
  onScope: (scope: "project" | "global") => void;
  onSource: (source: "files" | "recycle") => void;
  children?: ReactNode;
}

/** 文件工作区的生产工具栏。业务动作由宿主作为子节点传入。 */
export default function FilesWorkspaceToolbar({ source, project, projectScoped, onScope, onSource, children }: Props) {
  const { t } = useLocale();
  return (
    <header className="fw-toolbar">
      <div className="fw-toolbar-title">
        <span className="fw-toolbar-glyph" aria-hidden="true">
          {source === "recycle" ? <Trash2 size={18} strokeWidth={1.75} /> : <FolderTree size={18} strokeWidth={1.75} />}
        </span>
        <span className="fw-toolbar-name">
          {source === "recycle" ? t("fw.recycle.title") : t("fw.title")}
        </span>
        {/* 回收站是全局视图：仍显示项目标识，但不提供服务层作用域切换。 */}
        {source === "recycle" && project && (
          <span className="fw-toolbar-project" data-tip={project.rootPath || undefined}>
            <FolderOpen size={12} aria-hidden="true" />
            <span className="fw-toolbar-project-name">{project.name}</span>
          </span>
        )}
        {/* 文件现场作用域切换：只切浏览现场，不清空顶栏项目选择。 */}
        {source === "files" && (
          <div
            className="fw-scope-switch"
            role="tablist"
            data-tab-appearance="segmented"
            aria-label={t("fw.scope.switchLabel")}
          >
            <button
              type="button"
              role="tab"
              aria-selected={projectScoped}
              className={`fw-source-btn fw-scope-btn${projectScoped ? " is-active" : ""}`}
              disabled={!project}
              data-tip={project?.rootPath || t("fw.scope.noProject")}
              onClick={() => onScope("project")}
            >
              <FolderOpen size={12} aria-hidden="true" />
              <span className="fw-scope-btn-label">
                {project ? `${t("fw.scope.project")} · ${project.name}` : t("fw.scope.project")}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!projectScoped}
              className={`fw-source-btn fw-scope-btn${projectScoped ? "" : " is-active"}`}
              data-tip={t("fw.scope.globalHint")}
              onClick={() => onScope("global")}
            >
              <Globe size={12} aria-hidden="true" />
              <span className="fw-scope-btn-label">{t("fw.scope.global")}</span>
            </button>
          </div>
        )}
      </div>

      <div className="fw-source-switch ui-horizontal-tabs" role="tablist" aria-label={t("fw.recycle.sourceSwitch")}>
        <button
          type="button"
          role="tab"
          aria-selected={source === "files"}
          className={`fw-source-btn${source === "files" ? " is-active" : ""}`}
          onClick={() => onSource("files")}
        >
          <FolderOpen size={12} aria-hidden="true" />
          {t("fw.recycle.sourceFiles")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={source === "recycle"}
          className={`fw-source-btn${source === "recycle" ? " is-active" : ""}`}
          onClick={() => onSource("recycle")}
        >
          <Trash2 size={12} aria-hidden="true" />
          {t("fw.recycle.sourceRecycle")}
        </button>
      </div>
      {children}
    </header>
  );
}
