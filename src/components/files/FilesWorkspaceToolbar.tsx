import type { KeyboardEvent, ReactNode } from "react";
import { FolderOpen, FolderTree, Globe, Trash2 } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { revealWithinScroller } from "../../lib/revealInScroller";
import { isNavKey, nextNavIndex } from "../ui/sectionNavKeyboard";

interface Props {
  source: "files" | "recycle";
  project: { name: string; rootPath?: string | null } | null;
  projectScoped: boolean;
  onScope: (scope: "project" | "global") => void;
  onSource: (source: "files" | "recycle") => void;
  children?: ReactNode;
}

// 两条轨道保持现有外观和宿主回调，只复用公共横向导航的键盘索引规则。
function moveToolbarTab(event: KeyboardEvent<HTMLDivElement>) {
  if (!isNavKey(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)')];
  const next = tabs[nextNavIndex(event.key, tabs.indexOf(document.activeElement as HTMLButtonElement), tabs.length)];
  if (!next) return;
  event.preventDefault();
  next.focus({ preventScroll: true });
  revealWithinScroller(event.currentTarget, next);
  if (next.getAttribute("aria-selected") !== "true") next.click();
}

/** 文件工作区的生产工具栏。业务动作由宿主作为子节点传入。 */
export default function FilesWorkspaceToolbar({ source, project, projectScoped, onScope, onSource, children }: Props) {
  const { t } = useLocale();
  const projectActive = projectScoped && !!project;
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
            onKeyDown={moveToolbarTab}
          >
            <button
              type="button"
              role="tab"
              aria-selected={projectActive}
              tabIndex={projectActive ? 0 : -1}
              className={`fw-source-btn fw-scope-btn${projectActive ? " is-active" : ""}`}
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
              aria-selected={!projectActive}
              tabIndex={projectActive ? -1 : 0}
              className={`fw-source-btn fw-scope-btn${projectActive ? "" : " is-active"}`}
              data-tip={t("fw.scope.globalHint")}
              onClick={() => onScope("global")}
            >
              <Globe size={12} aria-hidden="true" />
              <span className="fw-scope-btn-label">{t("fw.scope.global")}</span>
            </button>
          </div>
        )}
      </div>

      <div className="fw-source-switch ui-horizontal-tabs" role="tablist" aria-label={t("fw.recycle.sourceSwitch")}
        onKeyDown={moveToolbarTab}>
        <button
          type="button"
          role="tab"
          aria-selected={source === "files"}
          tabIndex={source === "files" ? 0 : -1}
          className={`fw-source-btn${source === "files" ? " is-active" : ""}`}
          onClick={() => onSource("files")}
        >
          <span className="ui-horizontal-tab-label">
            <FolderOpen size={12} aria-hidden="true" />
            {t("fw.recycle.sourceFiles")}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={source === "recycle"}
          tabIndex={source === "recycle" ? 0 : -1}
          className={`fw-source-btn${source === "recycle" ? " is-active" : ""}`}
          onClick={() => onSource("recycle")}
        >
          <span className="ui-horizontal-tab-label">
            <Trash2 size={12} aria-hidden="true" />
            {t("fw.recycle.sourceRecycle")}
          </span>
        </button>
      </div>
      {children}
    </header>
  );
}
