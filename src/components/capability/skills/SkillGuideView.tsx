import SkillEvidenceLine from "./SkillEvidenceLine";
import { BookOpen, ClipboardList, PackageCheck } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import type { SkillUsageGuide as Guide } from "./skillUsageGuide";
import { useSkillGuideFiles } from "./useSkillGuideFiles";
import SkillWorkflowView from "./SkillWorkflowView";
import SkillCommandView from "./SkillCommandView";
import SkillPrincipleView from "./SkillPrincipleView";
import "./skillGuide.css";

type OpenResource = (path: string, origin: HTMLButtonElement, heading?: string) => void;

export default function SkillGuideView({ guide, description, onOpen, installationId, skillName }: {
  guide: Guide;
  description: string;
  onOpen: OpenResource;
  installationId: string;
  skillName: string;
}) {
  const { t } = useLocale();
  const index = useSkillGuideFiles(installationId, guide.resources);
  const byContext = new Map<string, Guide["resources"]>();
  const stepContexts = new Map<string, Set<string>>();
  for (const ref of guide.resources) {
    if (!index?.paths.has(ref.path)) continue;
    const refs = byContext.get(ref.context) ?? [];
    refs.push(ref);
    byContext.set(ref.context, refs);
    if (ref.step && ref.step !== ref.context) {
      const contexts = stepContexts.get(ref.step) ?? new Set<string>();
      contexts.add(ref.context);
      stepContexts.set(ref.step, contexts);
    }
  }
  const line = (value: string) => (
    <SkillEvidenceLine line={value} references={byContext.get(value) ?? []} onOpen={onOpen} />
  );
  const facts = new Set([...guide.inputs, ...guide.outputs, ...guide.steps]);
  const outline = guide.outline.filter(section => !facts.has(section.text) && section.text !== description);
  const displayed = new Set([...facts, ...outline.map(section => section.text)]);
  stepContexts.forEach(contexts => contexts.forEach(context => displayed.add(context)));
  const hasWorkflow = guide.stepDetails.length > 0;
  const stepPaths = new Set(guide.resources.filter(ref => ref.step).map(ref => ref.path));
  const standalone = [...byContext.entries()].filter(([context, refs]) =>
    !displayed.has(context) && (!hasWorkflow || refs.some(ref => !stepPaths.has(ref.path)))
  ).map(([context]) => context);
  const blocks = (values: string[], ordered = false) => {
    const Tag = ordered ? "ol" : "ul";
    const limit = ordered ? 5 : 3;
    const list = (items: string[], offset: number) => (
      <Tag className={ordered ? "sk-guide-steps" : "sk-guide-items"} start={ordered ? offset + 1 : undefined}>
        {items.map((value, i) => <li key={i}>{line(value)}
          {ordered && stepContexts.has(value) && <details className="sk-guide-more">
            <summary>{t("cap.skill.guide.stepFiles")}</summary>
            {[...stepContexts.get(value)!].map(context => <p key={context}>{line(context)}</p>)}
          </details>}
        </li>)}
      </Tag>
    );
    return <>{list(values.slice(0, limit), 0)}
      {values.length > limit && <details className="sk-guide-more">
        <summary>{t("cap.skill.guide.more", { count: values.length - limit })}</summary>
        {list(values.slice(limit), limit)}
      </details>}
    </>;
  };
  const authorGuide = <>
      {hasWorkflow && <SkillWorkflowView guide={guide} installationId={installationId} indexedPaths={index?.paths} onOpen={onOpen} />}
      {!hasWorkflow && facts.size > 0 && (
        <div className="sk-guide-facts">
          {([
            ["cap.skill.guide.inputs", ClipboardList, guide.inputs],
            ["cap.skill.guide.outputs", PackageCheck, guide.outputs],
          ] as const).map(([key, Icon, values]) => (
            <section key={key}>
              <h3><Icon size={15} aria-hidden="true" />{t(key)}</h3>
              {values.length ? blocks(values) : <p className="sk-guide-missing">{t("cap.skill.guide.unspecified")}</p>}
            </section>
          ))}
        </div>
      )}
      {!hasWorkflow && guide.steps.length > 0 && <section>
        <h3>{t("cap.skill.guide.steps")}</h3>
        {blocks(guide.steps, true)}
      </section>}
      {guide.steps.length === 0 && (
        <section>
          <h3>{t("cap.skill.guide.fromSource")}</h3>
          {outline.length ? <div className="sk-guide-outline">{outline.map((section, i) => (
            <details key={i} open={i === 0}>
              <summary>{section.title}</summary>
              <p>{line(section.text)}</p>
            </details>
          ))}</div> : <>
            {!facts.size && guide.excerpt && guide.excerpt !== description && <p>{line(guide.excerpt)}</p>}
            <p className="sk-guide-missing">{t("cap.skill.guide.noSteps")}</p>
          </>}
        </section>
      )}
      {standalone.length > 0 && <section>
        <h3>{t("cap.skill.guide.resources")}</h3>
        {blocks(standalone)}
      </section>}
  </>;
  return (
    <div className="sk-guide">
      {guide.commandGuide ? <>
        <SkillCommandView catalog={guide.commandGuide} skillName={skillName} installationId={installationId}
          index={index} onOpen={onOpen} />
        <details className="sk-guide-more sk-command-author">
          <summary>{t("cap.skill.commands.setupAndSource")}</summary>
          <div className="sk-guide">{authorGuide}</div>
        </details>
      </> : guide.principleGuide ? <>
        <SkillPrincipleView guide={guide.principleGuide} installationId={installationId} skillName={skillName} index={index} onOpen={onOpen} />
        <details className="sk-guide-more sk-command-author"><summary>{t("cap.skill.principles.author")}</summary>
          <div className="sk-guide">{authorGuide}</div>
        </details>
      </> : authorGuide}
      <div className="sk-guide-footer">
        {index?.failed ? <p className="sk-guide-missing">{t("cap.skill.guide.indexFailed")}</p>
          : index && !index.paths.size && <p className="sk-guide-missing">{t("cap.skill.guide.noReferences")}</p>}
        {guide.truncated && <p className="sk-guide-missing">{t("cap.skill.guide.partial")}</p>}
        <button className="btn sm" type="button" onClick={event => onOpen("SKILL.md", event.currentTarget)}>
          <BookOpen size={14} aria-hidden="true" />{t("cap.skill.guide.readSource")}
        </button>
      </div>
    </div>
  );
}
