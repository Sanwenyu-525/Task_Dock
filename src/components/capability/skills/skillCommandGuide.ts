import { parseMarkdown, type MdBlock, type MdInline } from "../../files/preview/markdownParse";
import { blockText, compact, inlineText } from "./skillGuideMarkdown";
import { resolveSkillDocumentLink } from "./skillGuidePaths";

export interface SkillCommandReference {
  path: string;
  label: string;
  scope?: string;
}

export interface SkillCommand {
  id: string;
  command: string;
  group: string;
  description: string;
  status: "active" | "deprecated" | "disabled";
  references: SkillCommandReference[];
}

export interface SkillCommandGuide {
  groups: string[];
  commands: SkillCommand[];
}

export function commandId(value: string): string | null {
  const match = /^([$\/]?)([a-z][\w-]*)(?=$|\s|\[|<)(?:\s+([a-z][\w-]*)(?=$|\s|\[|<))?/i.exec(compact(value));
  if (!match) return null;
  return (match[1] && match[3] ? match[3] : match[2]).toLowerCase();
}

export function commandReferences(nodes: MdInline[], sourcePath: string): SkillCommandReference[] {
  const references: SkillCommandReference[] = [];
  let prefix = "";
  const visit = (items: MdInline[]) => {
    for (const node of items) {
      if (node.type === "link" || node.type === "link-blocked") {
        const path = resolveSkillDocumentLink(node.type === "link" ? node.href : node.rawHref, sourcePath);
        const label = compact(inlineText(node.children));
        const scope = /(?:^|[·;；|])\s*([^:：·;；|]{1,30})[：:]\s*$/.exec(prefix)?.[1]?.trim();
        if (path && !references.some(ref => ref.path === path && ref.label === label && ref.scope === scope)) {
          references.push({ path, label, ...(scope ? { scope } : {}) });
        }
        prefix = "";
      } else if (node.type === "text" || node.type === "code") prefix += node.value;
      else if ("children" in node) visit(node.children);
    }
  };
  visit(nodes);
  return references;
}

/** 命令目录是选择菜单；行和分组顺序不代表执行顺序。 */
export function buildSkillCommandGuide(body: string, sourcePath = "SKILL.md"): SkillCommandGuide | null {
  return skillCommandsFromBlocks(parseMarkdown(body).blocks, sourcePath);
}

export function skillCommandsFromBlocks(blocks: MdBlock[], sourcePath = "SKILL.md"): SkillCommandGuide | null {
  const commands: SkillCommand[] = [];
  const stack: { level: number; title: string; excluded: boolean }[] = [];
  for (const block of blocks) {
    if (block.type === "heading") {
      while (stack.length && stack.at(-1)!.level >= block.level) stack.pop();
      const title = compact(inlineText(block.children));
      stack.push({ level: block.level, title, excluded: /^(?:examples?|samples?|示例|样例)(?:$|[\s：:])/i.test(title) || !!stack.at(-1)?.excluded });
    }
    if (block.type !== "table" || stack.at(-1)?.excluded) continue;
    const header = block.header.map(cell => compact(inlineText(cell)).toLowerCase());
    const column = (pattern: RegExp) => header.findIndex(value => pattern.test(value));
    const commandColumn = column(/^(?:commands?|actions?|operations?|subcommands?|命令|操作)$/);
    const groupColumn = column(/^(?:category|group|type|分类|类别|分组)$/);
    const descriptionColumn = column(/^(?:description|purpose|when to use|用途|说明|作用)$/);
    const referenceColumn = column(/^(?:references?|guide|playbook|documentation|手册|参考|文档)$/);
    const statusColumn = column(/^(?:status|状态)$/);
    if (commandColumn < 0 || descriptionColumn < 0 || referenceColumn < 0) continue;
    for (const row of block.rows) {
      const text = (index: number) => compact(inlineText(row[index] ?? []));
      const command = text(commandColumn);
      const id = commandId(command);
      if (!id) continue;
      const group = (groupColumn < 0 ? "" : text(groupColumn)) || stack.at(-1)?.title || "未分组";
      const description = text(descriptionColumn);
      const statusText = statusColumn < 0 ? description : text(statusColumn);
      const status = /^(?:deprecated\b|已弃用|弃用)/i.test(statusText) ? "deprecated"
        : /^(?:(?:disabled|removed|not available|do not use)\b|已禁用|禁用|不可用)/i.test(statusText) ? "disabled" : "active";
      const references = commandReferences(row[referenceColumn] ?? [], sourcePath);
      const existing = commands.find(item => item.id === id);
      if (existing) {
        for (const reference of references) if (!existing.references.some(ref => ref.path === reference.path && ref.scope === reference.scope && ref.label === reference.label)) existing.references.push(reference);
      } else commands.push({ id, command, group, description, status, references });
    }
  }
  return commands.length ? { groups: [...new Set(commands.map(command => command.group))], commands } : null;
}

export function inlineBlocks(block: MdBlock): MdInline[][] {
  if (block.type === "paragraph" || block.type === "heading") return [block.children];
  if (block.type === "list") return block.items.flatMap(item => item.blocks.flatMap(inlineBlocks));
  if (block.type === "quote") return block.blocks.flatMap(inlineBlocks);
  if (block.type === "table") return [block.header, ...block.rows].flat();
  return [];
}

export interface SkillReportSection {
  title: string;
  description: string;
  items: string[];
  tables: { headers: string[]; rows: string[][] }[];
}

export interface SkillCommandAction {
  context: string;
  commandIds: string[];
  kind: "recommendation" | "closing" | "review" | "reference";
  sourceHeading: string;
}

export interface SkillCommandManual {
  purpose: string;
  reportSections: SkillReportSection[];
  actions: SkillCommandAction[];
  allowedCommandIds: string[];
  priority: string;
  references: SkillCommandReference[];
  truncated: boolean;
}

const ALLOWED = /\bonly recommend(?: commands)? from\b|(?:仅|只)(?:允许)?推荐(?:以下|这些)?命令/i;
const ACTION_HEADING = /recommended actions?|action summary|next actions?|follow.?up|推荐动作|建议动作|后续操作|整改建议/i;
const REPORT_HEADING = /^(?:(?:generate|create|write|produce)\b.*\breport\b|report (?:format|structure)|生成.*报告|报告(?:格式|结构))/i;

function mentionSource(nodes: MdInline[]) {
  let text = "";
  let matching = "";
  const codes: { start: number; end: number; value: string }[] = [];
  const visit = (items: MdInline[], linked = false) => {
    for (const node of items) {
      if (node.type === "text" || node.type === "code" || node.type === "break") {
        const value = node.type === "break" ? "\n" : node.value;
        if (node.type === "code" && !linked) codes.push({ start: text.length, end: text.length + value.length, value });
        text += value;
        matching += linked ? " ".repeat(value.length) : value;
      } else if ("children" in node) visit(node.children, linked || node.type === "link" || node.type === "link-blocked");
    }
  };
  visit(nodes);
  return { text, matching, codes };
}

function mentionedCommands(source: string, codes: string[], commands: SkillCommand[]): string[] {
  const known = new Set(commands.filter(command => command.status === "active" && command.references.length > 0).map(command => command.id));
  const ids: string[] = [];
  const add = (id: string | null | undefined) => { if (id && known.has(id) && !ids.includes(id)) ids.push(id); };
  const text = source.replace(/\b[a-z][a-z\d+.-]*:\/\/\S+/gi, "");
  for (const match of text.matchAll(/(?:^|[\s([{"'`])[$\/]([a-z][\w-]*)(?:\s+([a-z][\w-]*))?/gi)) {
    add(known.has(match[1].toLowerCase()) ? match[1].toLowerCase() : match[2]?.toLowerCase());
  }
  codes.forEach(value => add(commandId(value)));
  return ids;
}

function actionKind(context: string, quoted: boolean, actionArea: boolean, tableAction: boolean): SkillCommandAction["kind"] {
  if (ALLOWED.test(context) || /(?:\b(?:never|do not|don't|must not|look up|search for|quoted|which command)\b|\b(?:from|prefer):|查找|引文|禁止|不要)/i.test(context)) return "reference";
  if (/\b(?:re-run|rerun|recheck|review again|verify again)\b|复查|再次审查|重跑/i.test(context) && (!quoted || actionArea)) return "review";
  if (/\b(?:end with|finish with|final step|close with)\b|最后|收尾/i.test(context) && (!quoted || actionArea)) return "closing";
  if (quoted) return "reference";
  return tableAction || /\b(?:recommend|suggest|use|run|choose|apply|lead with)\b|推荐|使用|运行|选择/i.test(context) ? "recommendation" : "reference";
}

/** 报告结构和后续动作均为原文证据，不生成执行顺序或实际审查结论。 */
export function buildSkillCommandManual(body: string, commands: SkillCommand[], sourcePath = "SKILL.md"): SkillCommandManual {
  const parsed = parseMarkdown(body);
  const manual: SkillCommandManual = { purpose: "", reportSections: [], actions: [], allowedCommandIds: [], priority: "", references: [], truncated: parsed.truncated };
  type Frame = { level: number; title: string; excluded: boolean; actionArea: boolean; reportLevel?: number; report?: SkillReportSection };
  const stack: Frame[] = [];
  const priorities: string[] = [];
  const actionKeys = new Set<string>();

  const record = (nodes: MdInline[], heading: Frame | undefined, quoted = false, tableAction = false) => {
    const source = mentionSource(nodes);
    const context = compact(source.text);
    if (!context) return;
    // 一段可能同时包含允许清单和独立收尾提示；按作者句子分开保留语境。
    let offset = 0;
    for (const raw of source.text.split(/(?<=[.!?。！？])\s+/)) {
      const start = source.text.indexOf(raw, offset);
      const end = start + raw.length;
      offset = end;
      const sentence = compact(raw);
      if (heading?.actionArea && /(?:priority order|P0|user.?s (?:stated )?priorit|按.*优先|优先.*顺序)/i.test(sentence)) priorities.push(sentence);
      const sentenceIds = mentionedCommands(source.matching.slice(start, end), source.codes.filter(code => code.start >= start && code.end <= end).map(code => code.value), commands);
      if (ALLOWED.test(sentence)) for (const id of sentenceIds) if (!manual.allowedCommandIds.includes(id)) manual.allowedCommandIds.push(id);
      if (!sentenceIds.length) continue;
      const kind = actionKind(sentence, quoted, !!heading?.actionArea, tableAction);
      const key = `${sentence}\0${kind}\0${sentenceIds.join(",")}`;
      if (actionKeys.has(key)) continue;
      actionKeys.add(key);
      manual.actions.push({ context: sentence, commandIds: sentenceIds, kind, sourceHeading: heading?.title ?? "" });
    }
  };

  const recordsIn = (block: MdBlock, heading: Frame | undefined, quoted = false) => {
    if (block.type === "paragraph") record(block.children, heading, quoted);
    else if (block.type === "list") block.items.forEach(item => item.blocks.forEach(child => recordsIn(child, heading, quoted)));
    else if (block.type === "quote") block.blocks.forEach(child => recordsIn(child, heading, true));
    else if (block.type === "table") {
      const actionColumn = block.header.some(cell => /^(?:commands?|actions?|suggested command|命令|动作|建议命令)$/i.test(compact(inlineText(cell))));
      block.rows.forEach(row => record(row.flatMap((cell, index) => index ? [{ type: "text" as const, value: " — ", start: 0 }, ...cell] : cell), heading, quoted, actionColumn));
    }
  };

  for (const block of parsed.blocks) {
    if (block.type === "heading") {
      while (stack.length && stack.at(-1)!.level >= block.level) stack.pop();
      const parent = stack.at(-1);
      const title = compact(inlineText(block.children));
      const excluded = /^(?:examples?|samples?|示例|样例)(?:$|[\s：:])/i.test(title) || !!parent?.excluded;
      const reportLevel = !excluded && REPORT_HEADING.test(title) ? block.level : parent?.reportLevel;
      let report: SkillReportSection | undefined;
      if (!excluded && reportLevel !== undefined) {
        report = { title, description: "", items: [], tables: [] };
        manual.reportSections.push(report);
      }
      stack.push({ level: block.level, title, excluded, actionArea: ACTION_HEADING.test(title) || !!parent?.actionArea, reportLevel, report });
      continue;
    }
    const heading = stack.at(-1);
    if (heading?.excluded) continue;
    const text = compact(blockText(block));
    if (!manual.purpose && block.type === "paragraph" && (!heading || /^(?:purpose|overview|目的|用途)$/i.test(heading.title))) manual.purpose = text;
    const report = heading?.report;
    if (report) {
      if (block.type === "paragraph" && text) report.description += (report.description ? "\n" : "") + text;
      else if (block.type === "list") report.items.push(...block.items.map(item => compact(item.blocks.map(blockText).join("\n"))).filter(Boolean));
      else if (block.type === "table") report.tables.push({ headers: block.header.map(cell => compact(inlineText(cell))), rows: block.rows.map(row => row.map(cell => compact(inlineText(cell)))) });
    }
    for (const nodes of inlineBlocks(block)) for (const reference of commandReferences(nodes, sourcePath)) {
      if (!manual.references.some(ref => ref.path === reference.path && ref.label === reference.label && ref.scope === reference.scope)) manual.references.push(reference);
    }
    recordsIn(block, heading);
  }
  manual.priority = priorities.find(text => /^(?:order by|sort by|prioriti[sz]e|按|根据)/i.test(text))
    ?? priorities.find(text => /P0|user.?s (?:stated )?priorit|用户.*优先/i.test(text)) ?? priorities[0] ?? "";
  return manual;
}
