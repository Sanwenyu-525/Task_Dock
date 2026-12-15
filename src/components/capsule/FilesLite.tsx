//! 文件工作区面板（胶囊内）。
//!
//! 定位：胶囊只负责「一眼看到最近动过的目录 + 一键复制路径」，真正的浏览、
//! 分栏、拖放仍留给完整文件工作区页。
//!
//! 为什么不做「点目录就在完整页定位到该目录」：胶囊与工作台是**两个原生窗口**，
//! 各自一份 zustand store；跨窗口定位需要新开一条导航协议（工作台当前只认
//! `tabs`/`projectId`/`objectId`/`sub` 这几种既有意图，没有文件路径语义）。
//! 在这里假装能定位，用户点了却停在旧目录，比不给这个按钮更糟。
//!
//! 数据来源：目录真值在设置键 `file_workspace_layouts.states[<scope>]`（与完整页共用
//! 一份，不建第二套目录清单）。胶囊窗口从不挂载文件页，所以 `useFilesWorkspaceStore`
//! 在这里是空数组——只在**同窗口**已有数据时优先用它，否则按设置快照现算
//! （见 `lib/filesWorkspace/capsuleDirs.ts`）。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Copy, Folder, FolderOpen, Star } from "lucide-react";
import { copyText } from "../../lib/clipboard";
import { useLocale } from "../../hooks/useLocale";
import { collectCapsuleDirs } from "../../lib/filesWorkspace/capsuleDirs";
import { readFilesWorkspacePersisted } from "../../lib/filesWorkspace/persist";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { EmptyState, PanelHead } from "./PanelKit";
import { openWorkbenchTarget } from "./actions";

/** 面板里最多列几个最近目录：面板高 440，多于此只能滚动，收益低。 */
const MAX_RECENT = 6;

/** 目录名（最后一段）：路径分隔符同时容忍 `\` 与 `/`（Windows + WSL/网络路径）。 */
function dirName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return idx >= 0 ? trimmed.slice(idx + 1) || trimmed : trimmed;
}

export default function FilesLite() {
  const { t } = useLocale();
  const storePinned = useFilesWorkspaceStore((s) => s.pinnedDirs);
  const storeRecent = useFilesWorkspaceStore((s) => s.recentDirs);
  // 设置一变（工作台窗口里刚打开/收藏了目录）就重新取值，不依赖 reload。
  const settings = useSettingsStore((s) => s.settings);
  const fromSettings = useMemo<{ pinned: string[]; recent: string[] }>(
    () => collectCapsuleDirs(settings ? readFilesWorkspacePersisted() : null),
    [settings],
  );
  // 同窗口已 hydrate 过（文件页就在这个窗口）时以 store 为准；否则用设置快照。
  const pinned = storePinned.length > 0 ? storePinned : fromSettings.pinned;
  const recent = storeRecent.length > 0 ? storeRecent : fromSettings.recent;
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);

  useEffect(() => {
    const pending = noticeTimer;
    return () => {
      if (pending.current !== null) window.clearTimeout(pending.current);
    };
  }, []);

  const flash = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2000);
  }, []);

  const copyPath = (path: string) => {
    void copyText(path).then((ok) => {
      flash(ok ? t("capsule.files.copied") : t("capsule.files.copyFailed"));
    });
  };

  const openFull = () => {
    void openWorkbenchTarget({ tab: "files" });
  };

  const pinnedSet = new Set(pinned);
  const recentOnly = recent.filter((p) => !pinnedSet.has(p));
  const rows = [...pinned.map((p) => ({ path: p, pinned: true })), ...recentOnly.map((p) => ({ path: p, pinned: false }))];
  const visibleRows = rows.slice(0, MAX_RECENT + pinned.length);
  const empty = visibleRows.length === 0;

  return (
    <>
      <PanelHead
        title={t("capsule.files.title")}
        sub={
          empty
            ? t("capsule.files.subEmpty")
            : t("capsule.files.sub", { pinned: pinned.length, recent: recentOnly.length })
        }
        actions={
          <button
            type="button"
            className="cap-iconbtn"
            aria-label={t("capsule.files.openFullAction")}
            data-tip={t("capsule.files.openFullAction")}
            data-tip-placement="left"
            onClick={openFull}
          >
            <ArrowUpRight size={16} strokeWidth={1.9} aria-hidden="true" />
          </button>
        }
      />

      <div className="cap-list cap-list--rows">
        {empty ? (
          <EmptyState
            icon={<FolderOpen size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.files.empty")}
            actionLabel={t("capsule.files.openFull")}
            onAction={openFull}
          />
        ) : (
          visibleRows.map((row) => (
            <button
              key={row.path}
              type="button"
              className="cap-file-row"
              title={row.path}
              aria-label={t("capsule.files.copyAria", { name: dirName(row.path) })}
              onClick={() => copyPath(row.path)}
            >
              <span className="cap-file-icon" aria-hidden="true">
                {row.pinned ? (
                  <Star size={15} strokeWidth={1.8} />
                ) : (
                  <Folder size={15} strokeWidth={1.8} />
                )}
              </span>
              <span className="cap-file-text">
                <span className="cap-file-name">{dirName(row.path)}</span>
                <span className="cap-file-path">{row.path}</span>
              </span>
              <Copy size={13} strokeWidth={1.8} className="cap-file-copy" aria-hidden="true" />
            </button>
          ))
        )}
      </div>

      {notice && (
        <p className="cap-file-notice" role="status" aria-live="polite">
          {notice}
        </p>
      )}

      {/* 空态里已经有一个「打开文件工作区」主按钮：底栏再放一次同文案会变成
          两个同样的可点区域，读屏与自动化都无法区分。空态下只留空态出口。 */}
      {!empty && (
        <div className="cap-foot">
          <span className="cap-foot-note">
            <Folder size={12} strokeWidth={1.8} aria-hidden="true" />
            {t("capsule.files.footNote")}
          </span>
          <button type="button" className="cap-link" onClick={openFull}>
            {t("capsule.files.openFull")}
            <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
}