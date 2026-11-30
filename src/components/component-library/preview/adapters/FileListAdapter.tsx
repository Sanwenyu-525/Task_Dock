//! FileList 受控预览 Adapter：真实组件 + 内存演示数据 + 无副作用回调。
//!
//! 只有选中 FileList 预览时才由 React.lazy 加载；目录卡片不加载文件工作区运行时。

import { useState } from "react";

import "../../../files/files.css";
import FileList from "../../../files/FileList";
import type { FsEntry } from "../../../../lib/contracts/models";
import { joinPath } from "../../../../lib/filesWorkspace/pathUtils";
import type { PreviewAdapterProps } from "../types";

const DIR = "/TaskDockDemo";

const DEMO_ENTRIES: FsEntry[] = [
  { name: "设计规范", kind: "dir", ext: "", size: null, modifiedMs: 1767225600000, hidden: false, category: "folder" },
  { name: "素材", kind: "dir", ext: "", size: null, modifiedMs: 1767225600000, hidden: false, category: "folder" },
  { name: "README.md", kind: "file", ext: "md", size: 18420, modifiedMs: 1767225600000, hidden: false, category: "text" },
  { name: "component-tokens.json", kind: "file", ext: "json", size: 6420, modifiedMs: 1767225600000, hidden: false, category: "data" },
  { name: "封面.png", kind: "file", ext: "png", size: 128640, modifiedMs: 1767225600000, hidden: false, category: "image" },
  { name: "演示视频.mp4", kind: "file", ext: "mp4", size: 4096000, modifiedMs: 1767225600000, hidden: false, category: "video" },
  { name: "归档.zip", kind: "file", ext: "zip", size: 720800, modifiedMs: 1767225600000, hidden: false, category: "archive" },
  { name: "旧版说明.txt", kind: "file", ext: "txt", size: 320, modifiedMs: 1767225600000, hidden: true, category: "text" },
];

export default function FileListAdapter({ props, log }: PreviewAdapterProps) {
  const initialName = typeof props.initialSelectedName === "string" ? props.initialSelectedName : null;
  const initialPath = initialName ? joinPath(DIR, initialName) : null;
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(initialPath ? [initialPath] : []));
  const [active, setActive] = useState<string | null>(initialPath);
  const select = (entry: FsEntry) => {
    const path = joinPath(DIR, entry.name);
    setSelected(new Set([path]));
    setActive(path);
    log(`演示操作：选中「${entry.name}」`);
  };
  return (
    <div style={{ height: 520, width: "100%", display: "flex", flexDirection: "column", minWidth: 0 }}>
      <FileList
        entries={DEMO_ENTRIES}
        dirPath={DIR}
        viewMode="list"
        sortField="name"
        sortAsc
        onSortChange={(field) => log(`演示排序：${field}`)}
        sessionKey="component-library-preview"
        selectedPaths={selected}
        activePath={active}
        dropTargetPath={null}
        cutPaths={new Set()}
        thumbnails={false}
        onEntryPointerDown={(_event, entry) => select(entry)}
        onEntryActivate={select}
        onEntryContextMenu={() => log("演示操作：打开右键菜单（不执行文件命令）")}
        onBodyPointerDown={() => undefined}
        onBodyContextMenu={() => log("演示操作：空白处右键（不执行文件命令）")}
        onBlankClick={() => {
          setSelected(new Set());
          setActive(null);
          log("演示操作：清空选择");
        }}
        marqueeEnabled={false}
      />
    </div>
  );
}
