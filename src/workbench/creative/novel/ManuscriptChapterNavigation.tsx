import { NovelAdjacentStepper } from "./NovelAdjacentStepper";
import { History, BookOpen, Sparkles } from "lucide-react";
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
      {projectId && <button type="button" className="ws-btn novel-msx-tool" aria-label="本书资料" data-tip="本书资料" disabled={disabled}
        onMouseDown={keepEditorFocused} onClick={() => setResourcesProjectId(projectId)}>
        <BookOpen size={14} aria-hidden="true" /><span className="novel-msx-tool-label">本书资料</span>
      </button>}
      {onOpenRevisions && chapterId && (
        <button type="button" className="ws-btn novel-msx-tool" aria-label="版本与差异" data-tip="版本与差异" disabled={disabled}
          onMouseDown={keepEditorFocused} onClick={() => onOpenRevisions(chapterId)}>
          <History size={14} aria-hidden="true" /><span className="novel-msx-tool-label">版本与差异</span>
        </button>
      )}
      {onOpenOutline && <button type="button" className="ws-btn novel-msx-tool" aria-label="按大纲写下一章" data-tip="按大纲写下一章" disabled={archived || disabled}
        onMouseDown={keepEditorFocused} onClick={onOpenOutline}>
        <Sparkles size={14} aria-hidden="true" /><span className="novel-msx-tool-label">按大纲写下一章</span>
      </button>}
      {issueReturn && chapterId === issueReturn.chapterId && (
        <button type="button" className="ws-btn" disabled={disabled} onMouseDown={keepEditorFocused} onClick={issueReturn.onReturn}>
          {issueReturn.target.moduleId === "storyPlanning" && "progress" in issueReturn.target
            ? "返回进度对照"
            : { publish: "返回试读反馈", storyPlanning: "返回大纲节点", review: "返回审校问题", continuity: "返回连续性问题", threads: "返回伏笔与线索", scenePlanning: "返回场景规划", timeline: "返回叙事呈现", characterArcs: "返回弧光节点", characters: "返回人物档案", worldview: "返回世界观条目" }[issueReturn.target.moduleId]}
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
    <NovelAdjacentStepper
      previous={previous} next={next} label="章节切换"
      previousLabel="上一章" nextLabel="下一章"
      firstHint="已经是第一章" lastHint="已经是最后一章"
      previousShortcut="Alt+↑" nextShortcut="Alt+↓"
      onSelect={onSelectChapter}
    />
  );
}
