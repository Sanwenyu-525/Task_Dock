//! 检查器主体：挂起/未激活占位、多选与无选概要、目录概览，以及预览 / 详细信息双 Tab。
//!
//! 两个 TabPanel 始终存在，\`hidden\` 只隐藏非活动页；活动页之外不挂载重型内容，
//! 因此 ARIA 关系完整，又不会在后台留着播放器或 PDF Worker。

import { useLocale } from "../../../hooks/useLocale";
import { Eye, FolderOpen, Info } from "lucide-react";
import { formatModified, formatSize } from "../../../lib/filesWorkspace/fileMeta";
import { basename } from "../../../lib/filesWorkspace/pathUtils";
import type { FsStat } from "../../../lib/bridge";
import type { InspectorDirectoryOverview } from "../../../lib/filesWorkspace/previewLayout";
import type { FilePreviewTarget, PreviewSelectionSummary } from "../../../lib/filesWorkspace/previewSelection";
import { attributeLabel } from "./previewAttributes";
import FilePreviewContent from "./FilePreviewContent";
import {
  PANEL_DETAILS_ID,
  PANEL_PREVIEW_ID,
  TAB_DETAILS_ID,
  TAB_PREVIEW_ID,
} from "./previewPaneIds";

interface Props {
  suspended: boolean;
  inactive: boolean;
  hasContent: boolean;
  summary: PreviewSelectionSummary;
  directory?: InspectorDirectoryOverview;
  tab: "preview" | "details";
  target: FilePreviewTarget | null;
  statError: string | null;
  stat: FsStat | null;
  onRetryStat: () => void;
  /** 预览内容自身的错误提示，交给宿主的通知通道。 */
  onPreviewError: (message: string) => void;
}

export default function PreviewPaneBody(props: Props) {
  const { suspended, inactive, hasContent, summary, directory, tab, target, statError, stat, onRetryStat, onPreviewError } = props;
  const contentSuspended = suspended;
  const { t } = useLocale();
  const isDir = target?.entry.kind === "dir";

  const detailRows: Array<{ label: string; value: string; mono?: boolean }> = target
    ? [
        { label: t("fw.inspector.name"), value: target.name },
        { label: t("fw.inspector.path"), value: target.path, mono: true },
        {
          label: t("fw.inspector.type"),
          value: isDir ? t("fw.inspector.kindFolder") : t("fw.inspector.kindFile"),
        },
        { label: t("fw.inspector.size"), value: formatSize(stat?.size ?? target.size) },
        { label: t("fw.inspector.ext"), value: target.name.split(".").pop() ?? "—" },
        { label: t("fw.inspector.created"), value: formatModified(stat?.createdMs ?? null) },
        { label: t("fw.inspector.modified"), value: formatModified(stat?.modifiedMs ?? target.entry.modifiedMs) },
        { label: t("fw.inspector.accessed"), value: formatModified(stat?.accessedMs ?? null) },
        {
          label: t("fw.props.attributes"),
          value:
            stat?.attributes && stat.attributes.length > 0
              ? stat.attributes
                  .map((code) => {
                    const label = attributeLabel(code);
                    return label ? t(label) : code;
                  })
                  .join(" · ")
              : t("fw.props.attributesEmpty"),
        },
        {
          label: t("fw.inspector.flags"),
          value: stat
            ? `${stat.readonly ? t("fw.props.attr.readonly") : t("fw.inspector.notReadonly")} · ${
                stat.hidden ? t("fw.props.attr.hidden") : t("fw.inspector.notHidden")
              }`
            : t("fw.inspector.pending"),
        },
        ...(isDir
          ? [
              {
                label: t("fw.inspector.children"),
                value:
                  stat?.childCount === null || stat?.childCount === undefined
                    ? t("fw.inspector.pending")
                    : t("fw.inspector.childCount", {
                        count: stat.childCount,
                        truncated: stat.childTruncated ? t("fw.inspector.childTruncated") : "",
                      }),
              },
            ]
          : []),
      ]
    : [];


    if (contentSuspended) {
      return (
        <div className="fw-preview-pane-empty" role="status">
          <Eye size={20} aria-hidden="true" />
          <p>{inactive ? t("fw.inspector.inactive") : t("fw.inspector.suspended")}</p>
        </div>
      );
    }
    if (!hasContent) {
      if (summary.count > 1) {
        return (
          <div className="fw-preview-pane-empty" role="status">
            <Info size={20} aria-hidden="true" />
            <p className="fw-preview-pane-empty-title">{t("fw.inspector.multiTitle", { count: summary.count })}</p>
            <p>
              {summary.unknownSizeCount > 0 || summary.dirs > 0
                ? t("fw.inspector.multiBodyPartial", {
                    files: summary.files,
                    dirs: summary.dirs,
                    size: formatSize(summary.bytes),
                  })
                : t("fw.inspector.multiBody", {
                    files: summary.files,
                    dirs: summary.dirs,
                    size: formatSize(summary.bytes),
                  })}
            </p>
            {summary.unknownSizeCount > 0 && (
              <p className="fw-preview-pane-empty-hint">
                {t("fw.inspector.multiUnknown", { count: summary.unknownSizeCount })}
              </p>
            )}
            {summary.dirs > 0 && (
              <p className="fw-preview-pane-empty-hint">{t("fw.inspector.multiDirs")}</p>
            )}
            <p className="fw-preview-pane-empty-hint">{t("fw.inspector.multiHint")}</p>
          </div>
        );
      }
      if (summary.count === 1) {
        return (
          <div className="fw-preview-pane-empty" role="status">
            <Info size={20} aria-hidden="true" />
            <p>{t("fw.inspector.filteredOut")}</p>
          </div>
        );
      }
      if (directory) {
        const dirName = basename(directory.path) || directory.path;
        const status =
          directory.loading && directory.loadedCount === 0
            ? t("fw.inspector.dirLoading")
            : directory.loadedCount === 0
              ? directory.search || directory.filterActive
                ? t("fw.inspector.dirNoMatch")
                : t("fw.inspector.dirEmpty")
              : t("fw.inspector.dirHint");
        return (
          <div className="fw-preview-pane-empty fw-dir-overview" role="status">
            <div className="fw-dir-overview-head">
              <span className="fw-dir-overview-icon" aria-hidden="true">
                <FolderOpen size={20} strokeWidth={1.6} />
              </span>
              <div className="fw-dir-overview-title-group">
                <span className="fw-dir-overview-kicker">{t("fw.inspector.dirTitle")}</span>
                <span className="fw-dir-overview-title" title={directory.path}>
                  {dirName}
                </span>
                <span className="fw-dir-overview-path" title={directory.path}>
                  {directory.path}
                </span>
              </div>
            </div>
            <div className="fw-dir-overview-stats">
              <span>{t("fw.inspector.dirLoaded", { count: directory.loadedCount })}</span>
              <span aria-hidden="true">·</span>
              <span>
                {t("fw.inspector.dirBreakdown", {
                  files: directory.files,
                  dirs: directory.dirs,
                })}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {directory.viewMode === "grid"
                  ? t("fw.inspector.dirViewGrid")
                  : t("fw.inspector.dirViewList")}
              </span>
            </div>
            {directory.hasMore ? (
              <p className="fw-preview-pane-empty-hint">{t("fw.inspector.dirMore")}</p>
            ) : null}
            <p className="fw-dir-overview-hint">{status}</p>
          </div>
        );
      }
      return (
        <div className="fw-preview-pane-empty" role="status">
          <Eye size={20} aria-hidden="true" />
          <p>{t("fw.inspector.empty")}</p>
          <p className="fw-preview-pane-empty-hint">{t("fw.inspector.emptyHint")}</p>
        </div>
      );
    }
    /**
     * 两个 TabPanel 始终存在，`hidden` 只隐藏非活动页；活动页之外的重型内容不挂载，
     * 因此保留 ARIA 关系不会重新引入后台播放器 / PDF Worker。
     */
    return (
      <>
        <div
          className="fw-preview-pane-preview"
          id={PANEL_PREVIEW_ID}
          role="tabpanel"
          aria-labelledby={TAB_PREVIEW_ID}
          hidden={tab !== "preview"}
          style={tab === "preview" ? undefined : { display: "none" }}
        >
          {tab === "preview" ? (
            <FilePreviewContent
              target={target!}
              variant="panel"
              onNotice={(message) => {
                if (message) onPreviewError(message);
              }}
            />
          ) : null}
        </div>
        <div
          className="fw-preview-pane-details"
          id={PANEL_DETAILS_ID}
          role="tabpanel"
          aria-labelledby={TAB_DETAILS_ID}
          hidden={tab !== "details"}
          style={tab === "details" ? undefined : { display: "none" }}
        >
          {tab === "details" ? (
            <>
              {statError ? (
                <div className="fw-preview-pane-details-error" role="alert">
                  <p>{t("fw.inspector.statFailed", { error: statError })}</p>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={onRetryStat}
                  >
                    {t("common.retry")}
                  </button>
                </div>
              ) : null}
              <dl className="fw-preview-pane-detail-list">
                {detailRows.map((row) => (
                  <div key={row.label} className="fw-preview-pane-detail-row">
                    <dt>{row.label}</dt>
                    <dd className={row.mono ? "is-mono" : undefined} title={row.value}>
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
              {!stat && !statError ? <p className="fw-preview-pane-detail-note">{t("fw.inspector.statLoading")}</p> : null}
            </>
          ) : null}
        </div>
      </>
    );
}
