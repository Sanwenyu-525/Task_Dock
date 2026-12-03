//! 预览详情的只读检查器：展示真实字段，但不挂载 ShelfDetail 的任务/项目/OCR IPC。
//!
//! 仅由预览依赖装配引用；生产详情走 `ShelfDependencies.detail.render` 的 ShelfDetail。

import { X } from "lucide-react";

import type { ShelfItem, ShelfKind } from "../../../../lib/contracts/models";
import { clipboardTime, formatBytes } from "../../../../lib/clipboardUi";

const KIND_LABELS: Record<ShelfKind, string> = {
  file: "文件",
  image: "图片",
  folder: "文件夹",
  link: "链接",
  text: "文本",
};

function sourceLabel(kind: string): string {
  switch (kind) {
    case "drag":
      return "拖入";
    case "picker":
      return "插入";
    case "clipboard":
      return "剪贴板";
    case "url":
      return "链接";
    default:
      return "手动";
  }
}

export default function ShelfPreviewDetail({
  item,
  onClose,
  onEvent,
}: {
  item: ShelfItem;
  onClose: () => void;
  onEvent: (message: string) => void;
}) {
  const rows = [
    ["类型", KIND_LABELS[item.kind] ?? item.kind],
    ["名称", item.display_name],
    ["来源", sourceLabel(item.source_kind)],
    [
      "存储模式",
      item.storage_mode === "managed"
        ? "托管副本"
        : item.storage_mode === "link"
          ? "链接"
          : "原文件引用",
    ],
    ["大小", formatBytes(item.byte_size)],
    ["路径", item.original_path ?? item.managed_path ?? item.content ?? "—"],
    ["分组", item.group_id ?? "未分组"],
    ["存在状态", item.exists_state],
    ["添加时间", clipboardTime(item.created_at)],
    ["备注", item.note || "—"],
  ];
  return (
    <div className="shelf-detail-preview" data-preview-detail>
      <div className="shelf-detail-preview-head">
        <strong>预览详情</strong>
        <button type="button" className="icon-btn sm" aria-label="关闭预览详情" onClick={onClose}>
          <X size={12} aria-hidden="true" />
        </button>
      </div>
      <p className="cl-muted">
        预览只展示内存字段；打开、定位、OCR、任务/项目关联均不会调用真实 IPC。
      </p>
      <dl className="shelf-detail-preview-facts">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="shelf-detail-preview-actions">
        <button
          type="button"
          className="btn sm"
          onClick={() => onEvent(`打开 ${item.display_name}（预览模式不调用系统程序）`)}
        >
          打开（演示）
        </button>
        <button
          type="button"
          className="btn sm"
          onClick={() => onEvent(`定位 ${item.display_name}（预览模式不打开资源管理器）`)}
        >
          定位（演示）
        </button>
      </div>
    </div>
  );
}
