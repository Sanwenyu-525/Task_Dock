//! 小说「外部资料」对话框（Phase 1）。
//!
//! 只做本机 TXT/Markdown：来源目录登记 → 有界扫描 → 切分预览 → 导入计划 → 应用。
//! 归档项目仍可浏览与预览，但扫描/导入/冲突解决按钮全部禁用；所有写操作由后端
//! 再次按 `kind=novel + status=active` 门禁，前端禁用不是唯一防线。

import { ArrowRight, CheckCircle2, Search, ShieldAlert } from "lucide-react";
import Spinner from "../../../components/ui/Spinner";
import { useId, useRef } from "react";

import { ConfirmDialog, Dialog, Select, type SelectOption } from "../../../components/ui";
import type { NovelImportMode, NovelVolume } from "../../../lib/bridge";
import { NovelImportPlanDialog } from "./NovelImportPlanDialog";
import { NovelSourcePreview } from "./NovelSourcePreview";
import { NovelSourcesConflicts } from "./NovelSourcesConflicts";
import { NovelSourcesFileList } from "./NovelSourcesFileList";
import { NovelSourcesToolbar } from "./NovelSourcesToolbar";
import { useNovelSources, type NoticeTone } from "./useNovelSources";
import "./novelSources.css";
import "./novelSourcesPanels.css";

const IMPORT_MODES: SelectOption<NovelImportMode>[] = [
  { value: "new_chapters", label: "按正文分节建章" },
  { value: "chapter_files", label: "按文件名建章", hint: "每个文件一章，保留全文" },
];

export interface NovelSourcesDialogProps {
  open: boolean;
  projectId: string;
  volumes: ReadonlyArray<Pick<NovelVolume, "id" | "title">>;
  archived: boolean;
  onClose: () => void;
  onNotice: (tone: NoticeTone, message: string) => void;
  /** 导入/冲突采用来源后，父级重读章节目录与当前正文。 */
  onImported?: () => void;
  onSearchExternal?: () => void;
}

export function NovelSourcesDialog({
  open,
  projectId,
  volumes,
  archived,
  onClose,
  onNotice,
  onImported,
  onSearchExternal,
}: NovelSourcesDialogProps) {
  const c = useNovelSources({ open, projectId, archived, onNotice, onImported });
  const conflictsRef = useRef<HTMLElement>(null);
  const fieldId = useId();
  const targetOptions = [{ value: "", label: "未分卷" }, ...volumes.map(({ id, title }) => ({ value: id, label: title }))];
  const planVolume = volumes.find((volume) => volume.id === c.plan?.targetVolumeId);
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
              {onSearchExternal && (
                <button type="button" className="ws-btn ws-btn-quiet" onClick={onSearchExternal}>
                  <Search size={14} aria-hidden="true" /> 搜索原件
                </button>
              )}
              <button type="button" className="ws-btn ws-btn-quiet" onClick={onClose}>
                关闭
              </button>
              <button
                type="button"
                className="ws-btn ws-btn-primary"
                disabled={!c.canImport || c.planBusy}
                onClick={() => void c.buildPlan()}
              >
                {c.planBusy ? <Spinner size={12} /> : <ArrowRight size={12} />}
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
            onVerify={() => void c.startScan("verify")}
            onCancelScan={() => void c.cancelScan()}
            onRequestDelete={c.setRootToDelete}
            onClearError={() => c.setError(null)}
          />

          <div className="novel-sources-toolbar">
            <label className="novel-sources-root-select" htmlFor={`${fieldId}-mode`}>
              <span className="novel-sources-label">建章方式</span>
              <Select id={`${fieldId}-mode`} ariaLabel="建章方式" block size="sm"
                value={c.importMode} options={IMPORT_MODES} onChange={c.setImportMode}
                disabled={archived || c.planBusy || c.applyBusy} />
            </label>
            <label className="novel-sources-root-select" htmlFor={`${fieldId}-volume`}>
              <span className="novel-sources-label">目标卷</span>
              <Select id={`${fieldId}-volume`} ariaLabel="目标卷" block size="sm"
                value={c.targetVolumeId} options={targetOptions} onChange={c.setTargetVolumeId}
                disabled={archived || c.planBusy || c.applyBusy} />
            </label>
          </div>

          <div className="novel-sources-main">
            <NovelSourcesFileList
              files={c.files}
              total={c.fileTotal}
              importMode={c.importMode}
              selectableCount={c.selectableFiles.length}
              selectedCount={c.selectableFiles.filter(file => c.selectedFileIds.has(file.id)).length}
              selectedTotal={c.selectedFiles.length}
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
              onToggleAll={c.toggleAllFiles}
              onPreview={(file) => void c.openPreview(file)}
            />
            <NovelSourcePreview
              preview={c.preview}
              busy={c.previewBusy}
              fileSelected={previewSelected && c.importMode === "new_chapters"}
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
        targetVolumeTitle={c.plan?.targetVolumeId ? planVolume?.title ?? "目标卷已不可用" : "未分卷"}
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
