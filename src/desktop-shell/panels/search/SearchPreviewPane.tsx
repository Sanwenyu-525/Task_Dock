//! 独立搜索面板右侧预览栏：按高亮项类型展示图标 / 名称 / 来源或文件 / 内容 / 操作详情。

import ShellAppIcon from "../../ShellAppIcon";
import ShellIcon from "../../shellIcons";
import { searchCategoryLabel } from "../../startMenuSearchModel";
import { formatBytes } from "../../../lib/format";
import type { SearchRow } from "../../searchPanelModel";
import { actionDesc, actionIcon, actionLabel, formatFileTime, ZONE_LABELS } from "./searchLabels";
import type { TFn } from "./searchLabels";

interface PreviewPaneProps {
  row: SearchRow | undefined;
  t: TFn;
}

export function SearchPreviewPane({ row, t }: PreviewPaneProps) {
  if (!row) {
    return <div className="ds-sp-preview-empty">{t("desktopShell.searchPreviewEmpty")}</div>;
  }
  if (row.kind === "app") {
    const app = row.app;
    return (
      <div className="ds-sp-preview">
        <ShellAppIcon
          targetId={app.target_id}
          exePath={app.exe_path}
          appKey={app.app_user_model_id || app.app_key}
          name={app.display_name}
          size={44}
        />
        <h5>{app.display_name}</h5>
        <p>{app.category || t("desktopShell.installedTag")}</p>
        <div className="ds-sp-preview-meta">
          {app.running ? t("desktopShell.appRunning") : t("desktopShell.appNotRunning")}
        </div>
      </div>
    );
  }
  if (row.kind === "file") {
    const file = row.file;
    return (
      <div className="ds-sp-preview">
        <span className="ds-sp-preview-ic"><ShellIcon name={file.is_dir ? "folder" : "disk"} size={24} /></span>
        <h5>{file.name}</h5>
        <p>{file.path}</p>
        <div className="ds-sp-preview-meta">
          <div>{t("desktopShell.searchFileZone")}: {t(ZONE_LABELS[file.zone])}</div>
          <div>{t("desktopShell.searchFileType")}: {file.ext || t("desktopShell.searchFolderType")}</div>
          {file.size > 0 ? <div>{t("desktopShell.searchFileSize")}: {formatBytes(file.size)}</div> : null}
          {formatFileTime(file.modified_ms) ? (
            <div>{t("desktopShell.searchFileModified")}: {formatFileTime(file.modified_ms)}</div>
          ) : null}
        </div>
      </div>
    );
  }
  if (row.kind === "content") {
    const item = row.item;
    return (
      <div className="ds-sp-preview">
        <span className="ds-sp-preview-type">{searchCategoryLabel(row.category)}</span>
        <h5>{item.title}</h5>
        <p>{item.subtitle || item.snippet || item.kind}</p>
      </div>
    );
  }
  if (row.kind === "web") {
    return (
      <div className="ds-sp-preview">
        <span className="ds-sp-preview-ic"><ShellIcon name="search" size={24} /></span>
        <h5>{t("desktopShell.searchPreviewWebTitle")}</h5>
        <p>{t("desktopShell.searchPreviewWebDesc", { query: row.query })}</p>
        <div className="ds-sp-preview-meta">
          <div>{row.url}</div>
        </div>
      </div>
    );
  }
  const def = row.action;
  return (
    <div className="ds-sp-preview">
      <span className="ds-sp-preview-ic"><ShellIcon name={actionIcon(def)} size={24} /></span>
      <h5>{actionLabel(def, t)}</h5>
      <p>{actionDesc(def, t)}</p>
    </div>
  );
}
