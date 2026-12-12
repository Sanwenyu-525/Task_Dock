import { ChevronDown, ChevronUp, FilePenLine, X } from "lucide-react";
import type { NovelReviewIssue } from "./revisionsReview";
import "./reviewReferenceList.css";

interface Props {
  current: NovelReviewIssue;
  previous: NovelReviewIssue | null;
  next: NovelReviewIssue | null;
  index: number;
  total: number;
  disabled: boolean;
  onSelect: (id: string) => void;
  onShow: () => void;
  onWorkflow?: () => void;
  onEnd: () => void;
}

export function IssueStepButtons({ previous, next, disabled, onSelect, showLabels }:
  Pick<Props, "previous" | "next" | "disabled" | "onSelect"> & { showLabels?: boolean }) {
  return <>
    {([
      { item: previous, label: showLabels ? "上一条问题" : "上一条本章问题", limit: "已是第一条问题", Icon: ChevronUp },
      { item: next, label: showLabels ? "下一条问题" : "下一条本章问题", limit: "已是最后一条问题", Icon: ChevronDown },
    ]).map(({ item, label, limit, Icon }) => (
      <button key={label} type="button" className={showLabels ? "btn sm" : "icon-btn"} aria-label={label}
        data-tip={item ? `${label} · ${item.title} · ${item.roundName}` : limit}
        disabled={disabled || !item} onMouseDown={event => event.preventDefault()}
        onClick={() => item && onSelect(item.id)}>
        <Icon size={15} aria-hidden="true" />
        {showLabels && label}
      </button>
    ))}
  </>;
}

export function ManuscriptIssueStepper({
  current, previous, next, index, total, disabled, onSelect, onShow, onWorkflow, onEnd,
}: Props) {
  const progress = `${index + 1}/${total}`;
  const description = `${progress} · ${current.title} · 审校轮次 ${current.roundName}`;
  return (
    <div className="novel-manuscript-issue-stepper" role="group" aria-label="本章逐条核对">
      <button type="button" className="ws-btn" aria-label="本章问题" aria-description={description}
        data-tip={`本章问题 ${description}`} disabled={disabled} onClick={onShow}>
        问题 {progress}
        <span className="novel-manuscript-issue-title">{current.title}</span>
      </button>
      <IssueStepButtons previous={previous} next={next} disabled={disabled} onSelect={onSelect} />
      {onWorkflow && <button type="button" className="icon-btn" aria-label="修订与复核"
        data-tip={`修订与复核 · ${current.title} · ${current.roundName}`}
        disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={onWorkflow}>
        <FilePenLine size={15} aria-hidden="true" />
      </button>}
      <button type="button" className="icon-btn" aria-label="结束本章核对" data-tip="结束本章核对"
        disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={onEnd}>
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  );
}
