import { useEffect, useState } from "react";
import { useLocale } from "../../../hooks/useLocale";
import { capabilitySkillFileContent } from "../../../lib/bridge";
import { buildSkillPrincipleGuide, type SkillPrincipleGuide } from "./skillPrincipleGuide";
import { translatePrincipleText } from "../../../locales/zh-CN/skill-principle-terms";
import SkillPrincipleRules from "./SkillPrincipleRules";
import SkillPrincipleApplication from "./SkillPrincipleApplication";
import "./skillPrinciples.css";

export type OpenPrincipleSource = (path: string, origin: HTMLButtonElement, heading?: string) => void;
interface Props {
  guide: SkillPrincipleGuide;
  installationId: string;
  skillName: string;
  index: { paths: Set<string>; failed: boolean } | null;
  onOpen: OpenPrincipleSource;
}

function ScopedGuide({ guide, installationId, index, onOpen, skillName, path, scope }: Props & { path?: string; scope: string }) {
  const { locale, t } = useLocale();
  const [load, setLoad] = useState<{ model: SkillPrincipleGuide | null; partial: boolean } | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState({ rule: "" });
  const verified = !!path && index?.paths.has(path);
  useEffect(() => {
    if (!path || !verified) return;
    let current = true;
    capabilitySkillFileContent(installationId, path).then(file => {
      if (!current) return;
      if (file.kind !== "markdown" && file.kind !== "text") { setLoad("error"); return; }
      setLoad({ model: buildSkillPrincipleGuide(file.content, path), partial: file.truncated });
    }).catch(() => { if (current) setLoad("error"); });
    return () => { current = false; };
  }, [path, verified, installationId, attempt]);

  const model = path ? load && load !== "error" && load.model : guide;
  const text = (value: string) => locale === "zh-CN" ? translatePrincipleText(value) : value;
  if (!model) return <div className="sk-principle-content">
    <p role={load === "error" ? "alert" : "status"}>{t(!index || (verified && !load) ? "cap.skill.principles.scopeLoading"
      : load === "error" || index.failed && !verified ? "cap.skill.principles.scopeFailed"
      : !verified ? "cap.skill.principles.scopeMissing" : "cap.skill.principles.scopeNoRules")}</p>
    {load === "error" && <button type="button" className="btn sm" onClick={() => { setLoad(null); setAttempt(n => n + 1); }}>{t("common.retry")}</button>}
    {verified && path && <button type="button" className="sk-guide-link" onClick={e => onOpen(path, e.currentTarget)}>{t("cap.skill.principles.openManual")}</button>}
    {load && load !== "error" && load.partial && <p className="sk-guide-missing">{t("cap.skill.guide.partial")}</p>}
  </div>;
  const workflow = guide.workflows.find(flow => flow.steps.some(step => step.stopFor === "review"));
  return <div className="sk-principle-content">
    {workflow && <SkillPrincipleApplication workflow={workflow} model={model} rootPath={guide.sourcePath} scope={scope}
      skillName={skillName} editing={editing} onEdit={setEditing} selection={selection} indexedPaths={index?.paths} text={text} onOpen={onOpen} />}
    <SkillPrincipleRules model={model} root={guide} text={text} onOpen={onOpen}
      onUse={workflow ? rule => setSelection({ rule }) : undefined} chosen={selection.rule} />
    {path && (model.truncated || load && load !== "error" && load.partial) && <p className="sk-guide-missing">{t("cap.skill.guide.partial")}</p>}
  </div>;
}

export default function SkillPrincipleView(props: Props) {
  const { t, locale } = useLocale();
  const [selected, setSelected] = useState(0);
  const choices = props.guide.applicability?.choices ?? [];
  const choice = choices[selected];
  const text = (value: string) => locale === "zh-CN" ? translatePrincipleText(value) : value;
  return <div className="sk-principles">
    {choices.length > 0 && <section className="sk-principle-scope">
      <div className="sk-principle-head"><h3>{t("cap.skill.principles.targets")}</h3>
        <div role="group" className="sk-principle-choices ui-horizontal-tabs" aria-label={t("cap.skill.principles.targets")}>
          {choices.map((item, i) => <button type="button" key={i} aria-pressed={i === selected}
            onClick={() => setSelected(i)}>{text(item.label)}</button>)}
        </div>
      </div>
      {choice?.text && <p>{text(choice.text)}</p>}
    </section>}
    <ScopedGuide key={selected} {...props} path={choice?.referencePath} scope={choice ? text(choice.label) : t("cap.skill.principles.ungrouped")} />
  </div>;
}
