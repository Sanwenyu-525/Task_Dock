import { useState } from "react";
import { useLocale } from "../../../hooks/useLocale";
import type { SkillPrincipleGuide } from "./skillPrincipleGuide";
import type { OpenPrincipleSource } from "./SkillPrincipleView";

type Kind = "rule" | "allowance" | "guidance" | "exception";
const categories = {
  rule: "cap.skill.principles.required", allowance: "cap.skill.principles.conditional",
  guidance: "cap.skill.principles.advice", exception: "cap.skill.principles.exceptions",
} as const;
interface Entry { label: string; body: string[]; heading: string; path: string; pair?: boolean }

export default function SkillPrincipleRules({ model, root, text, onOpen, onUse, chosen }: {
  model: SkillPrincipleGuide; root: SkillPrincipleGuide; text: (value: string) => string;
  onOpen: OpenPrincipleSource; onUse?: (rule: string) => void; chosen: string;
}) {
  const { t } = useLocale();
  const [active, setActive] = useState<Kind>("rule");
  const entries: Record<Kind, Entry[]> = { rule: [], allowance: [], guidance: [], exception: [] };
  for (const group of model.ruleGroups) {
    for (const pair of group.pairs) entries[group.kind].push({ label: pair.rule, body: [pair.alternative],
      path: model.sourcePath, heading: group.sourceHeading ?? group.title, pair: true });
  }
  for (const group of model.guidance) entries[group.kind].push({ label: group.title,
    body: [...group.paragraphs, ...group.items], path: model.sourcePath, heading: group.sourceHeading ?? group.title });
  for (const exception of model.exceptions) entries.exception.push({ label: exception.title, body: [exception.text],
    path: model.sourcePath, heading: exception.sourceHeading ?? exception.title });

  const kinds = (Object.keys(categories) as Kind[]).filter(kind => entries[kind].length > 0);
  if (!kinds.length) return null;
  const current = kinds.includes(active) ? active : kinds[0];
  const items = entries[current];
  const sharedSource = items.every(item => item.path === items[0].path && item.heading === items[0].heading);
  const source = (item: Entry) => <button type="button" className="sk-guide-link sk-principle-source"
    aria-label={sharedSource ? undefined : `${t("cap.skill.principles.rulesSource")} · ${text(item.label)}`}
    onClick={e => onOpen(item.path, e.currentTarget, item.heading)}>{t("cap.skill.principles.rulesSource")}</button>;
  const row = (item: Entry, i: number) => {
    const label = text(item.label);
    const body = item.body.map(text).filter(Boolean);
    const focus = [label, ...body].join(" ");
    return <li key={i} className="sk-principle-row">
      <strong>{label}</strong>
      {body[0] && <p>{item.pair && <span className="sk-principle-subtitle">{t(current === "allowance" ? "cap.skill.principles.limit" : "cap.skill.principles.alternative")}</span>}{body[0]}</p>}
      {body.length > 1 && <details className="sk-guide-more"><summary>{t("cap.skill.principles.all", { count: body.length - 1 })}</summary>
        <ul>{body.slice(1).map((line, j) => <li key={j}>{line}</li>)}</ul></details>}
      {onUse && item.pair && <button type="button" className="sk-guide-link" aria-pressed={chosen === focus} aria-label={t("cap.skill.principles.useRule") + " · " + label}
        onClick={() => onUse(focus)}>{t("cap.skill.principles.useRule")}</button>}
      {!sharedSource && source(item)}
    </li>;
  };
  const notes = [...new Set(model.ruleGroups.filter(group => group.kind === current).flatMap(group => group.notes))];
  return <section>
    <h3>{t("cap.skill.principles.principles")}</h3>
    <div className="sk-principle-choices" role="group" aria-label={t("cap.skill.principles.principles")}>
      {kinds.map(kind => <button type="button" key={kind} aria-pressed={kind === current}
        onClick={() => setActive(kind)}>{t(categories[kind])}</button>)}
    </div>
    <div key={current}>
      <ul className="sk-principle-list">{items.slice(0, 2).map(row)}</ul>
      {items.length > 2 && <details className="sk-guide-more"><summary>{t("cap.skill.principles.all", { count: items.length - 2 })}</summary>
        <ul className="sk-principle-list">{items.slice(2).map(row)}</ul></details>}
      {notes.length > 0 && <details className="sk-guide-more"><summary>{t("cap.skill.principles.ruleNotes")}</summary>
        {notes.map(note => <p key={note}>{text(note)}</p>)}</details>}
      {sharedSource && source(items[0])}
    </div>
    {root !== model && root.exceptions.some(ex => /brand|品牌/i.test(ex.title)) && <details className="sk-guide-more"><summary>{t("cap.skill.principles.brand")}</summary>
      {root.exceptions.filter(ex => /brand|品牌/i.test(ex.title)).map(ex => <p key={ex.title}>{text(ex.text)}</p>)}
    </details>}
  </section>;
}
