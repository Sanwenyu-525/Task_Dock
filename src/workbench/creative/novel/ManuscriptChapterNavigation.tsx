import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState, type MouseEvent } from "react";
import { useOptionalProjectContext } from "../../ProjectContext";
import type { ManuscriptReturnTarget } from "../types";
import { BookResearchResources } from "./BookResearchResources";

export interface ManuscriptIssueReturn {
  chapterId: string;
  target: ManuscriptReturnTarget;
  onReturn: () => void;
}

export interface ManuscriptCrossModuleActionsProps {
  chapterId: string | null;
  issueReturn?: ManuscriptIssueReturn;
  onOpenRevisions?: (chapterId: string) => void;
  onOpenOutline?: () => void;
  archived: boolean;
  disabled: boolean;
}

function keepEditorFocused(event: MouseEvent<HTMLButtonElement>) {
  // 模块切换本身会等正文落盘，避免按下按钮时先触发失焦保存并移动顶栏。
  if (event.button === 0) event.preventDefault();
}

export function ManuscriptCrossModuleActions({
  chapterId,
  issueReturn,
  onOpenRevisions,
  onOpenOutline,
  archived,
  disabled,
}: ManuscriptCrossModuleActionsProps) {
  const projectContext = useOptionalProjectContext();
  const project = projectContext?.selectedProject;
  const currentBook = project?.kind === "novel" && project.id === projectContext?.projectId ? project : null;
  const projectId = currentBook?.id ?? null;
  const [resourcesProjectId, setResourcesProjectId] = useState<string | null>(null);

  useEffect(() => { setResourcesProjectId(null); }, [projectId]);

  return (
    <>
      {projectId && <button type="button" className="ws-btn" disabled={disabled}
        onMouseDown={keepEditorFocused} onClick={() => setResourcesProjectId(projectId)}>本书资料</button>}
      {onOpenRevisions && chapterId && (
        <button type="button" className="ws-btn" disabled={disabled}
          onMouseDown={keepEditorFocused} onClick={() => onOpenRevisions(chapterId)}>版本与差异</button>
      )}
      {onOpenOutline && <button type="button" className="ws-btn" disabled={archived || disabled}
        onMouseDown={keepEditorFocused} onClick={onOpenOutline}>按大纲写下一章</button>}
      {issueReturn && chapterId === issueReturn.chapterId && (
        <button type="button" className="ws-btn" disabled={disabled} onMouseDown={keepEditorFocused} onClick={issueReturn.onReturn}>
          {issueReturn.target.moduleId === "storyPlanning" && "progress" in issueReturn.target
            ? "返回进度对照"
            : { publish: "返回试读反馈", storyPlanning: "返回大纲节点", review: "返回审校问题", continuity: "返回连续性问题", threads: "返回伏笔与线索", scenePlanning: "返回场景规划", timeline: "返回叙事呈现", characterArcs: "返回弧光节点" }[issueReturn.target.moduleId]}
        </button>
      )}
      {currentBook && <BookResearchResources projectId={currentBook.id} projectName={currentBook.name}
        open={resourcesProjectId === projectId} archived={archived} onClose={() => setResourcesProjectId(null)} />}
    </>
  );
}

export interface ManuscriptChapterStepperProps {
  previous: { id: string; title: string } | null;
  next: { id: string; title: string } | null;
  onSelectChapter: (chapterId: string) => void | Promise<unknown>;
}

export function ManuscriptChapterStepper({
  previous,
  next,
  onSelectChapter,
}: ManuscriptChapterStepperProps) {
  return (
    <div className="novel-msx-chapter-nav" role="group" aria-label="章节切换">
      <button
        type="button"
        className="novel-msx-chapter-btn"
        aria-label="上一章"
        data-tip={previous ? `上一章：${previous.title}` : "已经是第一章"}
        disabled={!previous}
        onClick={() => previous && void onSelectChapter(previous.id)}
      >
        <ChevronLeft size={12} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="novel-msx-chapter-btn"
        aria-label="下一章"
        data-tip={next ? `下一章：${next.title}` : "已经是最后一章"}
        disabled={!next}
        onClick={() => next && void onSelectChapter(next.id)}
      >
        <ChevronRight size={12} aria-hidden="true" />
      </button>
    </div>
  );
}
