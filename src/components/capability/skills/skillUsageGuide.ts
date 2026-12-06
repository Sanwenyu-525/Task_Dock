import { parseMarkdown, type MdBlock, type MdInline } from "../../files/preview/markdownParse";

export interface SkillUsageGuide {
  purpose: string;
  inputs: string[];
  outputs: string[];
  steps: string[];
  outline: { title: string; text: string }[];
  resources: { path: string; context: string; label: string; step?: string }[];
  excerpt: string;
  truncated: boolean;
}

type Section = "purpose" | "inputs" | "outputs" | "steps";

const SECTION_NAMES: Record<Section, RegExp> = {
  purpose: /^(用途|目的|目标|适用场景|使用场景|适用范围|触发条件|适用任务|适合什么任务|何时使用|功能说明|简介|概述|purpose|goals?|overview|triggers?|when to use|when to apply|what this skill does)$/i,
  inputs: /^(输入|输入内容|输入要求|所需材料|需要准备|准备材料|前置条件|先决条件|inputs?|required inputs?|prerequisites?|setup|what you need)$/i,
  outputs: /^(输出|输出内容|输出结果|预期输出|交付物|产出|产物|产物与结果|预期产出|成果|outputs?|expected outputs?|deliverables?|results?|what you get)$/i,
  steps: /^(使用|用法|使用方法|使用步骤|操作步骤|执行步骤|执行|顺序|操作流程|工作流|工作流程|处理流程|检查流程|验收流程|视觉基准检查流程|流程|快速开始|快速上手|usage|instructions?|steps?|workflow|procedure|quick start|how to use(?: this skill)?|(?:the )?(?:build|execution|review) sequence)$/i,
};
const AUXILIARY_SECTION = /^(示例|样例|反例|参考|注意|限制|风险|安全|故障排查|更新记录|元数据|不适用|跳过|examples?|samples?|references?|notes?|caveats?|warnings?|limitations?|troubleshooting|security|history|skip|when not to use|do not use)(?:$|[\s：:（(])/i;
const STEP_HEADING = /^(?:(?:step|phase)\s+\d+|第[一二三四五六七八九十\d]+步|(?:步骤|阶段)\s*[一二三四五六七八九十\d]+)/i;
const RESOURCE_DIR = /^(scripts|references|prompts|assets|templates|examples)\//i;

const compact = (text: string) => text.replace(/\s+/g, " ").trim();

function inlineText(nodes: MdInline[]): string {
  return nodes.map(node => {
    if (node.type === "text" || node.type === "code") return node.value;
    if (node.type === "break") return "\n";
    if ("children" in node) return inlineText(node.children);
    return ""; // 图片不是用法说明，也不提取图片地址。
  }).join("");
}

function blockText(block: MdBlock): string {
  switch (block.type) {
    case "heading":
    case "paragraph": return inlineText(block.children);
    case "quote": return block.blocks.map(blockText).join("\n");
    case "list": return block.items.map(item => item.blocks.map(blockText).join("\n")).join("\n");
    case "table": return block.rows.map(row => row.map(inlineText).join("：")).join("\n");
    default: return ""; // 不把代码、HTML 猜成输入、产出或执行步骤。
  }
}

function firstParagraph(block: MdBlock): string {
  if (block.type === "paragraph") {
    const text = compact(inlineText(block.children));
    return /[\p{L}\p{N}]/u.test(text) ? text : "";
  }
  const children = block.type === "quote" ? block.blocks : block.type === "list" ? block.items.flatMap(item => item.blocks) : [];
  return children.map(firstParagraph).find(text => /[\p{L}\p{N}]/u.test(text)) ?? "";
}

function sectionOf(label: string): Section | null {
  const name = compact(label).replace(/^(?:\d+[.)、]\s*|[一二三四五六七八九十]+[、.]\s*)/, "")
    .replace(/\s*[（(][^）)]*[）)]$/, "").replace(/[：:]$/, "").trim();
  return (Object.keys(SECTION_NAMES) as Section[]).find(key => SECTION_NAMES[key].test(name)) ?? null;
}

/** 这里只确认路径的词法边界；文件是否存在仍须由后端文件接口确认。 */
function packagePath(raw: string, fromLink: boolean): string | null {
  let path = raw.trim();
  // 连续编码不能绕过 URL、绝对路径或穿越检查。
  for (let count = 0; count < 3; count++) {
    try {
      const decoded = decodeURIComponent(path);
      if (decoded === path) break;
      path = decoded.trim();
    } catch { return null; }
  }
  if (/%[\da-f]{2}/i.test(path) || /[:\x00-\x1f\x7f]/.test(path) || /^[\\/]/.test(path)) return null;
  path = path.split(/[?#]/, 1)[0].replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  if (!path || /^[~$]/.test(path) || /[<>|*$"'`{}()[\],;]/.test(path) || (!fromLink && /\s/.test(path))) return null;
  if (path.split("/").some(part => !part || /^\.+$/.test(part) || part !== part.trim())) return null;
  if (!/\.[a-z\d]{1,12}$/i.test(path)) return null;
  // 代码中的普通项目文件、输出目录和裸 SKILL.md 不构成包内资源证据。
  if (!fromLink && !RESOURCE_DIR.test(path)) return null;
  return path;
}

/** 将正文中的包内文件链接规范化；目录、URL、动态路径及越界路径返回 null。 */
export function resolveSkillResourcePath(rawHref: string): string | null {
  return packagePath(rawHref, true);
}

/**
 * 从作者明确命名的章节/字段提取说明，不推断缺失字段、脚本作用或执行顺序。
 * steps 保留原文出现顺序；resources 是原文提及，不能据此声称文件存在或已执行。
 */
export function buildSkillUsageGuide(body: string): SkillUsageGuide {
  const parsed = parseMarkdown(body);
  const guide: SkillUsageGuide = { purpose: "", inputs: [], outputs: [], steps: [], outline: [], resources: [], excerpt: "", truncated: parsed.truncated };
  const blocks = parsed.blocks;
  const purpose: string[] = [];
  type StepGroup = { numbered: boolean };
  const headings: { level: number; section: Section | null; auxiliary: boolean; group: StepGroup | null; step?: string }[] = [];
  const stepCandidates: { text: string; group: StepGroup | null; authorHeading: boolean }[] = [];
  const outline: SkillUsageGuide["outline"] = [];
  let outlineSection: SkillUsageGuide["outline"][number] | null = null;
  let stepGroup: StepGroup | null = null;
  const excerpt: string[] = [];
  const resourceKeys = new Set<string>();

  const add = (section: Section, text: string, authorHeading = false) => {
    const value = compact(text);
    if (!value) return;
    if (section === "steps") stepCandidates.push({ text: value, group: stepGroup, authorHeading });
    else (section === "purpose" ? purpose : guide[section]).push(value);
  };
  const addText = (text: string, section: Section | null) => {
    let explicit = false;
    for (const line of text.split("\n")) {
      const field = /^([^：:]{1,40})[：:]\s*(.+)$/.exec(line.trim());
      const kind = field && sectionOf(field[1]);
      if (kind && field) {
        add(kind, field[2]);
        explicit = true;
      }
    }
    if (!explicit && section) add(section, text);
  };
  const addResource = (raw: string, label: string, context: string, fromLink: boolean, preserveContext = false) => {
    const path = packagePath(raw, fromLink);
    const field = /^([^：:\n]{1,40})[：:]\s*([^\n]+)$/.exec(context.trim());
    const text = preserveContext ? context.trim() : compact(field && sectionOf(field[1]) ? field[2] : context);
    const step = headings.at(-1)?.step;
    const key = `${path}\0${text}\0${step ?? ""}`;
    if (!path || resourceKeys.has(key)) return;
    resourceKeys.add(key);
    guide.resources.push({ path, label: compact(label) || path, context: text, step });
  };
  const codeResources = (code: string, context: string, fenced = false) => {
    for (const token of code.match(/\S+/g) ?? []) {
      // 保留 token 内部标点，防止把 URL 或动态表达式的一部分当成本地文件。
      const path = token.replace(/^["'`(]+/, "").replace(/["'`)，,;；。.!]+$/, "");
      // 围栏中的输出文件/示例数据不视作依赖；仅收集明确 scripts/ 路径。
      if (fenced && !/^(?:\.\/)?scripts\//.test(path)) continue;
      addResource(path, path, context, false, fenced && context === code);
    }
  };
  const inlineResources = (nodes: MdInline[], context: string) => {
    for (const node of nodes) {
      if (node.type === "link-blocked") addResource(node.rawHref, inlineText(node.children), context, true);
      else if (node.type === "code") codeResources(node.value, context);
      // 链接标签即使带代码样式，也不构成另一条本地资源声明。
      else if (node.type !== "link" && "children" in node) inlineResources(node.children, context);
    }
  };
  const resourcesIn = (block: MdBlock, context = blockText(block), inItem = false) => {
    if (block.type === "heading" || block.type === "paragraph") {
      const lines: MdInline[][] = [[]];
      block.children.forEach(node => node.type === "break" ? lines.push([]) : lines[lines.length - 1].push(node));
      const hasFields = lines.some(line => {
        const field = /^([^：:]{1,40})[：:]/.exec(inlineText(line));
        return field && sectionOf(field[1]);
      });
      if (hasFields) lines.forEach(line => inlineResources(line, inlineText(line)));
      else inlineResources(block.children, context);
    }
    else if (block.type === "code") codeResources(block.text, context || block.text, true);
    else if (block.type === "quote") block.blocks.forEach(child => resourcesIn(child, context, inItem));
    else if (block.type === "list") block.items.forEach(item => {
      const step = inItem ? context : item.blocks.map(blockText).join("\n");
      item.blocks.forEach(child => resourcesIn(child, step, true));
    });
    else if (block.type === "table") [block.header, ...block.rows].forEach(row => {
      const text = row.map(inlineText).join("：");
      row.forEach(cell => inlineResources(cell, text));
    });
  };

  for (const block of blocks) {
    const text = blockText(block);
    if (text) excerpt.push(compact(text));
    if (block.type === "heading") {
      if (block.level === 1) outlineSection = null;
      if (block.level === 2) {
        outlineSection = { title: compact(text), text: "" };
        outline.push(outlineSection);
      }
      while (headings.length && headings[headings.length - 1].level >= block.level) headings.pop();
      const ownSection = sectionOf(text);
      const parent = headings[headings.length - 1];
      const auxiliary = AUXILIARY_SECTION.test(text) || (parent?.auxiliary ?? false);
      const inherited = parent?.section ?? null;
      const stepHeading = STEP_HEADING.test(text);
      const section = auxiliary ? null : ownSection ?? (stepHeading ? "steps" : inherited);
      stepGroup = section === "steps" ? ownSection === "steps" || !parent?.group ? { numbered: false } : parent.group : null;
      if (!auxiliary && stepHeading) {
        stepGroup!.numbered = true;
        add("steps", text, true);
      }
      const step = section === "steps" ? (stepHeading ? compact(text) : parent?.step) : undefined;
      headings.push({ level: block.level, section, auxiliary, group: stepGroup, step });
      resourcesIn(block);
    } else {
      resourcesIn(block);
      if (outlineSection && !outlineSection.text) outlineSection.text = firstParagraph(block);
      if (headings[headings.length - 1]?.auxiliary) continue;
      const section = headings[headings.length - 1]?.section ?? null;
      stepGroup = headings[headings.length - 1]?.group ?? null;
      if (block.type === "list") block.items.forEach(item => addText(item.blocks.map(blockText).join("\n"), section));
      else if (block.type === "table") block.rows.forEach(row => addText(row.map(inlineText).join("："), section === "steps" ? null : section));
      else if (block.type === "code" && section === "steps" && /^(?:bash|sh|zsh|shell|console|cmd|ps1|powershell)?$/i.test(block.lang)) {
        if (block.text.trim()) stepCandidates.push({ text: block.text.trim(), group: stepGroup, authorHeading: false });
      }
      else if (block.type !== "code" && block.type !== "html") addText(text, section === "steps" ? null : section);
    }
  }
  guide.steps = stepCandidates.filter(step => !step.group?.numbered || step.authorHeading).map(step => step.text);
  if (!guide.steps.length) guide.outline = outline.filter(section => section.text);
  guide.purpose = purpose.join("\n");
  const plain = excerpt.join("\n");
  guide.excerpt = plain.length > 600 ? `${plain.slice(0, 600)}…` : plain;
  return guide;
}
