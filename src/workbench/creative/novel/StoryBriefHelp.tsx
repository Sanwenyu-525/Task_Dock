import type { SelectOption } from "../../../components/ui";
import { STORY_BRIEF_STATUSES, STORY_BRIEF_STATUS_LABELS, type StoryBriefStatus } from "./storyPlanning";
export const BRIEF_STATUS_OPTIONS: SelectOption<StoryBriefStatus>[] = STORY_BRIEF_STATUSES.map(
  (value) => ({ value, label: STORY_BRIEF_STATUS_LABELS[value] }),
);

/** 右栏「核心定位」只读概览行：值来自草稿，空值给空态引导，不编造内容。 */
export function SpbMetaRow({ label, value }: { label: string; value: string }) {
  const empty = value.trim().length === 0;
  return (
    <div className="novel-spb-meta-row">
      <dt className="novel-spb-meta-label">{label}</dt>
      <dd className={`novel-spb-meta-value${empty ? " is-empty" : ""}`}>
        {empty ? "未填写" : value}
      </dd>
    </div>
  );
}

/**
 * 字段说明：只陈述字段用途与 `validateStoryBriefDraft` 的校验上限，
 * 不生成推荐题材 / 参考作品等伪内容。
 */
export const BRIEF_HELP: Array<{ label: string; text: string }> = [
  { label: "作品名称", text: "必填，最多 200 字；可与项目名不同。" },
  { label: "作品类型", text: "逗号分隔，最多 20 项，每项最多 50 字。" },
  { label: "目标读者", text: "选填，最多 200 字。" },
  { label: "核心卖点", text: "选填，最多 1000 字；建议写清主角、目标、冲突与代价。" },
  { label: "一句话故事", text: "选填，最多 1000 字；用一句话讲完整个故事。" },
  { label: "故事主题", text: "选填，最多 1000 字。" },
  { label: "基调 / 风格", text: "选填，最多 200 字。" },
  { label: "叙事视角", text: "选填，最多 200 字，例如第一人称、多视角。" },
  { label: "叙事时态", text: "选填，最多 200 字，例如过去时、现在时。" },
  { label: "故事梗概", text: "选填，最多 100000 字；摘要不会写进章节正文。" },
  { label: "计划完成日期", text: "选填，格式 YYYY-MM-DD。" },
  { label: "创作约束", text: "逗号分隔，最多 50 项，每项最多 200 字。" },
];
