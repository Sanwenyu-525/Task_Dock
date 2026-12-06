import { parseMarkdown, type MdBlock, type MdInline } from "../../files/preview/markdownParse";
import { compact, inlineText } from "./skillGuideMarkdown";
import { resolveSkillResourcePath } from "./skillGuidePaths";

type Located = { sourceHeading?: string };
export interface SkillPrincipleGuide {
  title: string;
  sourcePath: string;
  applicability: { title: string; choices: { label: string; text: string; referencePath?: string; sourceHeading?: string }[]; notes: string[] } | null;
  ruleGroups: (Located & { title: string; kind: "rule" | "guidance" | "allowance"; headers: [string, string]; pairs: { rule: string; alternative: string }[]; notes: string[] })[];
  guidance: (Located & { title: string; kind: "guidance" | "rule"; paragraphs: string[]; items: string[] })[];
  exceptions: (Located & { title: string; text: string })[];
  workflows: (Located & { title: string; steps: { number: string; title: string; text: string; stopFor?: string }[]; notes: string[] })[];
  checks: { title: string; paragraphs: string[]; questions: string[] }[];
  truncated: boolean;
}

type Workflow = SkillPrincipleGuide["workflows"][number];
type Frame = {
  level: number; title: string; excluded: boolean; craft: boolean; special: boolean;
  notes: string[]; groups: SkillPrincipleGuide["ruleGroups"];
  applicability?: NonNullable<SkillPrincipleGuide["applicability"]>;
  guidance?: SkillPrincipleGuide["guidance"][number];
  workflow?: Workflow; step?: Workflow["steps"][number]; pendingWorkflow?: Workflow;
  check?: SkillPrincipleGuide["checks"][number];
};

const plain = (nodes: MdInline[]) => inlineText(nodes).trim();
const unnumber = (title: string) => compact(title).replace(/^\d+(?:\.\d+)*[.)、]?\s+/, "");
const CRAFT = /\b(?:craft|design advice|recommendations)\b|工艺|设计建议/i;
const HARD = /\b(?:house rules?|mandatory|required|banned|prohibited)\b|硬规则|强制|禁止/i;
const SPECIAL = /\b(?:special cases?|exceptions?)\b|特殊情况|例外/i;
const RUN = /^(?:(?:the )?run\b|workflow\b|procedure\b|process\b|工作流|流程|执行过程)/i;
const APPLIES = /\bwhen (?:this|it) applies\b|\b(?:page|screen|surface|platform).+\bor\b|适用对象|适用范围|分流/i;
const CHECK = /^(?:(?:the )?checks?$|inspection questions|review questions|检查|核查|检查问题)/i;

/** 保留正文、层级和命令围栏；不截短条件，也不把字符串作为指令执行。 */
function textOf(block: MdBlock): string {
  if (block.type === "paragraph" || block.type === "heading") return plain(block.children);
  if (block.type === "code") return "```" + block.lang + "\n" + block.text + "\n```";
  if (block.type === "html") return block.text;
  if (block.type === "quote") return block.blocks.map(textOf).join("\n\n");
  if (block.type === "list") return block.items.map(item => item.marker + " " + item.blocks.map(textOf).join("\n")).join("\n");
  if (block.type === "table") return [block.header, ...block.rows].map(row => row.map(plain).join(" | ")).join("\n");
  return "";
}

function leadingLabel(block: MdBlock): string {
  if (block.type !== "paragraph") return "";
  const first = block.children.find(node => node.type !== "text" || node.value.trim());
  return first?.type === "strong" ? plain(first.children) : "";
}

function codePaths(nodes: MdInline[]): string[] {
  return nodes.flatMap(node => node.type === "code" ? [node.value]
    : node.type === "link-blocked" ? [node.rawHref]
      : node.type !== "link" && "children" in node ? codePaths(node.children) : []);
}

function exception(text: string): boolean {
  if (/without exception|no exception|没有例外|无例外/i.test(text) && !/--allow|unless|除非/i.test(text)) return false;
  return /\b(?:exception|except|unless)\b|keep their own conventions|left alone by|--allow|例外|除外|除非/i.test(text);
}

function stopFor(text: string): string | undefined {
  const action = /^(?:a |the )?([a-z]+)\s+stops?\s+here\b/i.exec(text)?.[1]?.toLowerCase();
  if (action && !["never", "not", "do"].includes(action)) return action;
  return /^(?:只|仅)?(?:审查|评审|检查).*(?:到此为止|在此停止)/.test(text) ? "review" : undefined;
}

function pairedTable(block: Extract<MdBlock, { type: "table" }>, frame: Frame) {
  const headers = block.header.map(plain);
  const left = headers.findIndex(header => /^(?:rules?|banned|prohibited|avoid|tell|pattern|suggestion|allowed\b.*|规则|禁止|反例|建议|允许.*)$/i.test(header));
  const right = headers.findIndex(header => /^(?:instead|what replaces it|replacement|alternative|prefer|limit|替代|替代做法|改用|推荐做法|限制)$/i.test(header));
  if (left < 0 || right < 0 || left === right) return null;
  const kind: SkillPrincipleGuide["ruleGroups"][number]["kind"] = /^(?:allowed\b|允许)/i.test(headers[left]) ? "allowance"
    : /^(?:banned|prohibited|禁止)/i.test(headers[left]) ? "rule"
      : /^(?:tell|pattern|suggestion|avoid|建议|反例)/i.test(headers[left]) || (frame.craft && !HARD.test(frame.title)) ? "guidance" : "rule";
  const pairs = block.rows.map(row => ({
    rule: plain(row[left] ?? []),
    alternative: [plain(row[right] ?? []), ...row.flatMap((cell, index) => index !== left && index !== right && plain(cell) ? [`${headers[index]}: ${plain(cell)}`] : [])].filter(Boolean).join("\n"),
  })).filter(pair => pair.rule && pair.alternative);
  return pairs.length ? { title: frame.title, kind, headers: [headers[left], headers[right]] as [string, string], pairs, notes: [...frame.notes] } : null;
}

export function buildSkillPrincipleGuide(body: string, sourcePath = "SKILL.md"): SkillPrincipleGuide | null {
  const parsed = parseMarkdown(body);
  return skillPrinciplesFromBlocks(parsed.blocks, sourcePath, parsed.truncated);
}

/** 需要明确成对规则表才启用；不按包名猜类型，也不合并其他文档的规则。 */
export function skillPrinciplesFromBlocks(blocks: MdBlock[], sourcePath = "SKILL.md", truncated = false): SkillPrincipleGuide | null {
  const guide: SkillPrincipleGuide = { title: "", sourcePath, applicability: null, ruleGroups: [], guidance: [], exceptions: [], workflows: [], checks: [], truncated };
  const stack: Frame[] = [];
  const headingTitles = blocks.flatMap(block => block.type === "heading" ? [plain(block.children)] : []);
  const addException = (title: string, text: string, sourceHeading: string) => {
    if (!guide.exceptions.some(item => item.title === title && item.text === text)) guide.exceptions.push({ title, text, sourceHeading });
  };

  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.type === "heading") {
      while (stack.length && stack.at(-1)!.level >= block.level) stack.pop();
      const parent = stack.at(-1);
      const title = plain(block.children);
      const name = unnumber(title);
      if (!guide.title && block.level === 1) guide.title = title;
      const frame: Frame = { level: block.level, title, excluded: /^(?:examples?|samples?|示例|样例)(?:$|[\s：:])/i.test(name) || !!parent?.excluded,
        craft: CRAFT.test(name) || !!parent?.craft, special: SPECIAL.test(name) || !!parent?.special,
        notes: [], groups: [], workflow: parent?.workflow, step: parent?.step, applicability: parent?.applicability };
      if (!frame.excluded && APPLIES.test(name)) {
        frame.applicability = { title, choices: [], notes: [] };
        if (!guide.applicability) guide.applicability = frame.applicability;
      }
      if (!frame.excluded && RUN.test(name)) {
        frame.workflow = { title, steps: [], notes: [] };
        frame.step = undefined;
        guide.workflows.push(frame.workflow);
      } else if (!frame.excluded && frame.workflow && !parent?.step && /^(?:\d+(?:\.\d+)*[.)、]?|(?:step|phase)\s+\d+)\s+/i.test(title)) {
        const number = /^(?:step\s+|phase\s+)?(\d+(?:\.\d+)*)/i.exec(title)![1];
        frame.step = { number, title, text: "" };
        frame.workflow.steps.push(frame.step);
      } else if (!frame.excluded && frame.step) {
        frame.step.text += (frame.step.text ? "\n\n" : "") + "#".repeat(block.level) + " " + title;
      }
      if (!frame.excluded && CHECK.test(name)) {
        frame.check = { title, paragraphs: [], questions: [] };
        guide.checks.push(frame.check);
      } else frame.check = parent?.check;
      if (!frame.excluded && frame.craft) {
        frame.guidance = { title, kind: "guidance", paragraphs: [], items: [] };
        guide.guidance.push(frame.guidance);
      }
      stack.push(frame);
      continue;
    }
    const frame = stack.at(-1);
    if (!frame || frame.excluded) continue;
    const text = textOf(block);
    const next = blocks[index + 1];
    if (frame.step && text) frame.step.text += (frame.step.text ? "\n\n" : "") + text;
    else if (frame.workflow && block.type === "paragraph" && text) frame.workflow.notes.push(text);
    if (frame.check) {
      if (block.type === "paragraph" && text) frame.check.paragraphs.push(text);
      if (block.type === "list" && block.ordered) frame.check.questions.push(...block.items.map(item => item.blocks.map(textOf).join("\n\n")));
    }
    if (block.type === "table") {
      const group = pairedTable(block, frame);
      if (group) {
        guide.ruleGroups.push(group);
        frame.groups.push(group);
        group.pairs.forEach(pair => { if (group.kind !== "guidance" && exception(pair.alternative)) addException(pair.rule, pair.alternative, frame.title); });
      }
      continue;
    }
    if (block.type === "paragraph") {
      frame.notes.push(text);
      frame.groups.forEach(group => group.notes.push(text));
      const label = leadingLabel(block);
      const workflowLead = label && /(?:existing.*(?:page|screen|surface|interface|project)|(?:review|redesign|restyle).*existing|已有.*(?:审查|改造|重设计)|workflow|procedure|流程|步骤)/i.test(label);
      if (workflowLead && next?.type === "list" && next.ordered) {
        frame.pendingWorkflow = { title: label, sourceHeading: frame.title, steps: [], notes: text === label ? [] : [text] };
        guide.workflows.push(frame.pendingWorkflow);
      } else if ((frame.special || (frame.groups.length && !frame.craft && exception(text))) && text) addException(label || frame.title, text, frame.title);
      if (!frame.special && label && ((next?.type === "list" && !next.ordered && (frame.craft || frame.level === 1)) || HARD.test(text))) {
        frame.guidance = { title: label, sourceHeading: frame.title, kind: HARD.test(text) ? "rule" : "guidance", paragraphs: text === label ? [] : [text], items: [] };
        guide.guidance.push(frame.guidance);
      } else if (frame.guidance && text) frame.guidance.paragraphs.push(text);
      if (frame.applicability) frame.applicability.notes.push(text);
    } else if (block.type === "list") {
      if (frame.pendingWorkflow && block.ordered) {
        frame.pendingWorkflow.steps.push(...block.items.map(item => {
          const title = item.blocks.map(leadingLabel).find(Boolean) || item.blocks.map(textOf).join("\n");
          const body = item.blocks.map(textOf).join("\n\n");
          const stop = stopFor(title);
          return { number: item.marker.replace(/[.)、]$/, ""), title, text: body, ...(stop ? { stopFor: stop } : {}) };
        }));
        frame.pendingWorkflow = undefined;
      } else if (frame.guidance && !block.ordered) frame.guidance.items.push(...block.items.map(item => item.blocks.map(textOf).join("\n\n")));
      if (frame.applicability) for (const item of block.items) {
        const label = item.blocks.map(leadingLabel).find(Boolean);
        const body = item.blocks.map(textOf).join("\n\n");
        if (!label) { frame.applicability.notes.push(body); continue; }
        const paths = item.blocks.flatMap(child => child.type === "paragraph" ? codePaths(child.children) : []);
        const referencePath = paths.map(resolveSkillResourcePath).find(path => path && /\.md$/i.test(path));
        const sourceHeading = !referencePath && !/does not apply|不适用/i.test(body)
          ? headingTitles.find(title => title !== frame.applicability!.title && title.length > 3 && body.toLowerCase().includes(title.toLowerCase())) : undefined;
        frame.applicability.choices.push({ label, text: body, ...(referencePath ? { referencePath } : sourceHeading ? { sourceHeading } : {}) });
      }
    }
  }
  if (!guide.ruleGroups.length) return null;
  guide.guidance = guide.guidance.filter(group => group.paragraphs.length || group.items.length);
  guide.workflows = guide.workflows.filter(workflow => workflow.steps.length);
  guide.checks = guide.checks.filter(check => check.questions.length);
  return guide;
}
