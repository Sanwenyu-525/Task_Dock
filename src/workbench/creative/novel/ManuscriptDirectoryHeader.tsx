import { BookOpenCheck, FolderOpen, Inbox, MessageSquareQuote, Search, SearchCheck } from "lucide-react";
import { useMemo, useState, type Ref } from "react";
import type { NovelChapterSummary, NovelVolume } from "../../../lib/bridge";
import { NovelSourcesDialog, type NovelSourcesDialogProps } from "./NovelSourcesDialog";
import { NovelTextSearchDialog, type NovelTextSearchDialogProps } from "./NovelTextSearchDialog";
import "./manuscriptDirectory.css";

interface Props {
  projectId: string;
  archived: boolean;
  workspaceRootPath?: string | null;
  workspaceRootExists?: boolean;
  totalWords: number;
  chapters: readonly NovelChapterSummary[];
  volumes: readonly NovelVolume[];
  directoryId: string;
  treeCollapsed: boolean;
  collapseButtonRef: Ref<HTMLButtonElement>;
  onToggleCollapsed: () => void;
  onNotice: NovelSourcesDialogProps["onNotice"];
  onImported: () => void;
  onOpenTextSearchHit?: NovelTextSearchDialogProps["onOpenTextSearchHit"];
  flushBeforeSearch?: NovelTextSearchDialogProps["flushBeforeSearch"];
  /** 待接收草稿收件箱：未处理数量与打开回调（由正文面板提供）。 */
  inboxCount?: number;
  onOpenInbox?: () => void;
  /** 手机设定快照 / 手机审校伴侣弹窗入口（由正文面板提供）。 */
  onOpenCompanion?: () => void;
  /** 手机批注收件箱：待处理数量与打开回调（由正文面板提供）。 */
  intakeCount?: number;
  onOpenIntake?: () => void;
}

/** 卷章目录标题、统计和操作。 */
export function ManuscriptDirectoryHeader(props: Props) {
  return <DirectoryHeader key={props.projectId} {...props} />;
}

function DirectoryHeader({
  projectId,
  archived,
  workspaceRootPath,
  workspaceRootExists,
  totalWords,
  chapters,
  volumes,
  onNotice,
  onImported,
  onOpenTextSearchHit,
  flushBeforeSearch,
  inboxCount = 0,
  onOpenInbox,
  onOpenCompanion,
  intakeCount = 0,
  onOpenIntake,
}: Props) {
  const [dialog, setDialog] = useState<"sources" | "search" | "external-search" | null>(null);
  const [lastSearch, setLastSearch] = useState<NovelTextSearchDialogProps["resume"]>();
  const SearchIcon = lastSearch ? SearchCheck : Search;
  const manuscriptDirectory = useMemo(() => ({ volumes, chapters }), [volumes, chapters]);

  return (
    <>
      <div className="manuscript-tree-head has-text-search">
        <div className="manuscript-tree-head-copy">
          <strong>卷章目录</strong>
          <span className="ws-meta">
            全书 {totalWords} 字 · {chapters.length} 章 · {volumes.length} 卷
          </span>
        </div>
        {onOpenInbox && (
          <button
            type="button"
            className="ws-btn ws-btn-quiet novel-inbox-entry"
            aria-label={inboxCount > 0 ? `待接收草稿，${inboxCount} 条` : "待接收草稿"}
            data-tip={inboxCount > 0 ? `待接收草稿（${inboxCount}）` : "待接收草稿"}
            onClick={onOpenInbox}
          >
            <Inbox size={15} aria-hidden="true" />
            {inboxCount > 0 && (
              <span className="novel-inbox-entry-count" aria-hidden="true">
                {inboxCount > 99 ? "99+" : inboxCount}
              </span>
            )}
          </button>
        )}
        {onOpenCompanion && (
          <button
            type="button"
            className="ws-btn ws-btn-quiet novel-companion-entry"
            aria-label="手机设定与审校"
            data-tip="手机设定快照与审校批注"
            onClick={onOpenCompanion}
          >
            <BookOpenCheck size={15} aria-hidden="true" />
          </button>
        )}
        {onOpenIntake && (
          <button
            type="button"
            className="ws-btn ws-btn-quiet novel-intake-entry"
            aria-label={intakeCount > 0 ? `手机批注，${intakeCount} 条待处理` : "手机批注"}
            data-tip={intakeCount > 0 ? `手机批注（${intakeCount}）` : "手机批注"}
            onClick={onOpenIntake}
          >
            <MessageSquareQuote size={15} aria-hidden="true" />
            {intakeCount > 0 && (
              <span className="novel-inbox-entry-count" aria-hidden="true">
                {intakeCount > 99 ? "99+" : intakeCount}
              </span>
            )}
          </button>
        )}
        <button type="button" className="ws-btn ws-btn-quiet" aria-label="全文搜索"
          aria-description={lastSearch ? "返回上次搜索结果" : undefined}
          data-tip={lastSearch ? "返回上次搜索结果" : "搜索正文、本书资料和外部原件"} onClick={() => setDialog("search")}>
          <SearchIcon className={lastSearch ? "novel-text-search-return" : undefined} size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          aria-label="外部资料"
          data-tip="扫描并导入本机 TXT / Markdown"
          onClick={() => setDialog("sources")}
        >
          <FolderOpen size={15} aria-hidden="true" />
        </button>
      </div>
      <NovelSourcesDialog
        key={`${projectId}:novel-sources`}
        open={dialog === "sources"}
        projectId={projectId}
        volumes={volumes}
        archived={archived}
        workspaceRootPath={workspaceRootPath}
        workspaceRootExists={workspaceRootExists}
        onClose={() => setDialog(null)}
        onNotice={onNotice}
        onImported={onImported}
        onSearchExternal={() => setDialog("external-search")}
      />
      <NovelTextSearchDialog key={`${projectId}:text-search`} open={dialog === "search" || dialog === "external-search"} projectId={projectId}
        manuscriptDirectory={manuscriptDirectory}
        initialScope={dialog === "external-search" ? "external" : "all"}
        resume={dialog === "search" ? lastSearch : undefined}
        onLocated={dialog === "search" ? (result) => {
          setLastSearch(result);
          setDialog(null);
        } : undefined}
        onOpenExternalSources={() => {
          if (dialog === "search") setLastSearch(undefined);
          setDialog("sources");
        }}
        onClose={() => {
          if (dialog === "search") setLastSearch(undefined);
          setDialog(null);
        }} onOpenTextSearchHit={onOpenTextSearchHit} flushBeforeSearch={flushBeforeSearch} />
    </>
  );
}
