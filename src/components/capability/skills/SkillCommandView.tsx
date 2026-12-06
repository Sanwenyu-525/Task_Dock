import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import { skillCommandTerms } from "../../../locales/zh-CN/skill-command-terms";
import { Select } from "../../ui";
import type { SkillCommandGuide } from "./skillCommandGuide";
import SkillCommandManual from "./SkillCommandManual";
import "./skillCommands.css";

interface Props {
  catalog: SkillCommandGuide;
  skillName: string;
  installationId: string;
  index: { paths: Set<string>; failed: boolean } | null;
  onOpen: (path: string, origin: HTMLButtonElement, heading?: string) => void;
}

export default function SkillCommandView({ catalog, skillName, installationId, index, onOpen }: Props) {
  const { locale, t } = useLocale();
  const translateSource = (text: string) => locale === "zh-CN" && Object.hasOwn(skillCommandTerms, text)
    ? skillCommandTerms[text] : text;
  const { commands, groups } = catalog;
  const preferredGroup = groups.find(name => /^(evaluate|evaluation|review|评估|审查)$/i.test(name));
  const initial = commands.find(cmd => cmd.group === preferredGroup && cmd.status === "active")
    ?? commands.find(cmd => cmd.status === "active") ?? commands[0];
  const [currentId, setCurrentId] = useState(initial.id);
  const [history, setHistory] = useState<string[]>([]);
  const [variants, setVariants] = useState<Record<string, string>>({});
  const current = commands.find(cmd => cmd.id === currentId) ?? initial;
  const previous = commands.find(cmd => cmd.id === history.at(-1));
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const focusDetail = useRef(false);
  useLayoutEffect(() => {
    if (!focusDetail.current) return;
    detailHeading.current?.focus();
    focusDetail.current = false;
  }, [current.id]);
  function pick(id: string) {
    setHistory([]);
    setCurrentId(id);
  }
  function follow(id: string) {
    if (id === current.id) return;
    const scope = current.references[Number(variants[current.id] ?? "0")]?.scope;
    const target = commands.find(cmd => cmd.id === id);
    if (scope && target) {
      const matching = target.references.findIndex(ref => ref.scope === scope);
      if (matching >= 0) setVariants(values => ({ ...values, [id]: String(matching) }));
    }
    setHistory(values => [...values, current.id]);
    focusDetail.current = true;
    setCurrentId(id);
  }
  function back() {
    if (!previous) return;
    setHistory(values => values.slice(0, -1));
    focusDetail.current = true;
    setCurrentId(previous.id);
  }

  return <section className="sk-commands">
    <div className="sk-command-group">
      <h3>{t("cap.skill.commands.choose")}</h3>
      <Select ariaLabel={t("cap.skill.commands.group")} value={current.group}
        options={groups.map(group => ({ value: group, label: translateSource(group) }))}
        onChange={group => {
          const options = commands.filter(cmd => cmd.group === group);
          pick((options.find(cmd => cmd.status === "active") ?? options[0]).id);
        }} />
    </div>
    <div className="sk-command-choices" role="group" aria-label={translateSource(current.group)}>
      {commands.filter(cmd => cmd.group === current.group).map(cmd =>
        <button key={cmd.id} type="button" aria-pressed={cmd.id === current.id}
          className="sk-command-choice" onClick={() => pick(cmd.id)}>
          <span className="sk-command-choice-title"><code>{cmd.id}</code>
            {cmd.status !== "active" && <small>{t(cmd.status === "deprecated" ? "cap.skill.commands.deprecated" : "cap.skill.commands.disabled")}</small>}
            {cmd.id === current.id ? <Check size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}</span>
          <span>{translateSource(cmd.description)}</span>
        </button>
      )}
    </div>
    <section className="sk-command-detail" aria-label={t("cap.skill.commands.usage", { command: current.id })}>
      {previous && <button type="button" className="sk-command-back" onClick={back}>
        <ArrowLeft size={14} />{t("cap.skill.commands.back", { command: previous.id })}</button>}
      <h4 ref={detailHeading} tabIndex={-1}><code>{current.command}</code></h4>
      <SkillCommandManual key={current.id} command={current} catalog={catalog} installationId={installationId}
        fromScope={previous?.references[Number(variants[previous.id] ?? "0")]?.scope}
        variant={variants[current.id] ?? "0"} onVariant={value => setVariants(values => ({ ...values, [current.id]: value }))}
        skillName={skillName} from={previous?.id} index={index} onOpen={onOpen} onFollow={follow} sourceText={translateSource} />
    </section>
  </section>;
}
