import { useRef, useState } from "react";
import { ArrowRight, ChevronRight, FileText } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import { Select } from "../../ui";
import type { SkillUsageGuide, SkillGuideStep } from "./skillUsageGuide";
import SkillStepData from "./SkillStepData";

interface WorkflowProps {
  guide: SkillUsageGuide;
  installationId: string;
  indexedPaths?: Set<string>;
  onOpen: (path: string, origin: HTMLButtonElement, heading?: string) => void;
}

function inputLabel(text: string) {
  return /^([^:：]{1,45})[:：]\s*\S/.exec(text)?.[1] ?? text;
}

function Step({ step, guide, installationId, indexedPaths, onOpen, register }: WorkflowProps & {
  step: SkillGuideStep;
  register: (title: string, node: HTMLDetailsElement | null) => void;
}) {
  const { t } = useLocale();
  const [visited, setVisited] = useState(false);
  const files = [...new Map(guide.resources
    .filter(ref => ref.step === step.title && indexedPaths?.has(ref.path))
    .map(ref => [ref.path, ref])).values()];
  const generated = guide.generatedFiles.filter(file => file.step === step.title);
  const commands = step.commands.filter(command => !command.example);
  const examples = step.commands.filter(command => command.example);
  const flags = [...new Set(commands[0]?.text.match(/--[\w-]+/g) ?? [])];
  const outcomes = step.outputs.filter(text => !generated.some(file => file.context === text));
  const status = step.requirement === "unspecified" ? null : t(`cap.skill.guide.${step.requirement}`);
  const hint = step.inputs.length
    ? step.inputs.map(inputLabel).join(" · ")
    : [...new Set([...files.map(file => file.path), ...step.dataReferences.map(ref => ref.name), ...flags])].join(" · ");

  return <li>
    <details ref={node => register(step.title, node)} className="sk-workflow-step"
      onToggle={event => { if (event.currentTarget.open && step.dataReferences.length) setVisited(true); }}>
      <summary aria-label={step.title}>
        <ChevronRight size={15} aria-hidden="true" />
        <span className="sk-workflow-step-label">{step.title}</span>
        {status && <span className="sk-workflow-status">{status}</span>}
        {hint && <span className="sk-workflow-hint">{hint}</span>}
      </summary>
      <div className="sk-workflow-body">
        {step.description && <p>{step.description}</p>}
        {step.requirementText && step.requirementText !== step.title && step.requirementText !== step.description && <p>{step.requirementText}</p>}
        {step.inputs.length > 0 && <ul>{step.inputs.map(input => <li key={input}>{input}</li>)}</ul>}
        {files.length > 0 && <div className="sk-workflow-files">
          <span>{t("cap.skill.guide.stepFiles")}</span>
          {files.map(file => <button key={file.path} type="button" className="sk-guide-link"
            data-tip={file.path} aria-label={t("cap.skill.guide.openFile", { name: file.label, path: file.path })}
            onClick={event => onOpen(file.path, event.currentTarget)}>
            <FileText size={13} aria-hidden="true" />{file.label}
          </button>)}
        </div>}
        {visited && step.dataReferences.length > 0 && <SkillStepData installationId={installationId} references={step.dataReferences} onOpen={onOpen} />}
        {step.parameters.length > 0 && <div><strong>{t("cap.skill.guide.commandInputs")}</strong>
          <p>{step.parameters.map(param => param.optional ? `${param.name} (${t("cap.skill.guide.optionalParameter")})` : param.name).join(" · ")}</p>
        </div>}
        {commands.map((cmd, i) => <div key={i}>
          {cmd.condition && cmd.condition !== step.description && <p>{cmd.condition}</p>}
          <pre className="sk-workflow-command"><code>{cmd.text}</code></pre>
        </div>)}
        {examples.length > 0 && <details className="sk-guide-more">
          <summary>{t("cap.skill.guide.commandExamples")}</summary>
          {examples.map((cmd, i) => <pre className="sk-workflow-command" key={i}><code>{cmd.text}</code></pre>)}
        </details>}
        {outcomes.length > 0 && <div><strong>{t("cap.skill.guide.outputs")}</strong>
          <ul>{outcomes.map(output => <li key={output}>{output}</li>)}</ul></div>}
        {generated.length > 0 && <div><strong>{t("cap.skill.guide.generated")}</strong>
          <ul>{generated.map(file => <li key={file.path + file.context}>
            {file.condition && file.condition !== step.description && file.condition !== step.requirementText && <span>{file.condition} </span>}
            {file.context}
          </li>)}</ul></div>}
      </div>
    </details>
    {step.children.length > 0 && <ol className="sk-workflow-children">
      {step.children.map(child => <Step key={child.title} step={child} guide={guide} installationId={installationId}
        indexedPaths={indexedPaths} onOpen={onOpen} register={register} />)}
    </ol>}
  </li>;
}

export default function SkillWorkflowView({ guide, installationId, indexedPaths, onOpen }: WorkflowProps) {
  const { t } = useLocale();
  const [routeIndex, setRouteIndex] = useState("0");
  const stepNodes = useRef(new Map<string, HTMLDetailsElement>());
  const route = guide.routes[Number(routeIndex)] ?? guide.routes[0];
  const first = guide.stepDetails[0];
  const fullFlow = !route || route.targetStep === first?.title;
  const findStep = (steps: SkillGuideStep[]): SkillGuideStep | undefined => {
    for (const step of steps) {
      const match = step.title === route?.targetStep ? step : findStep(step.children);
      if (match) return match;
    }
  };
  const target = fullFlow ? first : route.targetStep ? findStep(guide.stepDetails) : undefined;
  const inputs = [...new Set([
    ...(fullFlow ? guide.inputs.map(text => text.replace(/[：:]$/, "")) : []),
    ...(target?.inputs ?? []).map(inputLabel),
    ...(!fullFlow && target ? target.parameters.map(param => param.optional
      ? `${param.name} (${t("cap.skill.guide.optionalParameter")})` : param.name) : []),
  ])];
  const outputs = fullFlow ? (guide.outputs.length ? guide.outputs : guide.stepDetails.find(step =>
    step.requirement !== "conditional" && step.requirement !== "optional" && step.outputs.length)?.outputs ?? []) : target?.outputs ?? [];
  function jump(origin: HTMLButtonElement) {
    if (route.sourceHeading) return onOpen("SKILL.md", origin, route.sourceHeading);
    const node = route.targetStep && stepNodes.current.get(route.targetStep);
    if (node) {
      const overflow = node.closest<HTMLDetailsElement>(".sk-workflow-overflow");
      if (overflow) overflow.open = true;
      node.open = true;
      node.querySelector("summary")?.focus();
      node.scrollIntoView?.({ block: "nearest" });
    }
  }
  function register(title: string, node: HTMLDetailsElement | null) {
    if (node) stepNodes.current.set(title, node);
    else stepNodes.current.delete(title);
  }
  const stepList = (steps: SkillGuideStep[]) => <ol className="sk-workflow-steps">{steps.map(step =>
    <Step key={step.title} step={step} guide={guide} installationId={installationId}
      indexedPaths={indexedPaths} onOpen={onOpen} register={register} />
  )}</ol>;

  return <>
    {route && <section className="sk-workflow-start">
      <h3>{t("cap.skill.guide.start")}</h3>
      <Select value={routeIndex} onChange={setRouteIndex} ariaLabel={t("cap.skill.guide.scenario")}
        options={guide.routes.map((item, i) => ({ value: String(i), label: item.scenario }))} block />
      {route.targetStep || route.sourceHeading
        ? <button type="button" className="sk-workflow-jump" onClick={event => jump(event.currentTarget)}>
          {route.start}<ArrowRight size={15} aria-hidden="true" /></button>
        : <p>{route.start}</p>}
    </section>}
    {(inputs.length > 0 || outputs.length > 0) && <div className="sk-guide-facts">
      {inputs.length > 0 && <section><h3>{t("cap.skill.guide.inputs")}</h3>
        <p>{inputs.join(" · ")}</p></section>}
      {outputs.length > 0 && <section><h3>{t("cap.skill.guide.outputs")}</h3>
        <p>{outputs.join(" · ")}</p></section>}
    </div>}
    <section><h3>{t(fullFlow ? "cap.skill.guide.steps" : "cap.skill.guide.fullWorkflow")}</h3>
      {stepList(guide.stepDetails.slice(0, 5))}
      {guide.stepDetails.length > 5 && <details className="sk-guide-more sk-workflow-overflow">
        <summary>{t("cap.skill.guide.more", { count: guide.stepDetails.length - 5 })}</summary>
        {stepList(guide.stepDetails.slice(5))}
      </details>}
    </section>
  </>;
}
