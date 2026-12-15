import { ChevronLeft, ChevronRight } from "lucide-react";
import "./novelAdjacentStepper.css";

type AdjacentItem = { id: string; title: string };

interface Props {
  previous: AdjacentItem | null;
  next: AdjacentItem | null;
  label: string;
  previousLabel: string;
  nextLabel: string;
  firstHint: string;
  lastHint: string;
  showLabels?: boolean;
  onSelect: (id: string) => void | Promise<unknown>;
}

/** 正文与场景共用的相邻导航：只切换对象，不参与保存或选中状态。 */
export function NovelAdjacentStepper({
  previous, next, label, previousLabel, nextLabel, firstHint, lastHint, showLabels, onSelect,
}: Props) {
  return (
    <div className="novel-adjacent-stepper" role="group" aria-label={label}>
      {([
        { item: previous, name: previousLabel, limit: firstHint, Icon: ChevronLeft },
        { item: next, name: nextLabel, limit: lastHint, Icon: ChevronRight },
      ]).map(({ item, name, limit, Icon }) => (
        <button
          key={name}
          type="button"
          className="novel-adjacent-stepper-button"
          data-labeled={showLabels || undefined}
          aria-label={name}
          data-tip={item ? `${name}：${item.title}` : limit}
          disabled={!item}
          onClick={() => item && void onSelect(item.id)}
        >
          <Icon size={12} aria-hidden="true" />
          {showLabels && <span>{name}</span>}
        </button>
      ))}
    </div>
  );
}
