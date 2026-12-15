//! 文件胶囊首页的「快速访问」：桌面 / 下载 / 文档 / 图片 系统目录。
//!
//! 只读调用 `fs_known_folders_list`，只展示后端确认可用（有 path、available、非 stale）
//! 的目录；读取失败或没有可用项时整条隐藏，不占用列表高度、不冒充空。

import { useEffect, useState } from "react";
import { Download, FileText, Image as ImageIcon, Monitor } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { fsKnownFoldersList, type FsKnownFolder } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";

type Translate = ReturnType<typeof useLocale>["t"];

const QUICK_KINDS = ["desktop", "downloads", "documents", "pictures"] as const;
type QuickKind = (typeof QUICK_KINDS)[number];

function labelOf(kind: QuickKind, t: Translate): string {
  switch (kind) {
    case "desktop":
      return t("capsule.files.known.desktop");
    case "downloads":
      return t("capsule.files.known.downloads");
    case "documents":
      return t("capsule.files.known.documents");
    case "pictures":
      return t("capsule.files.known.pictures");
  }
}

function iconOf(kind: QuickKind): LucideIcon {
  switch (kind) {
    case "desktop":
      return Monitor;
    case "downloads":
      return Download;
    case "documents":
      return FileText;
    case "pictures":
      return ImageIcon;
  }
}

function isUsable(folder: FsKnownFolder): folder is FsKnownFolder & { path: string } {
  return (
    folder.available &&
    !folder.stale &&
    typeof folder.path === "string" &&
    folder.path.trim().length > 0
  );
}

export default function FilesQuickAccess({
  onOpen,
}: {
  onOpen: (path: string) => void;
}) {
  const { t } = useLocale();
  const [folders, setFolders] = useState<FsKnownFolder[] | null>(null);

  useEffect(() => {
    let alive = true;
    fsKnownFoldersList()
      .then((list) => {
        if (alive) setFolders(list);
      })
      .catch(() => {
        if (alive) setFolders([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!folders) return null;
  const items: Array<{ kind: QuickKind; folder: FsKnownFolder & { path: string } }> = [];
  for (const kind of QUICK_KINDS) {
    const folder = folders.find((item) => item.kind === kind);
    if (folder && isUsable(folder)) items.push({ kind, folder });
  }
  if (items.length === 0) return null;

  return (
    <div className="cap-fs-quick" role="group" aria-label={t("capsule.files.quickAria")}>
      {items.map(({ kind, folder }) => {
        const label = labelOf(kind, t);
        const Icon = iconOf(kind);
        return (
          <button
            key={kind}
            type="button"
            className="cap-fs-chip"
            title={folder.path}
            aria-label={t("capsule.files.quickOpenAria", { name: label })}
            onClick={() => onOpen(folder.path)}
          >
            <Icon size={13} strokeWidth={1.9} aria-hidden="true" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
