import { useEffect, useMemo, useState } from "react";
import { BookOpen, Copy } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import { capabilitySkillFileContent } from "../../../lib/bridge";
import { copyText } from "../../../lib/clipboard";
import { Select } from "../../ui";
import { buildSkillCommandManual, type SkillCommand, type SkillCommandGuide } from "./skillCommandGuide";

interface Props {
  command: SkillCommand;
  catalog: SkillCommandGuide;
  installationId: string;
  skillName: string;
  from?: string;
  fromScope?: string;
  variant: string;
  onVariant: (value: string) => void;
  index: { paths: Set<string>; failed: boolean } | null;
  onOpen: (path: string, origin: HTMLButtonElement) => void;
  onFollow: (id: string) => void;
  sourceText: (text: string) => string;
}

function ManualBody({ path, installationId, catalog, command, onFollow, sourceText }: Pick<Props,
  "installationId" | "catalog" | "command" | "onFollow" | "sourceText"> & { path: string }) {
  const { t } = useLocale();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ body: string; truncated: boolean } | "error" | null>(null);
  useEffect(() => {
    let current = true;
    capabilitySkillFileContent(installationId, path).then(file => {
      if (!current) return;
      setResult(file.kind === "markdown" || file.kind === "text"
        ? { body: file.content, truncated: file.truncated } : "error");
    }).catch(() => { if (current) setResult("error"); });
    return () => { current = false; };
  }, [installationId, path, attempt]);
  const manual = useMemo(() => result && result !== "error"
    ? buildSkillCommandManual(result.body, catalog.commands, path) : null, [result, catalog, path]);
  if (result === "error") return <p role="alert">{t("cap.skill.commands.loadFailed")}{" "}
    <button type="button" className="sk-guide-link" onClick={() => { setResult(null); setAttempt(n => n + 1); }}>
      {t("common.retry")}</button></p>;
  if (!manual || !result) return <p className="sk-guide-missing" role="status">{t("cap.skill.previewLoading")}</p>;

  const sections = manual.reportSections;
  const highlights = sections.filter(s => /health score|priority issues|by severity|persona red flags|评分|关键问题|严重程度/i.test(s.title));
  const visible = highlights.length ? highlights : sections.slice(0, 3);
  const options = catalog.commands.filter(item => item.status === "active" && item.id !== command.id
    && !(item.group === command.group && /^(evaluate|evaluation|review|评估|审查)$/i.test(command.group))
    && manual.allowedCommandIds.includes(item.id) && !manual.actions.some(a => a.kind === "closing" && a.commandIds.includes(item.id)));
  const next = manual.actions.filter(a => a.kind === "closing" || a.kind === "review"
    || (a.kind === "recommendation" && /recommended actions?|action summary|next actions?|follow.?up|后续|建议/i.test(a.sourceHeading)));
  return <>
    {sections.length ? <section className="sk-command-output">
      <h5>{t("cap.skill.commands.outcome")}</h5>
      <ul>{visible.map(s => {
        const scoreTable = s.tables.find(table => /^(?:heuristic|dimension|维度|原则)$/i.test(table.headers[1] ?? ""));
        const criteria = scoreTable?.rows.filter(row => /^\d+$/.test(row[0])).map(row => sourceText(row[1])).filter(Boolean);
        const firstLine = s.description.split("\n")[0];
        const explanation = !criteria?.length && firstLine.length <= 125 && !/^(consult|参阅|参见)/i.test(firstLine) ? firstLine : "";
        return <li key={s.title}>{sourceText(s.title)}
          {explanation && <span className="sk-command-criteria">{sourceText(explanation)}</span>}
          {criteria && criteria.length > 0 && <span className="sk-command-criteria">
            {criteria.length <= 5 ? criteria.join(" · ") : t("cap.skill.commands.criteriaCount", { count: criteria.length })}
          </span>}
        </li>;
      })}</ul>
    </section> : manual.purpose && <p className="sk-command-purpose">{sourceText(manual.purpose)}</p>}
    {(options.length > 0 || next.length > 0 || manual.priority) && <section className="sk-command-next">
      <h5>{t(sections.length ? "cap.skill.commands.afterReview" : "cap.skill.commands.followUp")}</h5>
      {manual.priority && <p>{sourceText(manual.priority)}</p>}
      {options.length > 0 && <Select block value="" ariaLabel={t("cap.skill.commands.fixPicker")}
        placeholder={t("cap.skill.commands.pickFinding")}
        options={options.map(item => ({ value: item.id, label: `${item.id} · ${sourceText(item.description)}` }))}
        onChange={onFollow} />}
      {next.map((action, i) => {
        const links = action.commandIds.filter(id => id !== command.id);
        const sentence = sourceText(action.context);
        return <p className="sk-command-action" key={i}>{sentence.split(/([a-z][\w-]*)/gi).map((part, j) =>
          links.includes(part.toLowerCase()) ? <button type="button" key={j} className="sk-guide-link"
            onClick={() => onFollow(part.toLowerCase())}>{part}</button> : part)}</p>;
      })}
    </section>}
    {(manual.truncated || result.truncated) && <p className="sk-guide-missing">{t("cap.skill.guide.partial")}</p>}
  </>;
}

export default function SkillCommandManual(props: Props) {
  const { command, index, skillName, from, fromScope, onOpen, sourceText, installationId, variant, onVariant } = props;
  const { t } = useLocale();
  const [copied, setCopied] = useState<boolean | null>(null);
  const ref = command.references[Number(variant)];
  const path = ref && index?.paths.has(ref.path) ? ref.path : undefined;
  const scope = ref?.scope ?? fromScope;
  const baseRequest = from ? t("cap.skill.commands.followRequest", { skill: skillName, command: command.id, from })
    : t("cap.skill.commands.request", { skill: skillName, command: command.id });
  const request = scope ? t("cap.skill.commands.scopedRequest", { request: baseRequest, scope: sourceText(scope) }) : baseRequest;
  return <>
    {command.references.length > 1 && <Select size="sm" ariaLabel={t("cap.skill.commands.variant")}
      value={variant} options={command.references.map((file, i) => ({ value: String(i),
        label: file.scope ? sourceText(file.scope) : i === 0 ? t("cap.skill.commands.defaultManual", { name: file.label }) : file.label }))}
      onChange={value => { setCopied(null); onVariant(value); }} />}
    {path ? <ManualBody key={installationId + ":" + path} path={path} {...props} />
      : <p className="sk-guide-missing" role="status">{t(!index && ref ? "cap.skill.previewLoading" : "cap.skill.commands.noManual")}</p>}
    {command.status === "active" && <details className="sk-guide-more sk-command-request">
      <summary>{t("cap.skill.commands.useInChat")}</summary>
      <p>{request}</p>
      <button type="button" className="btn sm" onClick={async () => setCopied(await copyText(request))}>
        <Copy size={13} aria-hidden="true" />{t("cap.skill.commands.copyRequest")}</button>
      {copied !== null && <span role="status">{t(copied ? "cap.skill.copied" : "cap.skill.commands.copyFailed")}</span>}
    </details>}
    {path && <button type="button" className="sk-command-source" onClick={e => onOpen(path, e.currentTarget)}>
      <BookOpen size={14} aria-hidden="true" />{t("cap.skill.commands.openManual")}</button>}
  </>;
}
