import { describe, expect, it } from "vitest";
import { buildSkillUsageGuide, resolveSkillResourcePath } from "./skillUsageGuide";

describe("buildSkillUsageGuide", () => {
  it("从中文章节提取明示内容，按作者顺序保留步骤及重复动作", () => {
    const guide = buildSkillUsageGuide(`## 适用场景
处理用户提交的长文。
## 需要准备
- 原始文章
- 作者要求
## 交付物
- 修订稿
## 工作流程
1. 先读全文。
2. 与作者确认重点。
3. 再读全文。
## 参考资料
- 普通参考列表不算执行步骤。
`);
    expect(guide.purpose).toBe("处理用户提交的长文。");
    expect(guide.inputs).toEqual(["原始文章", "作者要求"]);
    expect(guide.outputs).toEqual(["修订稿"]);
    expect(guide.steps).toEqual(["先读全文。", "与作者确认重点。", "再读全文。"]);
  });

  it("支持中英文字段、强调标签及表格字段", () => {
    const guide = buildSkillUsageGuide(`**Purpose:** Review a manuscript.
**Input**: A draft.
**输出**：审校报告。

| 字段 | 内容 |
| --- | --- |
| Prerequisites | Author preferences |
| Deliverables | Revised draft |
`);
    expect(guide.purpose).toBe("Review a manuscript.");
    expect(guide.inputs).toEqual(["A draft.", "Author preferences"]);
    expect(guide.outputs).toEqual(["审校报告。", "Revised draft"]);
    expect(guide.steps).toEqual([]);
  });

  it("保留英文用法章节中的子标题和嵌套列表，不重排为猜测的流程", () => {
    const guide = buildSkillUsageGuide(`## 1. Inputs
- Source files
## 2. Workflow
### Phase 2: inspect
Read the source.
### Phase 1: revise
- Revise it.
  - Keep terminology.
## Other
Do not include this paragraph as a step.
`);
    expect(guide.inputs).toEqual(["Source files"]);
    expect(guide.steps).toEqual(["Phase 2: inspect", "Phase 1: revise"]);
  });

  it("自由格式文档仅保留摘录，不把任意正文和列表推断成用途或步骤", () => {
    const guide = buildSkillUsageGuide("# A custom skill\n\nSome free-form guidance.\n\n- A reference\n- Another reference");
    expect(guide).toMatchObject({ purpose: "", inputs: [], outputs: [], steps: [], resources: [] });
    expect(guide.excerpt).toContain("Some free-form guidance.");
  });

  it("提取相对 Markdown 链接和代码路径，并保留所在步骤的上下文", () => {
    const guide = buildSkillUsageGuide(`## Steps
1. Read [the format](references/format.md#schema) before writing.
2. Run \`python scripts/prepare.py --output assets/example.json\` to prepare a sample.
3. Compare with [the format](references/format.md).
`);
    expect(guide.resources).toEqual([
      { path: "references/format.md", label: "the format", context: "Read the format before writing." },
      { path: "scripts/prepare.py", label: "scripts/prepare.py", context: "Run python scripts/prepare.py --output assets/example.json to prepare a sample." },
      { path: "assets/example.json", label: "assets/example.json", context: "Run python scripts/prepare.py --output assets/example.json to prepare a sample." },
      { path: "references/format.md", label: "the format", context: "Compare with the format." },
    ]);
  });

  it("识别根目录文件与围栏命令中的显式路径，不读取或执行内容", () => {
    const guide = buildSkillUsageGuide("Read [schema](./schema.json) and `SKILL.md`.\n\n```sh\npython ./scripts/check.py references/input.csv\n```");
    expect(guide.resources.map(resource => resource.path)).toEqual(["schema.json", "scripts/check.py"]);
    expect(guide.resources[1].context).toBe("python ./scripts/check.py references/input.csv");
  });

  it.each([
    "../outside.md", "references/../secret.md", "%2e%2e/secret.md", "%252e%252e/secret.md",
    "/absolute.md", "C:/private/file.md", "\\\\server\\share\\file.md", "//example.com/file.md",
    "https://example.com/file.md", "javascript:alert(1)", "data:text/plain,secret.md", "file:///private/file.md",
  ])("拒绝穿越、绝对路径和 URL：%s", path => {
    expect(buildSkillUsageGuide(`[unsafe](${path})\n\n\`${path}\``).resources).toEqual([]);
  });

  it("图片、HTML 和普通文本中的路径不充当资源声明", () => {
    const guide = buildSkillUsageGuide("![preview](assets/preview.png)\n\n<img src=\"assets/raw.png\">\n\nA plain mention of scripts/guess.py and `example.com`.");
    expect(guide.resources).toEqual([]);
    expect(guide.excerpt).not.toContain("assets/raw.png");
    expect(guide.steps).toEqual([]);
  });

  it("不会从 URL 片段、链接标签或动态表达式中切出伪造的本地路径", () => {
    const guide = buildSkillUsageGuide("[`SKILL.md`](https://example.com/manual)\n\n`https://example.com/(secret.md)` `${scripts/guess.py}`");
    expect(guide.resources).toEqual([]);
  });

  it("同一段内同一路径去重，不丢弃不同语境中的再次引用", () => {
    const guide = buildSkillUsageGuide("Read [guide](references/a.md) and `references/a.md`.\n\nLater consult [guide](references/a.md) again.");
    expect(guide.resources).toHaveLength(2);
    expect(guide.resources[1].context).toBe("Later consult guide again.");
  });

  it("支持真实周报文档的任务、准备、步骤与预期产出，示例不会成为实际输入输出", () => {
    const guide = buildSkillUsageGuide(`## 适合什么任务
把零散记录整理成周报。
## 准备材料
- 本周工作要点。
## 使用步骤
1. 阅读[输入检查清单](references/input-checklist.md)，确认本周事实。
2. 先浏览[周报模板](templates/weekly-report.md)，再填入[起草提示词](prompts/draft.md)。
## 预期产出
一份 Markdown 周报。
## 示例
输入：这是示例材料。
产出：这是示例成品。
`);
    expect(guide.purpose).toBe("把零散记录整理成周报。");
    expect(guide.inputs).toEqual(["本周工作要点。"]);
    expect(guide.outputs).toEqual(["一份 Markdown 周报。"]);
    expect(guide.resources.every(resource => guide.steps.includes(resource.context))).toBe(true);
  });

  it("识别作者显式编号的步骤标题，注意事项不会混入步骤", () => {
    const guide = buildSkillUsageGuide(`## Step 2: inspect
Read carefully.
### Notes
Do not overwrite user files.
## Step 1: write
Write the report.
`);
    expect(guide.steps).toEqual(["Step 2: inspect", "Step 1: write"]);
  });

  it("空值和超长正文有稳定结果", () => {
    expect(buildSkillUsageGuide(" \n\n")).toEqual({ purpose: "", inputs: [], outputs: [], steps: [], stepDetails: [], routes: [], generatedFiles: [], commandGuide: null, principleGuide: null, outline: [], resources: [], excerpt: "", truncated: false });
    expect(buildSkillUsageGuide("文字".repeat(400)).excerpt).toHaveLength(601);
  });

  it("覆盖真实项目的工作流、顺序和产物标题及常见英文用法标题", () => {
    const guide = buildSkillUsageGuide("## 触发条件\n验收功能时使用。\n## 工作流\n1. 先采样。\n## 顺序\n1. 再检查。\n## 产物与结果\n证据与结论。\n## How to Use This Skill\n```bash\npython scripts/check.py --output report.md\necho example.com\n```");
    expect(guide.purpose).toBe("验收功能时使用。");
    expect(guide.outputs).toEqual(["证据与结论。"]);
    expect(guide.steps).toEqual(["先采样。", "再检查。", "python scripts/check.py --output report.md\necho example.com"]);
    expect(guide.resources.map(resource => resource.path)).toEqual(["scripts/check.py"]);
    expect(guide.steps).toContain(guide.resources[0].context);
  });

  it("暴露解析器的行数截断，不把摘录截短误报为解析截断", () => {
    expect(buildSkillUsageGuide("文字".repeat(400)).truncated).toBe(false);
    expect(buildSkillUsageGuide("## Steps\n" + "Read the source.\n\n".repeat(3000)).truncated).toBe(true);
  });

  it("导出的链接校验与资源提取共享词法边界", () => {
    expect(resolveSkillResourcePath("./references/manual.md#part")).toBe("references/manual.md");
    for (const path of ["../outside.md", "https://example.com/a.md", "$HOME/private.md", "~/secret.md", "scripts/"]) {
      expect(resolveSkillResourcePath(path)).toBeNull();
    }
  });

  it("显式字段和嵌套列表资源语境与指南条目精确对应", () => {
    const guide = buildSkillUsageGuide("**Input:** Read [input](references/input.md).\n**Output:** Follow [template](templates/output.md).\n\n## Steps\n1. Inspect the source.\n   - Consult [rules](references/rules.md).");
    expect(guide.inputs).toContain(guide.resources[0].context);
    expect(guide.outputs).toContain(guide.resources[1].context);
    expect(guide.steps).toContain(guide.resources[2].context);
  });

  it("显式步骤标题优先，路由表、示例及内部说明不生成额外步骤", () => {
    const guide = buildSkillUsageGuide(`## How to Use
Search specific domains using the CLI tool below.
## How to Use This Skill
Follow this workflow:
| Request | Route |
| --- | --- |
| Build a page | Step 1 then Step 2 |
### Step 2: inspect
Read [the checklist](references/check.md).
This paragraph explains the same step.
### Example
#### Step 9: sample only
Ignore this sample order.
### Step 1: generate
\`scripts/generate.py\` prepares the draft.
\`\`\`bash
python scripts/generate.py --output result.md
\`\`\`
`);
    expect(guide.steps).toEqual(["Step 2: inspect", "Step 1: generate"]);
    expect(guide.outline).toEqual([]);
    expect(guide.resources.map(resource => resource.path)).toEqual(["references/check.md", "scripts/generate.py", "scripts/generate.py"]);
    expect(guide.resources[0].context).toBe("Read the checklist. This paragraph explains the same step.");
    expect(guide.resources.map(ref => ref.step)).toEqual(["Step 2: inspect", "Step 1: generate", "Step 1: generate"]);
  });

  it("用法章节只有介绍性正文时保留作者提纲，不创建隐含步骤", () => {
    const guide = buildSkillUsageGuide("## Workflow\nThe commands below are optional depending on your project.\n\nRead the source for details.");
    expect(guide.steps).toEqual([]);
    expect(guide.outline).toEqual([{ title: "Workflow", text: "The commands below are optional depending on your project." }]);
  });

  it("When to Apply 保留正向适用说明，Skip 场景不计入用途", () => {
    const guide = buildSkillUsageGuide(`## When to Apply
Use for UI design decisions.
### Must Use
- Building a page.
### Recommended
- Reviewing a dashboard.
### Skip
- Editing backend-only configuration.
## Other
Unrelated notes.
`);
    expect(guide.purpose).toBe("Use for UI design decisions.\nBuilding a page.\nReviewing a dashboard.");
    expect(guide.purpose).not.toContain("backend");
  });

  it("没有步骤时用作者 H2 和首个正文组成提纲，不把自由章节造为流程", () => {
    const guide = buildSkillUsageGuide(`# Task Dock 产品体验审查
## 从入口走一遍真实任务
选一个代表性对象，沿正常入口走查。
后面的同段文字保留。

不重复收集第二段。
## 按问题调用专业 UI Skill
![图](assets/preview.png)
\`\`\`js
const sample = true;
\`\`\`
选最匹配的专业 Skill。
## 让结论能被复查
- 记录场景和证据。
## 空章节
`);
    expect(guide.steps).toEqual([]);
    expect(guide.outline).toEqual([
      { title: "从入口走一遍真实任务", text: "选一个代表性对象，沿正常入口走查。 后面的同段文字保留。" },
      { title: "按问题调用专业 UI Skill", text: "选最匹配的专业 Skill。" },
      { title: "让结论能被复查", text: "记录场景和证据。" },
    ]);
  });

  it("代码路径限于常规资源目录，明确 Markdown 文件链接仍保留", () => {
    const guide = buildSkillUsageGuide("Read `SKILL.md`, `package.json`, `docs/ARCHITECTURE.md`, `design-system/MASTER.md`, `sampler.ps1`, `references/rules.md`, and `templates/report.md`.\n\nRead [manifest](SKILL.md) and [project rules](docs/rules.md).");
    expect(guide.resources.map(resource => resource.path)).toEqual(["references/rules.md", "templates/report.md", "SKILL.md", "docs/rules.md"]);
  });

  it("明确链接允许空格文件名，同时拒绝编码 URL、绝对路径和带空格穿越", () => {
    expect(resolveSkillResourcePath("references/My%20Checklist.md#part")).toBe("references/My Checklist.md");
    expect(resolveSkillResourcePath("references/My Checklist.md")).toBe("references/My Checklist.md");
    expect(buildSkillUsageGuide("Read [checklist](references/My%20Checklist.md).").resources[0].path).toBe("references/My Checklist.md");
    for (const path of ["https%3A%2F%2Fexample.com/a.md", "%2Fabsolute.md", "%5C%5Cserver%5Cfile.md", "references/%2e%2e/secret.md", "references/..%20/secret.md", "%20%2Fabsolute.md", "%20https%3A%2F%2Fa.md"]) {
      expect(resolveSkillResourcePath(path)).toBeNull();
    }
  });
});
