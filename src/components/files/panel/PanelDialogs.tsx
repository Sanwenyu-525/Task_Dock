//! 面板层五个轻量对话框：保存模板、全目录加载进度、应用模板、关闭他人容量不足、传输目标选择。
//! 只做展示与转发；动作编排与上下文令牌仍由主组件与 hook 持有。

import { Copy, Move } from "lucide-react";
import { Dialog } from "../../ui/Dialog";
import type { useLocale } from "../../../hooks/useLocale";
import { samePath } from "../../../lib/filesWorkspace/pathUtils";
import type { TransferTarget } from "../../../lib/filesWorkspace/transfer";
import type { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import type { RequestTransfer, TransferPickerState } from "./panelTransferTypes";

export type SelectAllProgress = { path: string; loaded: number; pages: number; cancelling: boolean };

type MutableRef<T> = { current: T };

export interface PanelDialogsProps {
  t: ReturnType<typeof useLocale>["t"];
  store: typeof useFilesWorkspaceStore;
  showToast: (message: string, options?: { kind?: "info" | "success" | "warning" | "error" }) => void;
  saveTemplateOpen: boolean;
  setSaveTemplateOpen: (value: boolean) => void;
  templateName: string;
  setTemplateName: (value: string) => void;
  submitSaveTemplate: () => Promise<void>;
  selectAllProgress: SelectAllProgress | null;
  setSelectAllProgress: React.Dispatch<React.SetStateAction<SelectAllProgress | null>>;
  selectAllAbortRef: MutableRef<AbortController | null>;
  templatePending: { id: string; name: string } | null;
  setTemplatePending: (value: { id: string; name: string } | null) => void;
  saveThenApplyTemplate: () => Promise<void>;
  applyCustomTemplate: (id: string) => Promise<void>;
  closeOthersBlocked: number | null;
  setCloseOthersBlocked: (value: number | null) => void;
  activePaneId: string;
  transferPicker: TransferPickerState | null;
  setTransferPicker: (value: TransferPickerState | null) => void;
  paneTargets: TransferTarget[];
  fileActionContextEpoch: MutableRef<number>;
  lastTransferTargetRef: MutableRef<string | null>;
  requestTransfer: RequestTransfer;
}

export function PanelDialogs({
  t,
  store,
  showToast,
  saveTemplateOpen,
  setSaveTemplateOpen,
  templateName,
  setTemplateName,
  submitSaveTemplate,
  selectAllProgress,
  setSelectAllProgress,
  selectAllAbortRef,
  templatePending,
  setTemplatePending,
  saveThenApplyTemplate,
  applyCustomTemplate,
  closeOthersBlocked,
  setCloseOthersBlocked,
  activePaneId,
  transferPicker,
  setTransferPicker,
  paneTargets,
  fileActionContextEpoch,
  lastTransferTargetRef,
  requestTransfer,
}: PanelDialogsProps) {
  return (
    <>
    {/* 保存模板 */}
    <Dialog
      open={saveTemplateOpen}
      onClose={() => setSaveTemplateOpen(false)}
      title={t("fw.template.saveTitle")}
      size="sm"
      ariaLabel={t("fw.template.saveTitle")}
      footer={
        <>
          <button type="button" className="btn primary" disabled={!templateName.trim()} onClick={() => void submitSaveTemplate()}>
            {t("common.confirm")}
          </button>
          <button type="button" className="btn" onClick={() => setSaveTemplateOpen(false)}>
            {t("common.cancel")}
          </button>
        </>
      }
    >
      <label className="fw-dialog-field">
        <span>{t("fw.template.name")}</span>
        <input
          className="ws-input"
          value={templateName}
          autoFocus
          placeholder={t("fw.template.namePlaceholder")}
          onChange={(e) => setTemplateName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submitSaveTemplate();
          }}
        />
      </label>
      <p className="fw-template-hint">{t("fw.template.saveHint")}</p>
    </Dialog>

    {/* Ctrl+A 全目录加载：不伪造百分比，只显示真实已加载量，可在页边界取消 */}
    <Dialog
      open={selectAllProgress !== null}
      onClose={() => {
        selectAllAbortRef.current?.abort();
        setSelectAllProgress((prev) => (prev ? { ...prev, cancelling: true } : prev));
      }}
      title={t("fw.selectAll.title")}
      size="sm"
      dismissOnScrim={false}
      footer={
        <button
          type="button"
          className="btn"
          disabled={selectAllProgress?.cancelling}
          onClick={() => {
            selectAllAbortRef.current?.abort();
            setSelectAllProgress((prev) => (prev ? { ...prev, cancelling: true } : prev));
          }}
        >
          {selectAllProgress?.cancelling ? t("fw.selectAll.cancelling") : t("fw.selectAll.cancel")}
        </button>
      }
    >
      <div className="fw-select-all-progress" role="status" aria-live="polite">
        <p className="fw-select-all-path" data-tip={selectAllProgress?.path ?? ""}>
          {selectAllProgress?.path}
        </p>
        <p>
          {t("fw.selectAll.loaded", {
            count: selectAllProgress?.loaded ?? 0,
            pages: selectAllProgress?.pages ?? 0,
          })}
        </p>
        <div className="fw-select-all-spinner" aria-hidden="true">
          <span />
        </div>
        <p className="fw-select-all-hint">{t("fw.selectAll.hint")}</p>
      </div>
    </Dialog>

    {/* 应用工作区模板：明确说明会替换当前工作现场，并允许先保存当前状态 */}
    <Dialog
      open={templatePending !== null}
      onClose={() => setTemplatePending(null)}
      title={t("fw.template.applyTitle", { name: templatePending?.name ?? "" })}
      size="sm"
      ariaLabel={t("fw.template.applyTitle", { name: templatePending?.name ?? "" })}
      footer={
        <>
          <button type="button" className="btn" onClick={() => void saveThenApplyTemplate()}>
            {t("fw.template.saveThenApply")}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              if (templatePending) void applyCustomTemplate(templatePending.id);
            }}
          >
            {t("fw.template.applyConfirm")}
          </button>
          <button type="button" className="btn" onClick={() => setTemplatePending(null)}>
            {t("common.cancel")}
          </button>
        </>
      }
    >
      <p>{t("fw.template.applyBody")}</p>
      <p className="fw-template-hint">{t("fw.template.applyUndoHint")}</p>
    </Dialog>

    {/* 关闭其他区域容量不足：明确选择收纳或取消（不得静默丢弃） */}
    <Dialog
      open={closeOthersBlocked !== null}
      onClose={() => setCloseOthersBlocked(null)}
      title={t("fw.dialog.closeOthersBlockedTitle")}
      size="sm"
      ariaLabel={t("fw.dialog.closeOthersBlockedTitle")}
      footer={
        <>
          <button type="button" className="btn" onClick={() => setCloseOthersBlocked(null)}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              const result = store.getState().closeOtherPanes(activePaneId, { mode: "stash" });
              setCloseOthersBlocked(null);
              if (result.status === "closed") {
                showToast(t("fw.pane.closeStashed", { count: result.stashedTabs }), { kind: "info" });
              } else {
                showToast(t("fw.pane.closeFailed"), { kind: "error" });
              }
            }}
          >
            {t("fw.dialog.closePaneStash", { count: closeOthersBlocked ?? 0 })}
          </button>
        </>
      }
    >
      <p>{t("fw.dialog.closeOthersBlockedBody", { count: closeOthersBlocked ?? 0 })}</p>
    </Dialog>

    {/* 传输目标选择器：列出已打开窗格（名称/目录/是否活动），单窗格不显示入口 */}
    <Dialog
      open={transferPicker !== null}
      onClose={() => setTransferPicker(null)}
      title={
        transferPicker?.effect === "move"
          ? t("fw.quick.pickerMoveTitle")
          : t("fw.quick.pickerCopyTitle")
      }
      size="md"
      ariaLabel={t("fw.quick.pickerAria")}
      footer={
        <button type="button" className="btn" onClick={() => setTransferPicker(null)}>
          {t("common.cancel")}
        </button>
      }
    >
      {transferPicker && (
        <>
          <p className="fw-transfer-summary">
            {transferPicker.effect === "move"
              ? t("fw.quick.moveSummary", { count: transferPicker.paths.length })
              : t("fw.quick.copySummary", { count: transferPicker.paths.length })}
          </p>
          <div className="fw-transfer-targets">
            {paneTargets
              .filter((target) => target.paneId !== transferPicker.sourcePaneId)
              .map((target) => (
                <button
                  key={target.paneId}
                  type="button"
                  className={`fw-transfer-target${target.active ? " is-active" : ""}`}
                  onClick={() => {
                    const pending = transferPicker;
                    setTransferPicker(null);
                    const isCurrent = () => {
                      const pane = store.getState().panes[target.paneId];
                      const tab = pane?.tabs.find((item) => item.tabId === pane.activeTabId);
                      return fileActionContextEpoch.current === pending.epoch &&
                        Boolean(tab && samePath(tab.path, target.dir));
                    };
                    if (!isCurrent()) {
                      showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
                      return;
                    }
                    lastTransferTargetRef.current = target.paneId;
                    void requestTransfer(pending.paths, target.dir, pending.effect, undefined, isCurrent);
                  }}
                >
                  <span className="fw-transfer-target-icon" aria-hidden="true">
                    {transferPicker.effect === "move" ? <Move size={16} /> : <Copy size={16} />}
                  </span>
                  <span className="fw-transfer-target-main">
                    <span className="fw-transfer-target-name">
                      {target.label}
                      {target.active && <span className="fw-transfer-active">{t("fw.quick.activePane")}</span>}
                    </span>
                    <span className="fw-transfer-target-path" title={target.dir}>
                      {target.dir}
                    </span>
                  </span>
                </button>
              ))}
          </div>
        </>
      )}
    </Dialog>
    </>
  );
}
