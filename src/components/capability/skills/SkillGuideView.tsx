import type { ReactNode } from "react";
import { BookOpen, ClipboardList, Code2, FileText, LayoutTemplate, MessageSquareText, PackageCheck } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import type { SkillUsageGuide as Guide } from "./skillUsageGuide";
import { useSkillGuideFiles } from "./useSkillGuideFiles";
import "./skillGuide.css";

type OpenResource = (path: string, origin: HTMLButtonElement) => void;

function resourceIcon(path: string) {
  switch (path.split("/")[0].toLowerCase()) {
    case "prompts": return MessageSquareText;
    case "templates": return LayoutTemplate;
    case "scripts": return Code2;
    default: return FileText;
  }
}

function EvidenceLine({ line, references, onOpen }: {
  line: string;
  references: Guide["resources"];
  onOpen: OpenResource;
}) {
  const { t } = useLocale();
  const nodes: ReactNode[] = [];
  const extra: ReactNode[] = [];
  let offset = 0;
  for (const ref of references) {
    const Icon = resourceIcon(ref.path);
    const label = ref.label || ref.path;
    const button = (
      <button key={ref.path + nodes.length} type="button" className="sk-guide-link"
        aria-label={t("cap.skill.guide.openFile", { name: label, path: ref.path })}
        title={ref.path} onClick={(event) => onOpen(ref.path, event.currentTarget)}>
        <Icon size={13} aria-hidden="true" />{label}
      </button>
    );
    const index = line.indexOf(label, offset);
    if (index < 0) {
      extra.push(button);
    } else {
      nodes.push(line.slice(offset, index), button);
      offset = index + label.length;
    }
  }
  return <>{nodes}{line.slice(offset)}{extra.length > 0 && <span className="sk-guide-extra">{extra}</span>}</>;
}

export default function SkillGuideView({ guide, description, onOpen, installationId }: {
  guide: Guide;
  description: string;
  onOpen: OpenResource;
  installationId: string;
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
    <EvidenceLine line={value} references={byContext.get(value) ?? []} onOpen={onOpen} />
  );
  const facts = new Set([...guide.inputs, ...guide.outputs, ...guide.steps]);
  const outline = guide.outline.filter(section => !facts.has(section.text) && section.text !== description);
  const displayed = new Set([...facts, ...outline.map(section => section.text)]);
  stepContexts.forEach(contexts => contexts.forEach(context => displayed.add(context)));
  const standalone = [...byContext.keys()].filter(context => !displayed.has(context));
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
  return (
    <div className="sk-guide">
      {facts.size > 0 && (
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
      {guide.steps.length > 0 && <section>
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
