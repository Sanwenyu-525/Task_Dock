import type { MdBlock, MdInline } from "../../files/preview/markdownParse";
import { blockText, compact, inlineText } from "./skillGuideMarkdown";

export interface SkillGuideStep {
  title: string;
  description: string;
  inputs: string[];
  dataReferences: { name: string; context: string }[];
  requirement: "required" | "optional" | "conditional" | "unspecified";
  requirementText: string;
  parameters: { name: string; optional: boolean }[];
  commands: { text: string; language: string; example: boolean; condition?: string }[];
  outputs: string[];
  children: SkillGuideStep[];
}

export interface SkillGuideRoute {
  scenario: string;
  start: string;
  targetStep?: string;
  sourceHeading?: string;
}

export interface SkillGeneratedFile {
  path: string;
  context: string;
  step?: string;
  condition?: string;
}

type Mode = "" | "inputs" | "outputs";
type StepState = { detail: SkillGuideStep; mode: Mode; example: boolean; condition: string };
const EXCLUDED = /^(?:examples?|samples?|skip|when not to use|do not use|示例|样例|反例|跳过|不适用)(?:$|[\s：:（(])/i;
const INPUTS = /^(?:inputs?|required inputs?|materials?|输入|输入要求|所需材料|准备材料)[：:]?$/i;
const OUTPUTS = /^(?:outputs?|deliverables?|results?|输出|产出|产物|交付物)[：:]?$/i;
const OUTPUT_LEAD = /^(?:this (?:also )?(?:creates?|generates?|produces?|writes?|saves?)|生成(?:以下)?|这(?:还)?会(?:生成|创建)|(?:预期)?产出)[：:]?$/i;
const INPUT_LEAD = /^(?:(?:extract|collect|gather|identify|prepare|provide)\b.*(?:information|inputs?|materials?|requirements?|user request)|(?:提取|收集|准备|提供).*(?:信息|输入|材料|需求))/i;
const OUTPUT_ITEM = /^(?:(?:returns?|produces?|generates?|creates?|writes?|saves?|outputs?|includes?)\b|返回|生成|创建|产出|输出|包含)/i;

function identity(title: string): { key: string; parent?: string } | null {
  const english = /^(?:step|phase)\s+(\d+(?:\.\d+)*)([a-z]*)(?=$|[\s:：.)-])/i.exec(title);
  if (english) {
    const [, number, suffix] = english;
    return { key: (number + suffix).toLowerCase(), parent: suffix ? number : number.includes(".") ? number.slice(0, number.lastIndexOf(".")) : undefined };
  }
  const chinese = /^(?:第([一二三四五六七八九十\d]+)步|(?:步骤|阶段)\s*([一二三四五六七八九十\d]+))/.exec(title);
  return chinese ? { key: chinese[1] || chinese[2] } : null;
}

function requirement(step: SkillGuideStep) {
  if (/(?:\brequired\b|\bmandatory\b|必须|必需|必选)/i.test(step.title)) {
    step.requirement = "required";
    step.requirementText = step.title;
  } else if (/(?:\boptional\b|\bas needed\b|\bif needed\b|可选|按需)/i.test(step.title)) {
    step.requirement = "optional";
    step.requirementText = step.title;
  } else if (/^(?:to .+\b(?:add|enable)\b|if\b|when\b|如需|如果|若|当)/i.test(step.description)) {
    step.requirement = "conditional";
    step.requirementText = step.description;
  }
}

function addUnique(values: string[], text: string) {
  const value = compact(text);
  if (value && !values.includes(value)) values.push(value);
}

function codes(nodes: MdInline[]): string[] {
  return nodes.flatMap(node => node.type === "code" ? [node.value]
    : node.type !== "link" && node.type !== "link-blocked" && "children" in node ? codes(node.children) : []);
}

function generatedPath(raw: string): string | null {
  const path = raw.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  if (!path || /^[\\/~$]/.test(path) || /[:<>|*"'`{}\x00-\x1f]/.test(path)) return null;
  const parts = path.replace(/\/$/, "").split("/");
  if (parts.some(part => !part || /^\.+$/.test(part) || part !== part.trim())) return null;
  return path.endsWith("/") || /\.[a-z\d]{1,12}$/i.test(path) ? path : null;
}

function commandParameters(step: SkillGuideStep, text: string) {
  for (const match of text.matchAll(/<([a-z][\w .-]*)>/gi)) {
    const index = match.index!;
    const optional = text.lastIndexOf("[", index) > text.lastIndexOf("]", index);
    const existing = step.parameters.find(parameter => parameter.name === match[1]);
    if (existing) existing.optional &&= optional;
    else step.parameters.push({ name: match[1], optional });
  }
}

function routesFrom(blocks: MdBlock[], steps: SkillGuideStep[]): SkillGuideRoute[] {
  const headings = blocks.filter((block): block is Extract<MdBlock, { type: "heading" }> => block.type === "heading")
    .map(block => compact(inlineText(block.children)));
  const stepMap = new Map(steps.map(step => [identity(step.title)?.key, step.title]));
  const routes: SkillGuideRoute[] = [];
  const stack: { level: number; excluded: boolean }[] = [];
  for (const block of blocks) {
    if (block.type === "heading") {
      while (stack.length && stack.at(-1)!.level >= block.level) stack.pop();
      stack.push({ level: block.level, excluded: EXCLUDED.test(inlineText(block.children)) || !!stack.at(-1)?.excluded });
    }
    if (block.type !== "table" || stack.at(-1)?.excluded) continue;
    const header = block.header.map(cell => compact(inlineText(cell)).toLowerCase());
    const scenarioIndex = header.findIndex(value => /^(?:scenario|场景|任务场景)$/.test(value));
    const startIndex = header.findIndex(value => /^(?:start from|start|起点|从哪里开始)$/.test(value));
    if (scenarioIndex < 0 || startIndex < 0) continue;
    for (const row of block.rows) {
      const scenario = compact(inlineText(row[scenarioIndex] ?? []));
      const start = compact(inlineText(row[startIndex] ?? []));
      if (!scenario || !start) continue;
      const sourceHeading = headings.find(title => !identity(title) && title.length > 3 && start.toLowerCase().includes(title.toLowerCase()));
      const references = [...start.matchAll(/(?:step|phase)\s+\d+(?:\.\d+)*[a-z]*|第[一二三四五六七八九十\d]+步|(?:步骤|阶段)\s*[一二三四五六七八九十\d]+/gi)];
      const targetStep = !sourceHeading ? references.map(match => stepMap.get(identity(match[0])?.key)).find(Boolean) : undefined;
      routes.push({ scenario, start, ...(sourceHeading ? { sourceHeading } : targetStep ? { targetStep } : {}) });
    }
  }
  return routes;
}

/** 只解析作者明确的编号章节、输入/产出语句和命令；不读取路径、不执行命令。 */
export function buildSkillGuideDetails(blocks: MdBlock[], stepTitles: string[]) {
  const stepDetails: SkillGuideStep[] = [];
  const allSteps: SkillGuideStep[] = [];
  const byKey = new Map<string, SkillGuideStep>();
  const generatedFiles: SkillGeneratedFile[] = [];
  const titles = new Set(stepTitles);
  const stack: { level: number; excluded: boolean; state?: StepState }[] = [];

  const output = (state: StepState, text: string, inline: MdInline[], declaresFiles = state.mode === "outputs"
    || /^(?:(?:creates?|generates?|produces?|writes?|saves?)\b|生成|创建|保存)/i.test(text)) => {
    addUnique(state.detail.outputs, text);
    if (!declaresFiles) return;
    for (const raw of codes(inline)) {
      const path = generatedPath(raw);
      if (!path || generatedFiles.some(file => file.path === path && file.context === compact(text) && file.step === state.detail.title)) continue;
      generatedFiles.push({ path, context: compact(text), step: state.detail.title,
        ...(state.condition || state.detail.requirement === "conditional" ? { condition: state.condition || state.detail.description } : {}) });
    }
  };
  const dataReferences = (state: StepState, text: string, inline: MdInline[]) => {
    if (state.example || state.mode === "outputs" || OUTPUT_ITEM.test(text)
      || !/(?:\b(?:reads?|loads?|uses?|appl(?:y|ies)|consults?)\b|rules? from|data from|读取|使用|应用|参考)/i.test(text)) return;
    for (const name of codes(inline)) {
      if (!/^[\p{L}\p{N}_. -]+\.(?:csv|tsv)$/iu.test(name)) continue;
      if (!state.detail.dataReferences.some(ref => ref.name === name && ref.context === text)) {
        state.detail.dataReferences.push({ name, context: text });
      }
    }
  };

  for (const block of blocks) {
    const text = compact(blockText(block));
    if (block.type === "heading") {
      while (stack.length && stack.at(-1)!.level >= block.level) stack.pop();
      const parent = stack.at(-1);
      const excluded = EXCLUDED.test(text) || !!parent?.excluded;
      let state = parent?.state;
      const number = identity(text);
      if (!excluded && number && titles.has(text)) {
        const detail: SkillGuideStep = { title: text, description: "", inputs: [], dataReferences: [], requirement: "unspecified",
          requirementText: "", parameters: [], commands: [], outputs: [], children: [] };
        const owner = (number.parent && byKey.get(number.parent)) || (parent?.state && parent.state.detail);
        if (owner) owner.children.push(detail);
        else stepDetails.push(detail);
        allSteps.push(detail);
        byKey.set(number.key, detail);
        state = { detail, mode: "", example: false, condition: "" };
        requirement(detail);
      } else if (state && !excluded) {
        state.example = false;
        if (INPUTS.test(text)) state.mode = "inputs";
        else if (OUTPUTS.test(text)) state.mode = "outputs";
      }
      stack.push({ level: block.level, excluded, state });
      continue;
    }
    const frame = stack.at(-1);
    const state = frame?.state;
    if (!state || frame.excluded) continue;
    if (block.type === "paragraph") {
      if (/^(?:examples?[：:]|for example\b|示例[：:]|例如|比如)/i.test(text)) { state.example = true; continue; }
      if (state.example) continue; // 示例持续到下一作者章节，不把示例结果伪装成主流程声明。
      const labelOnly = text.endsWith(":") && block.children.every(node => node.type === "strong" || node.type === "break" || (node.type === "text" && !node.value.trim()));
      if (!state.detail.description && !labelOnly && !INPUTS.test(text) && !OUTPUTS.test(text)) {
        state.detail.description = text;
        requirement(state.detail);
      }
      if (/^(?:with\b|if\b|when\b|如需|若|当)/i.test(text) && text.endsWith(":")) state.condition = text;
      if (INPUTS.test(text) || INPUT_LEAD.test(text)) state.mode = "inputs";
      else if (OUTPUTS.test(text) || OUTPUT_LEAD.test(text)) state.mode = "outputs";
      else {
        state.mode = "";
        const explicit = /^(inputs?|outputs?|输入|产出|输出)[：:]\s*(.+)$/i.exec(text);
        if (explicit) {
          if (INPUTS.test(explicit[1])) addUnique(state.detail.inputs, explicit[2]);
          else output(state, explicit[2], block.children, true);
        } else if (OUTPUT_ITEM.test(text)) output(state, text, block.children);
      }
      dataReferences(state, text, block.children);
    } else if (block.type === "list" && !state.example) {
      for (const item of block.items) {
        const value = compact(item.blocks.map(blockText).join("\n"));
        const inline = item.blocks.flatMap(child => child.type === "paragraph" ? child.children : []);
        dataReferences(state, value, inline);
        if (state.mode === "inputs") addUnique(state.detail.inputs, value);
        else if (state.mode === "outputs" || OUTPUT_ITEM.test(value)) {
          output(state, value, inline);
        }
      }
    } else if (block.type === "code" && (/^(?:bash|sh|zsh|shell|console|cmd|ps1|powershell)$/i.test(block.lang)
      || (!block.lang && /^(?:python\d*|node|npm|pnpm|yarn|cargo|\.\/scripts\/)\b/.test(block.text.trim())))) {
      state.detail.commands.push({ text: block.text, language: block.lang, example: state.example,
        ...(state.condition ? { condition: state.condition } : {}) });
      if (!state.example) commandParameters(state.detail, block.text);
    }
  }
  return { stepDetails: allSteps.length === stepTitles.length ? stepDetails : [], generatedFiles, routes: routesFrom(blocks, allSteps) };
}
