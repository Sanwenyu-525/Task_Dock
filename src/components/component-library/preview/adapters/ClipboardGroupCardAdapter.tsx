//! ClipboardGroupCard 受控预览：演示分组封面与计数；不读写剪贴板或文件系统。

import { useState } from "react";

import ClipboardGroupCard from "../../../clipboard/ClipboardGroupCard";
import type { ClipboardGroup, ClipboardItem } from "../../../../lib/bridge";
import type { PreviewAdapterProps } from "../types";
import "../../../clipboard/clipboard-page.css";

const demoItem: ClipboardItem = {
  id: "preview-group-item",
  kind: "image",
  text: "",
  html: "",
  preview: "设计稿截图.png",
  title: "设计稿截图.png",
  title_source: "auto",
  byte_size: 1_280_000,
  source_app: "snip.exe",
  source_title: "截图工具",
  source_kind: "owner",
  image_width: 1440,
  image_height: 900,
  file_paths: [],
  favorite: false,
  pinned: false,
  copy_count: 2,
  created_at: "2026-11-30T09:00:00Z",
  last_seen_at: "2026-11-30T09:05:00Z",
  has_image: true,
  has_thumb: false,
};

function groupFor(kind: string): ClipboardGroup {
  const files = kind === "files";
  const item = files
    ? {
        ...demoItem,
        id: "preview-group-file",
        kind: "files" as const,
        preview: "3 个文件",
        title: "3 个文件",
        file_paths: ["/TaskDockDemo/规范.pdf", "/TaskDockDemo/封面.png", "/TaskDockDemo/演示.mp4"],
        has_image: false,
      }
    : demoItem;
  return {
    id: "preview-group",
    name: files ? "交付素材" : "设计截图组",
    mode: "auto",
    status: "closed",
    favorite: false,
    pinned: false,
    created_at: "2026-11-30T09:00:00Z",
    updated_at: "2026-11-30T09:05:00Z",
    closed_at: "2026-11-30T09:05:00Z",
    item_count: files ? 3 : 2,
    image_count: files ? 0 : 2,
    preview: files ? "规范、封面与演示视频" : "首页与详情页截图",
    kind_counts: { image: files ? 0 : 2, text: 0, html: 0, url: 0, files: files ? 3 : 0 },
    cover_items: files ? [] : [item],
    items: [item],
  };
}

export default function ClipboardGroupCardAdapter({ props, log }: PreviewAdapterProps) {
  const [selected, setSelected] = useState(false);
  const group = groupFor(String(props.kind ?? "image"));

  return (
    <div className="cl-clipboard-preview-single">
      <ClipboardGroupCard
        group={group}
        selected={selected}
        linkMode={false}
        removing={false}
        pending={false}
        density="comfort"
        onSelect={() => {
          setSelected((value) => {
            const next = !value;
            log(next ? "演示操作：选中分组" : "演示操作：取消选中分组");
            return next;
          });
        }}
        onToggle={(flag) => log(`演示操作：切换分组 ${flag}`)}
        onCopyRich={() => log("演示操作：整组复制（未写入剪贴板）")}
        onCopyFiles={() => log("演示操作：复制文件路径（未写入剪贴板）")}
        onPaste={() => log("演示操作：逐项粘贴（已拦截）")}
        onDetail={() => log("演示操作：打开分组详情")}
        onDelete={() => log("演示操作：删除分组已拦截")}
        onLink={() => log("演示操作：进入分组关联模式")}
        onOpenImage={() => log("演示操作：打开封面大图（未读取文件）")}
      />
    </div>
  );
}
