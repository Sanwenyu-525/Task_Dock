//! ClipboardItemCard 受控预览：演示条目与本地选中/预览状态；不读写剪贴板。

import { useState } from "react";

import ClipboardItemCard from "../../../clipboard/ClipboardItemCard";
import type { ClipboardItem } from "../../../../lib/bridge";
import type { PreviewAdapterProps } from "../types";
import "../../../clipboard/clipboard-page.css";

const BASE_ITEM: ClipboardItem = {
  id: "preview-item",
  kind: "text",
  text: "Task Dock 组件库 V3.1：真实业务组件预览，不写入系统剪贴板。",
  html: "",
  preview: "Task Dock 组件库 V3.1：真实业务组件预览",
  title: "组件库预览说明",
  title_source: "auto",
  byte_size: 96,
  source_app: "notepad.exe",
  source_title: "记事本",
  source_kind: "owner",
  image_width: null,
  image_height: null,
  file_paths: [],
  favorite: false,
  pinned: false,
  copy_count: 3,
  created_at: "2026-11-30T10:00:00Z",
  last_seen_at: "2026-11-30T10:00:00Z",
  has_image: false,
  has_thumb: false,
};

function itemFor(kind: string): ClipboardItem {
  if (kind === "files") {
    return {
      ...BASE_ITEM,
      id: "preview-files",
      kind: "files",
      text: "/TaskDockDemo/设计规范.pdf\n/TaskDockDemo/素材/封面.png",
      preview: "2 个文件",
      title: "2 个文件",
      file_paths: ["/TaskDockDemo/设计规范.pdf", "/TaskDockDemo/素材/封面.png"],
      byte_size: 2_480_000,
    };
  }
  if (kind === "image") {
    return {
      ...BASE_ITEM,
      id: "preview-image",
      kind: "image",
      text: "",
      preview: "设计稿截图.png",
      title: "设计稿截图.png",
      byte_size: 1_280_000,
      source_app: "snip.exe",
      source_title: "截图工具",
      image_width: 1440,
      image_height: 900,
      has_image: true,
      has_thumb: false,
    };
  }
  return BASE_ITEM;
}

export default function ClipboardItemCardAdapter({ props, log }: PreviewAdapterProps) {
  const [selected, setSelected] = useState(false);
  const [previewed, setPreviewed] = useState(true);
  const item = itemFor(String(props.kind ?? "text"));

  return (
    <div className="clip-grid cl-clipboard-preview-grid">
      <ClipboardItemCard
        item={item}
        selected={selected}
        previewed={previewed}
        linkMode={false}
        removing={false}
        pending={false}
        density="comfort"
        onSelect={() => {
          setSelected((value) => {
            const next = !value;
            log(next ? "演示操作：选中条目" : "演示操作：取消选中");
            return next;
          });
        }}
        onCopy={() => log("演示操作：复制文本（未写入系统剪贴板）")}
        onToggle={(flag) => log(`演示操作：切换 ${flag}`)}
        onDetail={() => log("演示操作：打开详情")}
        onPreview={() => {
          setPreviewed(true);
          log("演示操作：在右栏预览");
        }}
        onDelete={() => log("演示操作：删除请求已拦截")}
        onLink={() => log("演示操作：进入关联模式")}
        onOpenImage={() => log("演示操作：打开图片预览（未读取文件）")}
        onOpenUrl={() => log("演示操作：打开链接已拦截")}
      />
    </div>
  );
}
