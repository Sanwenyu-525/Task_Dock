import { ChevronLeft, ChevronRight } from "lucide-react";

export interface ManuscriptCrossModuleActionsProps {
  chapterId: string | null;
  reviewReturnChapterId?: string;
  onReturnToReview?: () => void;
  onOpenRevisions?: (chapterId: string) => void;
  onOpenOutline?: () => void;
  archived: boolean;
  disabled: boolean;
}

export function ManuscriptCrossModuleActions({
  chapterId,
  reviewReturnChapterId,
  onReturnToReview,
  onOpenRevisions,
  onOpenOutline,
  archived,
  disabled,
}: ManuscriptCrossModuleActionsProps) {
  return (
    <>
      {onOpenRevisions && chapterId && (
        <button type="button" className="ws-btn" disabled={disabled}
          onClick={() => onOpenRevisions(chapterId)}>版本与差异</button>
      )}
      {onOpenOutline && <button type="button" className="ws-btn" disabled={archived || disabled}
        onClick={onOpenOutline}>按大纲写下一章</button>}
      {onReturnToReview && chapterId === reviewReturnChapterId && (
        <button type="button" className="ws-btn" disabled={disabled}
          onClick={onReturnToReview}>返回审校问题</button>
      )}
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
