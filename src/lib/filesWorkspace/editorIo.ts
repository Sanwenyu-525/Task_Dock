import { invokeCommand } from "../errors";

export type EditorFileKind = "text" | "docx";

/** 完整原始字节；不得使用会截断或有损解码的预览 API 保存文件。 */
export interface EditorFileRead {
  path: string;
  kind: EditorFileKind;
  size: number;
  base64: string;
  revision: string;
  readonly: boolean;
}

export interface EditorFileSaveInput {
  path: string;
  base64: string;
  expectedRevision: string;
}

export interface EditorFileSaved {
  path: string;
  size: number;
  /** null = 字节已保存，但版本复核未完成；重新读取前禁止再次保存。 */
  revision: string | null;
  /** 替换已完成但旧文件恢复副本未能清理；由界面如实展示。 */
  backupPath?: string;
}

export function readEditorFile(path: string): Promise<EditorFileRead> {
  return invokeCommand<EditorFileRead>("fs_editor_read", { path });
}

/** CONFLICT 表示原文件已变化；调用者须重新打开，不得自动重试覆盖。 */
export function saveEditorFile(input: EditorFileSaveInput): Promise<EditorFileSaved> {
  return invokeCommand<EditorFileSaved>("fs_editor_save", { ...input });
}
