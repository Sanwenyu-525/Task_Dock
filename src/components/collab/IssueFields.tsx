import { Select } from "../ui";
import type { Issue, IssueInput, IssueKind } from "../../lib/collab";

export const ISSUE_KIND_LABEL: Record<IssueKind, string> = {
  feature: "功能", improvement: "优化", architecture: "架构", performance: "性能",
  security: "安全", tech_debt: "技术债", bug: "Bug", other: "其他",
};

export interface IssueDraft {
  kind: IssueKind;
  title: string;
  description: string;
  priority: string;
  acceptance: string;
  reproSteps: string;
  expectedResult: string;
  actualResult: string;
  environment: string;
  relatedFiles: string;
}

export const EMPTY_ISSUE_DRAFT: IssueDraft = {
  kind: "feature", title: "", description: "", priority: "P2", acceptance: "",
  reproSteps: "", expectedResult: "", actualResult: "", environment: "", relatedFiles: "",
};

export function issueToDraft(issue: Issue): IssueDraft {
  return {
    kind: issue.kind, title: issue.title, description: issue.description, priority: issue.priority,
    acceptance: issue.acceptance, reproSteps: issue.reproSteps.join("\n"),
    expectedResult: issue.expectedResult ?? "", actualResult: issue.actualResult ?? "",
    environment: issue.environment ?? "", relatedFiles: issue.relatedFiles.join("\n"),
  };
}

export function reproStepText(step: string) {
  return step.replace(/^\s*(?:\d+[.)、]|[-*•])\s*/, "");
}

export function draftToIssueInput(draft: IssueDraft): IssueInput {
  return {
    kind: draft.kind,
    title: draft.title.trim(),
    description: draft.description,
    priority: draft.priority,
    acceptance: draft.acceptance,
    reproSteps: draft.reproSteps.split(/\r?\n/).map((step) => reproStepText(step.trim())).filter(Boolean).slice(0, 30),
    expectedResult: draft.expectedResult.trim(),
    actualResult: draft.actualResult.trim(),
    environment: draft.environment.trim(),
    relatedFiles: draft.relatedFiles.split(/[\n,]/).map((file) => file.trim()).filter(Boolean).slice(0, 50),
  };
}

const ISSUE_TYPES = Object.entries(ISSUE_KIND_LABEL).map(([value, label]) => ({ value: value as IssueKind, label }));
const ISSUE_PRIORITIES = ["P0", "P1", "P2", "P3"].map((value) => ({ value, label: value }));

export function IssueFields({ draft, onChange, kindOptions = ISSUE_TYPES }: {
  draft: IssueDraft;
  onChange: (draft: IssueDraft) => void;
  kindOptions?: typeof ISSUE_TYPES;
}) {
  function textField(key: Exclude<keyof IssueDraft, "kind" | "priority">, label: string, rows?: number, placeholder?: string) {
    const props = {
      className: "input", value: draft[key], placeholder,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        onChange({ ...draft, [key]: event.target.value }),
    };
    return <label>{label}{rows ? <textarea {...props} rows={rows} /> : <input {...props} />}</label>;
  }

  return <>
    {kindOptions.length > 1 && <label>类型
      <Select value={draft.kind} options={kindOptions} onChange={(kind) => onChange({ ...draft, kind })}
        ariaLabel="需求类型" size="sm" block />
    </label>}
    {textField("title", "标题")}
    {textField("description", "描述", 3)}
    <label>优先级
      <Select value={draft.priority} options={ISSUE_PRIORITIES} onChange={(priority) => onChange({ ...draft, priority })}
        ariaLabel="优先级" size="sm" block />
    </label>
    {textField("acceptance", "验收要求", 2)}
    {draft.kind === "bug" && <>
      {textField("reproSteps", "复现步骤（每行一步）", 3, "1. 打开页面\n2. 点击生成方案\n3. 出现错误")}
      {textField("expectedResult", "预期结果")}
      {textField("actualResult", "实际结果")}
      {textField("environment", "环境", undefined, "如 Windows 11 · WebView2 · v0.5.0")}
      {textField("relatedFiles", "关联文件（逗号或换行分隔）", 2)}
    </>}
  </>;
}
