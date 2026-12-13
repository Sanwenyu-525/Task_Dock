import type { ComponentProps, ReactNode, RefObject } from "react";
import type { FsStat } from "../../../lib/bridge";
import FileEditorDialog, { type FileEditorRequest } from "../editor/FileEditorDialog";
import FileArchiveDialog from "../FileArchiveDialog";
import PaneCreateDialog from "./PaneCreateDialog";
import PaneDeleteConfirm from "./PaneDeleteConfirm";
import PanePropsDialog from "./PanePropsDialog";
import PaneSelectionDialog from "./PaneSelectionDialog";
import type { PendingOp } from "./paneTypes";
import type { usePaneFileDelete } from "./usePaneFileDelete";

type DoDelete = ReturnType<typeof usePaneFileDelete>["doDelete"];
type SelectionSummary = ComponentProps<typeof PaneSelectionDialog>["summary"];

type PaneDialogsProps = {
  /** 文本/文档编辑器请求；null 表示未打开。 */
  editorRequest: FileEditorRequest | null;
  onCloseEditor: () => void;
  onEditorSaved: (path: string) => void;
  archiveDialog: ComponentProps<typeof FileArchiveDialog>;
  dialog: PendingOp | null;
  dialogInput: string;
  dialogError: string | null;
  dialogBusy: boolean;
  dialogNameRef: RefObject<HTMLInputElement | null>;
  onDialogInput: (value: string) => void;
  onDialogSubmit: () => void;
  onDialogClose: () => void;
  deleteScope: string;
  doDelete: DoDelete;
  setDialog: (value: PendingOp | null) => void;
  closePaneDialog: ReactNode;
  propsData: FsStat | null;
  onCloseProps: () => void;
  pageActive: boolean;
  selectionInfoOpen: boolean;
  selectionSummary: SelectionSummary;
  onCloseSelectionInfo: () => void;
};

/**
 * 窗格挂载的全部弹出层：编辑器、归档、新建/重命名、删除确认、关闭提示、属性、多选摘要。
 *
 * 只负责渲染与关闭回传；命名/删除的真实执行仍由父级 hook 持有，避免两处状态源。
 */
export default function PaneDialogs({
  editorRequest,
  onCloseEditor,
  onEditorSaved,
  archiveDialog,
  dialog,
  dialogInput,
  dialogError,
  dialogBusy,
  dialogNameRef,
  onDialogInput,
  onDialogSubmit,
  onDialogClose,
  deleteScope,
  doDelete,
  setDialog,
  closePaneDialog,
  propsData,
  onCloseProps,
  pageActive,
  selectionInfoOpen,
  selectionSummary,
  onCloseSelectionInfo,
}: PaneDialogsProps) {
  return (
    <>
      {editorRequest && (
        <FileEditorDialog
          request={editorRequest}
          onClose={onCloseEditor}
          onSaved={onEditorSaved}
        />
      )}

      <FileArchiveDialog {...archiveDialog} />

      {/* 新建 / 重命名对话框 */}
      <PaneCreateDialog
        dialog={dialog}
        input={dialogInput}
        error={dialogError}
        busy={dialogBusy}
        nameRef={dialogNameRef}
        onInput={onDialogInput}
        onSubmit={onDialogSubmit}
        onClose={onDialogClose}
      />

      {/* 删除确认（回收站 / Shift 或菜单永久删除独立确认） */}
      <PaneDeleteConfirm
        dialog={dialog}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          const paths = [...(dialog?.paths ?? [])];
          const permanent = dialog?.permanent === true;
          setDialog(null);
          if (!paths.length || dialog?.deleteScope !== deleteScope) return;
          const result = doDelete(paths, permanent);
          dialog.deletePreview?.onJobStarted(result);
        }}
      />

      {closePaneDialog}

      {/* 属性 */}
      <PanePropsDialog
        open={propsData !== null}
        propsData={propsData}
        pageActive={pageActive}
        onClose={onCloseProps}
      />

      {/* 多选摘要：数量、总大小、文件/文件夹与类型分布；不逐项读取磁盘。 */}
      <PaneSelectionDialog
        open={selectionInfoOpen}
        summary={selectionSummary}
        onClose={onCloseSelectionInfo}
      />
    </>
  );
}
