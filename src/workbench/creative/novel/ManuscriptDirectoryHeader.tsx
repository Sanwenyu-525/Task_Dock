import { FolderOpen, PanelLeftClose, Search, SearchCheck } from "lucide-react";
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
  directoryId,
  treeCollapsed,
  collapseButtonRef,
  onToggleCollapsed,
  onNotice,
  onImported,
  onOpenTextSearchHit,
  flushBeforeSearch,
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
        <button
          type="button"
          className="ws-btn ws-btn-quiet manuscript-tree-collapse"
          ref={collapseButtonRef}
          aria-label="收起卷章目录"
          aria-expanded={!treeCollapsed}
          aria-controls={directoryId}
          data-tip="收起卷章目录"
          onClick={onToggleCollapsed}
        >
          <PanelLeftClose size={16} aria-hidden="true" />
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
