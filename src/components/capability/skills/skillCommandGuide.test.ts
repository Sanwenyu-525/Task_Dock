import { describe, expect, it } from "vitest";
import { buildSkillCommandGuide, buildSkillCommandManual, skillCommandsFromBlocks } from "./skillCommandGuide";
import { buildSkillUsageGuide } from "./skillUsageGuide";
import { parseMarkdown } from "../../files/preview/markdownParse";

const directory = [
  "## Commands",
  "| Command | Category | Description | Reference |",
  "| --- | --- | --- | --- |",
  "| `review [target]` | Evaluate | Review user experience | [Web review](reference/review.md) · native: [Native review](reference/review.native.md) |",
  "| `audit [target]` | Evaluate | Check measurable implementation quality | [Audit](reference/audit.md) |",
  "| `layout [target]` | Refine | Fix spacing and hierarchy | [Layout](reference/layout.md) |",
  "| `clarify [target]` | Fix | Improve labels and messages | [Copy](reference/clarify.md) |",
  "| `harden [target]` | Fix | Handle errors and edge cases | [Reliability](reference/harden.md) |",
  "| `polish [target]` | Finish | Final quality pass | [Finish](reference/polish.md) |",
  "| `old [target]` | Refine | Deprecated alias | [Old](reference/old.md) |",
  "| `blocked` | Fix | Disabled by policy | [Blocked](reference/blocked.md) |",
  "| `remote` | Fix | External documentation | [Remote](https://example.com/manual.md) · [Escape](../other.md) |",
  "| `review [target]` | Duplicate group | Duplicate row | [Web review](reference/review.md) |",
].join("\n");

const manualText = [
  "### Purpose",
  "Review the interface and document the findings before making changes.",
  "## Generate Report",
  "### Health Score",
  "| Aspect | Score | Evidence |",
  "| --- | --- | --- |",
  "| Clarity | ? | Observed issue |",
  "### Findings",
  "- **Location**: Name the affected component.",
  "- **Recommendation**: Explain the change and impact.",
  "## Recommended Actions",
  "Order by the user's stated priorities first, then by impact.",
  "Only recommend commands from: /studio layout, /studio clarify. End with /studio polish as the final step if any fixes were recommended.",
  "",
  "| Finding | Command | Why |",
  "| --- | --- | --- |",
  "| Crowded content | `layout` | Restore hierarchy |",
  "| Unclear errors | `clarify` | Explain recovery |",
  "",
  "Use `/studio harden` for error and edge states.",
  "Re-run `/studio review` after fixes.",
  "Look up `/studio audit` in the reference docs.",
  "Do not run `/studio blocked` or `/studio old`.",
  "Use `/studio remote` if needed.",
  "Ordinary words like layout and harden are not command invocations.",
  "> Use /studio layout as a quoted sentence.",
  "Read [the native guide](review.native.md).",
  "## Example",
  "Use `/studio clarify` for this fictional example.",
].join("\n");

describe("Skill 命令目录与手册证据", () => {
  it("按作者分类提取目录，重复命令合并且保留第二个 scoped 变体的标签", () => {
    const guide = buildSkillCommandGuide(directory)!;
    expect(guide.commands).toHaveLength(9);
    expect(guide.groups).toEqual(["Evaluate", "Refine", "Fix", "Finish"]);
    expect(guide.commands[0]).toMatchObject({ id: "review", command: "review [target]", group: "Evaluate", description: "Review user experience" });
    expect(guide.commands[0].references).toEqual([
      { path: "reference/review.md", label: "Web review" },
      { path: "reference/review.native.md", label: "Native review", scope: "native" },
    ]);
    expect(guide.commands.find(command => command.id === "remote")!.references).toEqual([]);
    expect(guide.commands.find(command => command.id === "old")!.status).toBe("deprecated");
    expect(guide.commands.find(command => command.id === "blocked")!.status).toBe("disabled");
  });

  it("无分组无标题、空分类和重复ID跨组时 groups 与实际命令始终一致", () => {
    const bare = "| Operation | Purpose | Guide |\n| --- | --- | --- |\n| `review` | Review the surface | [Guide](review.md) |";
    const guide = buildSkillCommandGuide(bare)!;
    expect(guide.groups).toEqual(["未分组"]);
    expect(guide.commands[0].group).toBe(guide.groups[0]);
    const blank = buildSkillCommandGuide("## Toolbox\n| Command | Group | Description | Reference |\n| --- | --- | --- | --- |\n| `review` | | Review | [Guide](review.md) |\n| `review` | Unused | Duplicate | [Guide](review.md) |")!;
    expect(blank.groups).toEqual(["Toolbox"]);
    expect(blank.groups.every(group => blank.commands.some(command => command.group === group))).toBe(true);
    expect(skillCommandsFromBlocks(parseMarkdown(bare).blocks)).toEqual(guide);
  });

  it("从所选手册提取真实报告结构与作者排序，允许清单不吸收同段收尾动作", () => {
    const guide = buildSkillCommandGuide(directory)!;
    const manual = buildSkillCommandManual(manualText, guide.commands, "reference/review.md");
    expect(manual.purpose).toBe("Review the interface and document the findings before making changes.");
    expect(manual.reportSections.map(section => section.title)).toEqual(["Generate Report", "Health Score", "Findings"]);
    expect(manual.reportSections[1].tables).toEqual([{ headers: ["Aspect", "Score", "Evidence"], rows: [["Clarity", "?", "Observed issue"]] }]);
    expect(manual.reportSections[2].items).toEqual(["Location: Name the affected component.", "Recommendation: Explain the change and impact."]);
    expect(manual.allowedCommandIds).toEqual(["layout", "clarify"]);
    expect(manual.priority).toBe("Order by the user's stated priorities first, then by impact.");
    expect(manual.references).toContainEqual({ path: "reference/review.native.md", label: "the native guide" });
  });

  it("动作推荐表、明确操作、收尾、复查与引用语境彼此独立，不生成执行步骤", () => {
    const manual = buildSkillCommandManual(manualText, buildSkillCommandGuide(directory)!.commands);
    expect(manual.actions).toContainEqual({ context: "Use /studio harden for error and edge states.", commandIds: ["harden"], kind: "recommendation", sourceHeading: "Recommended Actions" });
    expect(manual.actions).toContainEqual({ context: "Crowded content — layout — Restore hierarchy", commandIds: ["layout"], kind: "recommendation", sourceHeading: "Recommended Actions" });
    expect(manual.actions.filter(action => action.kind === "closing").map(action => action.commandIds)).toEqual([["polish"]]);
    expect(manual.actions.filter(action => action.kind === "review").map(action => action.commandIds)).toEqual([["review"]]);
    expect(manual.actions.find(action => action.context.startsWith("Look up"))!.kind).toBe("reference");
    expect(manual.actions.find(action => action.context.includes("quoted sentence"))!.kind).toBe("reference");
    expect(manual.actions.some(action => action.commandIds.some(id => ["blocked", "old", "remote"].includes(id)))).toBe(false);
    expect(manual.actions.some(action => action.context.includes("fictional example") || action.context.startsWith("Ordinary words"))).toBe(false);
    expect(buildSkillUsageGuide(directory).steps).toEqual([]);
  });

  it("不把链接标签、URL、代码文件名和另一个句子的普通词当作操作", () => {
    const commands = buildSkillCommandGuide(directory)!.commands;
    const manual = buildSkillCommandManual('Use `/studio harden`. The word harden has a normal meaning. Read `harden.md`. Use [`/studio clarify`](https://example.com). Visit https://example.com/layout.', commands);
    expect(manual.actions).toEqual([{ context: "Use /studio harden.", commandIds: ["harden"], kind: "recommendation", sourceHeading: "" }]);
  });

  it("引文可以保留作者明确的复查提示，但不会成为顺序动作", () => {
    const manual = buildSkillCommandManual("## Recommended Actions\n> Re-run /studio audit after fixing the issues.\n", buildSkillCommandGuide(directory)!.commands);
    expect(manual.actions[0].kind).toBe("review");
    expect(manual.allowedCommandIds).toEqual([]);
    expect(manual.priority).toBe("");
  });

  it("scoped链接拒绝跨包、URL及编码逃逸，支持安全空格文件名", () => {
    const text = "| Command | Category | Description | Reference |\n| --- | --- | --- | --- |\n| `review` | Evaluate | Review | [Local](Guide%20One.md) · native: [Native](Guide%20Native.md) · [Escape](%252e%252e/out.md) · [URL](https%3A%2F%2Fexample.com/a.md) |";
    expect(buildSkillCommandGuide(text, "reference/index.md")!.commands[0].references).toEqual([
      { path: "reference/Guide One.md", label: "Local" },
      { path: "reference/Guide Native.md", label: "Native", scope: "native" },
    ]);
  });

  it("普通Skill和示例命令表保持旧指南回退，缺失字段不伪造", () => {
    const ordinary = buildSkillUsageGuide("## 使用步骤\n1. 阅读材料。\n2. 交付报告。\n");
    expect(ordinary.commandGuide).toBeNull();
    expect(ordinary.steps).toEqual(["阅读材料。", "交付报告。"]);
    expect(buildSkillCommandGuide("# Example\n" + directory)).toBeNull();
    expect(buildSkillCommandManual("Custom instructions.", [])).toMatchObject({ purpose: "Custom instructions.", reportSections: [], actions: [], allowedCommandIds: [], priority: "" });
  });
});
