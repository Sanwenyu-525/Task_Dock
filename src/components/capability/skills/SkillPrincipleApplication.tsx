import { useLayoutEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import { copyText } from "../../../lib/clipboard";
import { Select } from "../../ui";
import type { SkillPrincipleGuide } from "./skillPrincipleGuide";
import type { OpenPrincipleSource } from "./SkillPrincipleView";

interface Props {
  workflow: SkillPrincipleGuide["workflows"][number];
  model: SkillPrincipleGuide;
  rootPath: string;
  scope: string;
  skillName: string;
  editing: boolean;
  onEdit: (editing: boolean) => void;
  selection: { rule: string };
  indexedPaths?: Set<string>;
  text: (value: string) => string;
  onOpen: OpenPrincipleSource;
}

export default function SkillPrincipleApplication({ workflow, model, rootPath, scope, skillName, editing, onEdit, selection, indexedPaths, text, onOpen }: Props) {
  const { t } = useLocale();
  const [copied, setCopied] = useState<string | null>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!selection.rule || !details.current) return;
    details.current.open = true;
    copyButton.current?.focus();
  }, [selection]);
  const stop = workflow.steps.findIndex(step => step.stopFor === "review");
  const steps = editing ? workflow.steps : workflow.steps.slice(0, stop + 1);
  const scopedCheck = model.sourcePath !== rootPath ? model.checks[0] : undefined;
  function stepBody(step: typeof steps[number]) {
    const translated = text(step.text);
    return translated.startsWith(step.title) ? translated.slice(step.title.length).trim() : translated;
  }
  const instruction = t(editing ? "cap.skill.principles.changeRequest" : "cap.skill.principles.reviewRequest");
  const request = [
    t("cap.skill.principles.requestIntro", { skill: skillName, scope }), instruction,
    ...steps.map(step => step.stopFor === "review" && scopedCheck
      ? t("cap.skill.principles.scopedReview", { section: scopedCheck.title, file: model.sourcePath })
      : text(step.title) + " " + stepBody(step)),
    ...(selection.rule ? [t("cap.skill.principles.focus") + " · " + selection.rule] : []),
  ].join("\n");
  return <section className="sk-principle-job">
    <div className="sk-principle-head"><h3>{t("cap.skill.principles.apply")}</h3>
      <Select value={editing ? "change" : "review"} ariaLabel={t("cap.skill.principles.intent")} size="sm"
        options={[{ value: "review", label: t("cap.skill.principles.review") }, { value: "change", label: t("cap.skill.principles.change") }]}
        onChange={value => { onEdit(value === "change"); setCopied(null); }} />
    </div>
    <ol>{steps.map(step => <li key={step.number}>
      <strong>{text(step.title)}</strong>
      {step.stopFor === "review" && scopedCheck ? <><p>{t("cap.skill.principles.appCheck")}</p>
        <details className="sk-guide-more"><summary>{t("cap.skill.principles.reviewCriteria")} · {scopedCheck.questions.length}</summary>
          <ul>{scopedCheck.questions.map(q => <li key={q}>{text(q)}</li>)}</ul>
          <button type="button" className="sk-guide-link" onClick={e => onOpen(model.sourcePath, e.currentTarget, scopedCheck.title)}>
            {t("cap.skill.principles.source")}</button>
        </details>
      </> : <>
        <p>{stepBody(step)}</p>
        {Array.from(indexedPaths ?? []).filter(path => step.text.split(/[\s`()[\],;：，。]+/).includes(path)).map(path =>
          <button type="button" key={path} className="sk-guide-link sk-principle-source" onClick={e => onOpen(path, e.currentTarget)}>
            {path}</button>)}
      </>}
    </li>)}</ol>
    <details ref={details} className="sk-guide-more sk-principle-request">
      <summary>{t("cap.skill.principles.request")}</summary>
      <p>{request}</p>
      <button ref={copyButton} type="button" className="btn sm" onClick={async () => setCopied(await copyText(request) ? request : "")}>
        <Copy size={13} aria-hidden="true" />{t("cap.skill.principles.copy")}</button>
      {(copied === request || copied === "") && <span role="status">{t(copied ? "cap.skill.copied" : "cap.skill.commands.copyFailed")}</span>}
    </details>
    <button type="button" className="sk-guide-link sk-principle-source" onClick={e => onOpen(rootPath, e.currentTarget, workflow.sourceHeading ?? workflow.title)}>
      {t("cap.skill.principles.stepsSource")}</button>
  </section>;
}
