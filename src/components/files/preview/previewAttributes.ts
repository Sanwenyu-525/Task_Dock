//! 文件属性码 → 文案键：只映射已知属性，未知码由调用方原样展示。

import type { MessageKey } from "../../../locales/zh-CN";

const ATTRIBUTE_LABELS = {  readonly: "fw.props.attr.readonly",
  hidden: "fw.props.attr.hidden",
  system: "fw.props.attr.system",
  directory: "fw.props.attr.directory",
  archive: "fw.props.attr.archive",
  reparse: "fw.props.attr.reparse",
  compressed: "fw.props.attr.compressed",
  encrypted: "fw.props.attr.encrypted",
  offline: "fw.props.attr.offline",
  sparse: "fw.props.attr.sparse",
  temporary: "fw.props.attr.temporary",
  normal: "fw.props.attr.normal",
} as const;

type AttributeCode = keyof typeof ATTRIBUTE_LABELS;

export function attributeLabel(code: string): MessageKey | null {
  if (code in ATTRIBUTE_LABELS) return ATTRIBUTE_LABELS[code as AttributeCode];
  return null;
}
