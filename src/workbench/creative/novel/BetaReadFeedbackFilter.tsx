import { Select } from "../../../components/ui";
import type { BetaReadFeedback } from "./betaReadIpc";
import { Field } from "./shared";

export type FeedbackFilter = "all" | "unlinked" | "linked" | "missing";

export const feedbackFilterLabels: Record<FeedbackFilter, string> = {
  all: "全部",
  unlinked: "未关联",
  linked: "已关联",
  missing: "关联失效",
};
const options = (Object.keys(feedbackFilterLabels) as FeedbackFilter[]).map(value => ({
  value, label: feedbackFilterLabels[value],
}));

export function feedbackLinkState(row: BetaReadFeedback): Exclude<FeedbackFilter, "all"> {
  if (!row.issueId) return "unlinked";
  return row.issueAvailable ? "linked" : "missing";
}

interface Props {
  value: FeedbackFilter;
  onChange: (value: FeedbackFilter) => void;
  disabled: boolean;
  ariaLabel?: string;
}

export function BetaReadFeedbackFilter({ value, onChange, disabled, ariaLabel = "审校关联状态" }: Props) {
  return <Field label={ariaLabel}>
    <Select<FeedbackFilter> ariaLabel={ariaLabel} value={value} options={options} onChange={onChange} disabled={disabled} block />
  </Field>;
}
