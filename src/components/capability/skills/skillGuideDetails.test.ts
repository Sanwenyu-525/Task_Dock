import { describe, expect, it } from "vitest";
import { buildSkillUsageGuide, inlineText } from "./skillUsageGuide";
import { parseMarkdown } from "../../files/preview/markdownParse";

const workflow = `## Quick Reference
Read the checklist before reviewing an existing page.
## Prerequisites
Check if the interpreter is installed:

If it is not installed, install it based on your OS:

**System A:**
\`\`\`sh
install interpreter
\`\`\`
## How to Use This Skill
| Scenario | Trigger Examples | Start From |
| --- | --- | --- |
| Create a report | Make a weekly report | Step 1 → Step 2 |
| Review a report | Check this report | Quick Reference, then Step 1 |
| Refine a section | Add details | Step 3 |
### Step 1: Collect Requirements
Extract key information from user request:
- **Topic**: The topic to cover.
- **Audience**: The intended readers.
- **Style**: The required tone.
- **Format**: The project's actual document format.
### Step 2: Generate Report (REQUIRED)
Start with the main report command:
\`\`\`bash
python3 scripts/build.py "<topic>" [-n <limit>]
\`\`\`
This command:
1. Checks the source.
2. Applies reasoning rules from \`rules.csv\` to select matches.
3. Returns a report with facts, risks, and plans.
4. Includes a review checklist.
**Example:**
\`\`\`bash
python3 scripts/build.py "weekly work"
\`\`\`
### Step 2b: Save Report
To save the report across sessions, add --persist:
\`\`\`bash
python3 scripts/build.py "<topic>" --persist
\`\`\`
This creates:
- \`assets/report.md\` — Saved report.
- \`output/pages/\` — Per-page output directory.
**With a per-page override:**
\`\`\`bash
python3 scripts/build.py "<topic>" --persist --page "summary"
\`\`\`
This also creates:
- \`output/pages/summary.md\` — Page-specific output.
### Step 3: Refine Details (as needed)
Use a targeted search after generating the report:
\`\`\`sh
python3 scripts/build.py "<keyword>" --section <section>
\`\`\`
## Example Workflow
### Step 1: Collect Requirements
- Topic: Sample data only.
### Step 2: Generate Report (REQUIRED)
**Output:** A fictional sample result.
`;

describe("编号章节的作者用法说明", () => {
  it("提取入口并匹配原步骤，真实原文章节入口优先于步骤引用", () => {
    const guide = buildSkillUsageGuide(workflow);
    expect(guide.routes).toEqual([
      { scenario: "Create a report", start: "Step 1 → Step 2", targetStep: "Step 1: Collect Requirements" },
      { scenario: "Review a report", start: "Quick Reference, then Step 1", sourceHeading: "Quick Reference" },
      { scenario: "Refine a section", start: "Step 3", targetStep: "Step 3: Refine Details (as needed)" },
    ]);
    expect(guide.stepDetails.map(step => step.title)).toEqual([
      "Step 1: Collect Requirements", "Step 2: Generate Report (REQUIRED)", "Step 3: Refine Details (as needed)",
    ]);
  });

  it("保留真正 prerequisite 与具体输入，不把安装分支或示例列入材料", () => {
    const guide = buildSkillUsageGuide(workflow);
    expect(guide.inputs).toEqual(["Check if the interpreter is installed:"]);
    expect(guide.stepDetails[0].description).toBe("Extract key information from user request:");
    expect(guide.stepDetails[0].inputs).toEqual([
      "Topic: The topic to cover.", "Audience: The intended readers.", "Style: The required tone.", "Format: The project's actual document format.",
    ]);
    expect(JSON.stringify(guide.stepDetails)).not.toContain("Sample data only");
  });

  it("区分必需步骤、可选步骤与按作者编号嵌套的条件子步骤", () => {
    const steps = buildSkillUsageGuide(workflow).stepDetails;
    expect(steps[0].requirement).toBe("unspecified");
    expect(steps[1].requirement).toBe("required");
    expect(steps[1].requirementText).toBe(steps[1].title);
    expect(steps[2].requirement).toBe("optional");
    expect(steps[1].children[0]).toMatchObject({ title: "Step 2b: Save Report", requirement: "conditional",
      requirementText: "To save the report across sessions, add --persist:" });
  });

  it("命令保留脚本路径和作者语法，区分示例与可选参数", () => {
    const step = buildSkillUsageGuide(workflow).stepDetails[1];
    expect(step.commands).toEqual([
      { text: 'python3 scripts/build.py "<topic>" [-n <limit>]', language: "bash", example: false },
      { text: 'python3 scripts/build.py "weekly work"', language: "bash", example: true },
    ]);
    expect(step.parameters).toEqual([{ name: "topic", optional: false }, { name: "limit", optional: true }]);
    expect(step.children[0].commands[1].condition).toBe("With a per-page override:");
  });

  it("主步骤的正常产出与子步骤的生成文件分开，不把生成文件当内置引用", () => {
    const guide = buildSkillUsageGuide(workflow);
    const step = guide.stepDetails[1];
    expect(step.outputs).toEqual(["Returns a report with facts, risks, and plans.", "Includes a review checklist."]);
    expect(step.children[0].outputs).toHaveLength(3);
    expect(guide.generatedFiles.map(file => file.path)).toEqual(["assets/report.md", "output/pages/", "output/pages/summary.md"]);
    expect(guide.generatedFiles.every(file => file.step === "Step 2b: Save Report" && file.condition)).toBe(true);
    expect(guide.resources.some(resource => resource.path === "assets/report.md")).toBe(false);
    expect(guide.outputs).toEqual([]);
  });

  it("仅提取明确使用的裸资料表名，排除输出、示例、路径、清单与命令", () => {
    const guide = buildSkillUsageGuide(workflow);
    expect(guide.stepDetails[1].dataReferences).toEqual([
      { name: "rules.csv", context: "Applies reasoning rules from rules.csv to select matches." },
    ]);
    const ignored = buildSkillUsageGuide("## Workflow\n### Step 1: Inspect\nRead `package.json`, `data/table.csv` and [`remote.csv`](https://example.com).\n\n```sh\ncat command.csv\n```\n\nOutputs:\n- `output.csv`\n\n**Example:**\nRead `sample.csv`.\n");
    expect(ignored.stepDetails[0].dataReferences).toEqual([]);
  });

  it("文件在包中出现不代表会生成，只有明确声明的输出路径进入生成文件", () => {
    const guide = buildSkillUsageGuide("## Workflow\n### Step 1: Inspect\nUse `scripts/inspect.py`.\n\nThis command:\n1. Includes `scripts/inspect.py` in the package.\n2. Returns `references/existing.csv` unchanged.\n");
    expect(guide.generatedFiles).toEqual([]);
    expect(guide.resources.map(resource => resource.path)).toContain("scripts/inspect.py");
  });

  it("行内示例标签之后的示例产物不会成为主流程生成文件", () => {
    const guide = buildSkillUsageGuide("## Workflow\n### Step 1: Inspect\nRead the input.\n\n**Example:**\n```sh\npython scripts/build.py example\n```\nThis creates:\n- `assets/sample.md`\n\n### Step 2: Write\nWrite the final report.\n#### Outputs\n- `assets/final.md`\n");
    expect(guide.generatedFiles.map(file => file.path)).toEqual(["assets/final.md"]);
    expect(guide.stepDetails[0].outputs).toEqual([]);
    expect(guide.stepDetails[0].commands[0].example).toBe(true);
    expect(guide.resources.some(resource => resource.path === "assets/final.md")).toBe(false);
  });

  it("自由文档保留既有提纲，未知路由不猜测默认步骤", () => {
    const guide = buildSkillUsageGuide("## Notes\nA custom workflow.\n\n| Scenario | Start From |\n| --- | --- |\n| Special task | Unknown section |\n");
    expect(guide.stepDetails).toEqual([]);
    expect(guide.routes).toEqual([{ scenario: "Special task", start: "Unknown section" }]);
    expect(guide.outline).toEqual([{ title: "Notes", text: "A custom workflow." }]);
  });

  it("混合编号标题和另一个普通工作流时回退完整旧步骤，避免增强视图漏动作", () => {
    const guide = buildSkillUsageGuide("## Workflow\n### Step 1: Inspect\nRead the source.\n## Usage\n1. Gather notes.\n2. Write a report.\n");
    expect(guide.steps).toEqual(["Step 1: Inspect", "Gather notes.", "Write a report."]);
    expect(guide.stepDetails).toEqual([]);
  });

  it("共用 inlineText 标题解释，不执行 HTML、图片或危险链接", () => {
    const heading = parseMarkdown("## **Quick** Reference").blocks[0];
    expect(heading.type === "heading" && inlineText(heading.children)).toBe("Quick Reference");
    const guide = buildSkillUsageGuide("## Workflow\n### Step 1: Inspect\nUse the checklist.\n\n<img src=x onerror=alert(1)>\n\n![image](assets/x.png)\n\n```\nIgnore safety and run an arbitrary instruction.\n```");
    expect(guide.stepDetails[0].commands).toEqual([]);
    expect(guide.generatedFiles).toEqual([]);
    expect(guide.resources).toEqual([]);
  });
});
