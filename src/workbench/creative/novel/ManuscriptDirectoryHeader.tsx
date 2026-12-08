import { FolderOpen, PanelLeftClose } from "lucide-react";
import { useState, type Ref } from "react";
import { NovelSourcesDialog, type NovelSourcesDialogProps } from "./NovelSourcesDialog";
import "./manuscriptDirectory.css";

interface Props {
  projectId: string;
  archived: boolean;
  totalWords: number;
  chapterCount: number;
  volumes: NovelSourcesDialogProps["volumes"];
  directoryId: string;
  treeCollapsed: boolean;
  collapseButtonRef: Ref<HTMLButtonElement>;
  onToggleCollapsed: () => void;
  onNotice: NovelSourcesDialogProps["onNotice"];
  onImported: () => void;
}

/** 卷章目录标题、统计和操作；来源窗口的开关状态只属于这个入口。 */
export function ManuscriptDirectoryHeader({
  projectId,
  archived,
  totalWords,
  chapterCount,
  volumes,
  directoryId,
  treeCollapsed,
  collapseButtonRef,
  onToggleCollapsed,
  onNotice,
  onImported,
}: Props) {
  const [sourcesOpen, setSourcesOpen] = useState(false);

  return (
    <>
      <div className="manuscript-tree-head">
        <div className="manuscript-tree-head-copy">
          <strong>卷章目录</strong>
          <span className="ws-meta">
            全书 {totalWords} 字 · {chapterCount} 章 · {volumes.length} 卷
          </span>
        </div>
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          aria-label="外部资料"
          data-tip="扫描并导入本机 TXT / Markdown"
          onClick={() => setSourcesOpen(true)}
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
        open={sourcesOpen}
        projectId={projectId}
        volumes={volumes}
        archived={archived}
        onClose={() => setSourcesOpen(false)}
        onNotice={onNotice}
        onImported={onImported}
      />
    </>
  );
}
