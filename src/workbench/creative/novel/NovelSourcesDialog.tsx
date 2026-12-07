//! 小说「外部资料」对话框（Phase 1）。
//!
//! 只做本机 TXT/Markdown：来源目录登记 → 有界扫描 → 切分预览 → 导入计划 → 应用。
//! 归档项目仍可浏览与预览，但扫描/导入/冲突解决按钮全部禁用；所有写操作由后端
//! 再次按 `kind=novel + status=active` 门禁，前端禁用不是唯一防线。

import { ArrowRight, CheckCircle2, Loader2, ShieldAlert } from "lucide-react";
import { useRef } from "react";

import { ConfirmDialog, Dialog } from "../../../components/ui";
import { NovelImportPlanDialog } from "./NovelImportPlanDialog";
import { NovelSourcePreview } from "./NovelSourcePreview";
import { NovelSourcesConflicts } from "./NovelSourcesConflicts";
import { NovelSourcesFileList } from "./NovelSourcesFileList";
import { NovelSourcesToolbar } from "./NovelSourcesToolbar";
import { useNovelSources, type NoticeTone } from "./useNovelSources";
import "./novelSources.css";
import "./novelSourcesPanels.css";

export interface NovelSourcesDialogProps {
  open: boolean;
  projectId: string;
  archived: boolean;
  onClose: () => void;
  onNotice: (tone: NoticeTone, message: string) => void;
  /** 导入/冲突采用来源后，父级重读章节目录与当前正文。 */
  onImported?: () => void;
}

export function NovelSourcesDialog({
  open,
  projectId,
  archived,
  onClose,
  onNotice,
  onImported,
}: NovelSourcesDialogProps) {
  const c = useNovelSources({ open, projectId, archived, onNotice, onImported });
  const conflictsRef = useRef<HTMLElement>(null);
  const previewFileId = c.preview?.file.id ?? null;
  const previewSelected = Boolean(previewFileId && c.selectedFileIds.has(previewFileId));
  const previewSectionKeys = c.preview?.sections.map((section) => section.key) ?? [];
  const excludedSectionCount = previewSectionKeys.filter(
    (key) => !c.sectionSelection.isSelected(previewFileId ?? "", key),
  ).length;

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title="外部资料"
        size="lg"
        panelClassName="novel-sources-dialog"
        footer={
          <div className="novel-sources-foot">
            <span className="novel-sources-foot-meta">
              {c.conflictTotal > 0 ? (
                <button type="button" className="ws-btn ws-btn-quiet" onClick={() => {
                  conflictsRef.current?.scrollIntoView({ block: "nearest" });
                  conflictsRef.current?.focus({ preventScroll: true });
                }}>
                  <ShieldAlert size={12} aria-hidden="true" /> 查看 {c.conflictTotal} 个未处理冲突
                </button>
              ) : (
                <>
                  <CheckCircle2 size={12} aria-hidden="true" /> 无未处理冲突
                </>
              )}
            </span>
            <span className="novel-sources-foot-actions">
              <button type="button" className="ws-btn ws-btn-quiet" onClick={onClose}>
                关闭
              </button>
              <button
                type="button"
                className="ws-btn ws-btn-primary"
                disabled={!c.canImport || c.planBusy}
                onClick={() => void c.buildPlan()}
              >
                {c.planBusy ? <Loader2 size={12} className="ws-spin" /> : <ArrowRight size={12} />}
                预览导入（{c.selectedFiles.length}）
              </button>
            </span>
          </div>
        }
      >
        <div className="novel-sources-shell">
          <NovelSourcesToolbar
            roots={c.roots}
            activeRoot={c.activeRoot}
            activeRootId={c.activeRootId}
            archived={archived}
            addBusy={c.addBusy}
            scanning={c.scanning}
            scanBusy={c.scanBusy}
            scan={c.scan}
            error={c.error}
            onSelectRoot={c.setActiveRootId}
            onAddRoot={() => void c.addRoot()}
            onStartScan={() => void c.startScan()}
            onCancelScan={() => void c.cancelScan()}
            onRequestDelete={c.setRootToDelete}
            onClearError={() => c.setError(null)}
          />

          <div className="novel-sources-main">
            <NovelSourcesFileList
              files={c.files}
              total={c.fileTotal}
              loading={c.loadingFiles}
              fileQuery={c.fileQuery}
              onFileQuery={c.setFileQuery}
              statusFilter={c.statusFilter}
              onStatusFilter={c.setStatusFilter}
              selectedFileIds={c.selectedFileIds}
              previewFileId={c.preview?.file.id ?? null}
              archived={archived}
              hasRoot={Boolean(c.activeRoot)}
              onToggleFile={c.toggleFile}
              onPreview={(file) => void c.openPreview(file)}
            />
            <NovelSourcePreview
              preview={c.preview}
              busy={c.previewBusy}
              fileSelected={previewSelected}
              archived={archived}
              excludedCount={excludedSectionCount}
              isSectionSelected={(key) =>
                c.sectionSelection.isSelected(previewFileId ?? "", key)
              }
              onToggleSection={(key) => {
                if (!previewFileId) return;
                c.sectionSelection.toggle(previewFileId, key, previewSectionKeys);
              }}
            />
          </div>

          <NovelSourcesConflicts
            projectId={projectId}
            sectionRef={conflictsRef}
            conflicts={c.conflicts}
            total={c.conflictTotal}
            archived={archived}
            resolvingId={c.resolveBusy}
            onRefresh={() => void c.reloadConflicts()}
            onResolve={(conflict, resolution) => void c.resolveConflict(conflict, resolution)}
          />
        </div>
      </Dialog>

      <NovelImportPlanDialog
        plan={c.plan}
        busy={c.applyBusy}
        error={c.error}
        onClose={c.closePlan}
        onApply={() => void c.applyPlan()}
      />

      <ConfirmDialog
        open={Boolean(c.rootToDelete)}
        title="解除来源目录？"
        detail="只删除本机目录登记、扫描记录与文件分节缓存；已导入章节和来源溯源保留。再次扫描前无法继续导入该目录。"
        confirmLabel="解除登记"
        cancelLabel="取消"
        danger
        onConfirm={() => void c.deleteRoot()}
        onCancel={() => c.setRootToDelete(null)}
      />
    </>
  );
}
