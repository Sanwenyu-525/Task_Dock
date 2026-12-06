import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../../files/preview/markdownParse";
import { buildSkillPrincipleGuide, skillPrinciplesFromBlocks } from "./skillPrincipleGuide";
import { buildSkillUsageGuide } from "./skillUsageGuide";

const rules = `## House rules

| Rule | Instead |
| --- | --- |
| No gradients | Flat colour. A neutral scrim under text on a photo is the one exception. |
| No made-up proof | Use the client's actual evidence. |
`;

const page = `# Studio guide

## Page or app screen

Decide which work this is.

- **A page** is read and scrolled. It follows **the run** below.
- **An app screen** is worked in. Read **\`references/app-screens.md\`** whole; the page run does not apply.

When a request mixes both, build each with its own run and one shared palette and typeface.

## The run

Do these in order.

### 1. Read the brief

Read the whole project, including the existing forms and routes.

#### 1.1 Inventory detail

Keep the full content, not only the name.

### 2. Build

1. Choose tokens.
2. Build real states.

#### Example

Do not turn this example into another step.

### 3. Gate

Fix every FAIL. Defend a WARN unless the evidence says otherwise; a report may mention \`--allow\`.

${rules}

Three places keep their own conventions and are left alone by the inspector: real code, real tables,
and real interface fragments marked with data-ui.

Why these, honestly: the owner's taste is banned here without exception.

## Laws of the craft

Short form. Numbers are from the study unless marked as house style.

**Type**

- Body text uses full ink, with a readable line length.
- Load the chosen font before inspection.

**Space**

- Keep the page's equal outer margins. Do not manufacture empty space.

## Special cases

**An existing brand or design system.** Keep its assets. If its logo requires a banned device,
say so in the report and pass \`--allow <rule>\` for that rule only.

**Redesign, restyle or review of an existing page or app screen.**

1. **Record the before.** Inspect into a before folder and read what must survive.
2. **A review stops here.** Use \`references/critique.md\`, report measurements and the three changes.
3. **Keep what works.** A restyle keeps the layout; a redesign rebuilds sections inside the existing stack.
4. **Order of work.** Type, colour, frame, states, then stock components.
5. **Prove it.** Compare every width and click every link, form and menu.
`;

describe("buildSkillPrincipleGuide", () => {
  it("按明确成对规则表激活，不抢普通工作流、命令目录或文件目录", () => {
    expect(buildSkillPrincipleGuide("## Workflow\n1. Read.\n2. Write.")).toBeNull();
    expect(buildSkillPrincipleGuide("| File | Read it when |\n| --- | --- |\n| notes.md | Need context |\n")).toBeNull();
    expect(buildSkillUsageGuide("## How to Use\n### Step 1: Read\nRead the user's brief.").principleGuide).toBeNull();
    expect(buildSkillUsageGuide("| Commands | Description | Reference |\n| --- | --- | --- |\n| review | Review work | [Read](reference/review.md) |\n").principleGuide).toBeNull();
  });

  it("页面与应用分流保留作者语境和安全资源，同文档流程只给真实标题", () => {
    const guide = buildSkillPrincipleGuide(page)!;
    expect(guide.title).toBe("Studio guide");
    expect(guide.sourcePath).toBe("SKILL.md");
    expect(guide.applicability?.choices).toEqual([
      { label: "A page", text: "A page is read and scrolled. It follows the run below.", sourceHeading: "The run" },
      { label: "An app screen", text: "An app screen is worked in. Read references/app-screens.md whole; the page run does not apply.", referencePath: "references/app-screens.md" },
    ]);
    expect(guide.applicability?.notes.at(-1)).toContain("each with its own run");
    const unsafe = buildSkillPrincipleGuide(page.replace("references/app-screens.md", "../app-screens.md"))!;
    expect(unsafe.applicability?.choices[1].referencePath).toBeUndefined();
  });

  it("主步骤保持作者顺序，嵌套标题和有序清单保留为该步正文", () => {
    const workflow = buildSkillPrincipleGuide(page)!.workflows[0];
    expect(workflow.title).toBe("The run");
    expect(workflow.steps.map(step => step.title)).toEqual(["1. Read the brief", "2. Build", "3. Gate"]);
    expect(workflow.steps[0].text).toContain("#### 1.1 Inventory detail\n\nKeep the full content");
    expect(workflow.steps[1].text).toBe("1. Choose tokens.\n2. Build real states.");
    expect(workflow.steps[2].text).toContain("Fix every FAIL.");
  });

  it("已有页面流程追溯到父章节，明确审查在第二步停止", () => {
    const flow = buildSkillPrincipleGuide(page)!.workflows[1];
    expect(flow.sourceHeading).toBe("Special cases");
    expect(flow.title).toBe("Redesign, restyle or review of an existing page or app screen.");
    expect(flow.steps).toHaveLength(5);
    expect(flow.steps[1]).toMatchObject({ number: "2", title: "A review stops here.", stopFor: "review" });
    expect(flow.steps[2].text).toContain("A restyle keeps the layout; a redesign rebuilds sections");
    expect(flow.steps[4].text).toContain("every link, form and menu");
    const chinese = `${rules}\n## 特殊情况\n\n**已有页面审查流程**\n\n1. **记录现状。** 先读代码。\n2. **只审查在此停止。** 报告发现。\n`;
    expect(buildSkillPrincipleGuide(chinese)!.workflows[0].steps[1].stopFor).toBe("review");
  });

  it("规则、工艺建议及真正例外分别保留，不从普通步骤或建议中的 unless 推断例外", () => {
    const guide = buildSkillPrincipleGuide(page)!;
    expect(guide.ruleGroups[0]).toMatchObject({ title: "House rules", kind: "rule", headers: ["Rule", "Instead"] });
    expect(guide.guidance.map(group => [group.title, group.kind])).toEqual([
      ["Laws of the craft", "guidance"], ["Type", "guidance"], ["Space", "guidance"],
    ]);
    expect(guide.guidance[1].sourceHeading).toBe("Laws of the craft");
    expect(guide.guidance[1].items).toHaveLength(2);
    expect(guide.guidance[2].items).toHaveLength(1);
    expect(guide.guidance[1].paragraphs).toEqual([]);
    expect(guide.exceptions.map(item => item.title)).toEqual(["No gradients", "House rules", "An existing brand or design system."]);
    expect(guide.exceptions[2]).toMatchObject({ sourceHeading: "Special cases" });
    expect(guide.exceptions[2].text).toContain("for that rule only");
    expect(guide.exceptions.every(item => !["3. Gate", "Laws of the craft"].includes(item.title))).toBe(true);
  });

  it("应用手册独立保留允许条件、禁止规则和建议，应用七问不变成网页评分流程", () => {
    const app = `# App screens

## 1. When this applies

An app screen is worked in, rather than read.

- dashboards and admin;
- builders and editors.

## 2. The run for an app screen

### 2.1 Inventory

**Data that tells the truth** (house rules, from testing).

- Totals are computed from their rows.

### 2.7 The check

\`\`\`bash
node <skill>/scripts/inspect.mjs --app <url>
\`\`\`

The picture and motion caps in critique.md are page rules and do not apply here.

1. Is the question answered first?
2. Do edges align?
3. Is colour on data?
4. Do numbers add up?
5. Are zero and missing values different?
6. Does each swatch match its mark?
7. Does the phone still answer the question?

Fix the worst three and inspect again. Defend a WARN unless evidence says otherwise.

### 2.8 Report

Tell the user any check you allowed, for example --allow icon-chips.

## 13. House rules for app screens

These relax with limits.

| Allowed on app screens | Limit |
| --- | --- |
| Borders | One quiet border, or a shadow, never both. |

Still banned, as on pages, and checked:

| Banned | Instead |
| --- | --- |
| Invented data | Compute from the dataset. |

## 14. Tells of generated dashboards

| Tell | What replaces it |
| --- | --- |
| Empty chrome | Product substance, unless the real state is empty. |
`;
    const guide = buildSkillPrincipleGuide(app, "references/app-screens.md")!;
    expect(guide.ruleGroups.map(group => group.kind)).toEqual(["allowance", "rule", "guidance"]);
    expect(guide.ruleGroups[0].title).toBe("13. House rules for app screens");
    expect(guide.ruleGroups[0].pairs[0].alternative).toBe("One quiet border, or a shadow, never both.");
    expect(guide.guidance[0]).toMatchObject({ title: "Data that tells the truth", kind: "rule", sourceHeading: "2.1 Inventory" });
    expect(guide.checks[0].title).toBe("2.7 The check");
    expect(guide.checks[0].questions).toHaveLength(7);
    expect(guide.checks[0].paragraphs[0]).toContain("page rules and do not apply here");
    expect(guide.workflows[0].steps.map(step => step.number)).toEqual(["2.1", "2.7", "2.8"]);
    expect(guide.workflows[0].steps[1].text).toContain("```bash\nnode <skill>/scripts/inspect.mjs --app <url>\n```");
    expect(guide.exceptions).toEqual([]);
    expect(guide.guidance.some(group => group.title === "Laws of the craft")).toBe(false);
  });

  it("长规则条件、段落软换行和额外条件列完整保留，CRLF由共享AST处理", () => {
    const condition = "Keep every qualification. ".repeat(40) + "Only this single use is allowed.";
    const doc = `# Rules\n\n## House rules\n\n| Rule | Instead | Condition |\n| --- | --- | --- |\n| One rule | One alternative. | ${condition} |\n\n## Laws of the craft\n\n**Type**\n\n- A long first line\n  followed by a second line with an essential condition.\n`;
    const guide = buildSkillPrincipleGuide(doc.replace(/\n/g, "\r\n"))!;
    expect(guide.ruleGroups[0].pairs[0].alternative).toBe(`One alternative.\nCondition: ${condition}`);
    expect(guide.guidance[0].items[0]).toBe("A long first line\nfollowed by a second line with an essential condition.");
  });

  it("复用已解析blocks并透传预算状态，无规则候选时仍返回null", () => {
    const parsed = parseMarkdown(rules);
    expect(skillPrinciplesFromBlocks(parsed.blocks, "rules.md", true)).toMatchObject({ sourcePath: "rules.md", truncated: true });
    expect(skillPrinciplesFromBlocks([], "empty.md", true)).toBeNull();
    expect(buildSkillUsageGuide(rules).principleGuide).toEqual(buildSkillPrincipleGuide(rules));
  });
});
