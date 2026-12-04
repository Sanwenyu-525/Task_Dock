import { useMemo, useState } from "react";
import GraphPreview from "../collab/editors/GraphPreview";
import PrototypeInteractionSimulator from "../collab/editors/PrototypeInteractionSimulator";
import { graphTemplate, isGraphKind } from "../collab/editors/graph-types";
import { parsePrototype } from "../collab/editors/prototype-types";
import type { VisualDocument } from "../../lib/collab";
import type { VisualResource } from "../../lib/collabResources";
import { errorMessage } from "../../lib/errors";

export function canApplyVisualStyle(resource: VisualResource, doc?: VisualDocument | null) {
  return resource.kind === "style_preset" && resource.status === "active" && !!doc &&
    isGraphKind(doc.kind) && resource.compatibleKinds.includes(doc.kind);
}

export default function VisualResourcePreview({ resource, doc }: { resource: VisualResource; doc?: VisualDocument | null }) {
  if (resource.kind === "prompt_recipe") return <RecipeViewer resource={resource} />;
  if (resource.kind === "template") {
    const sourceContent = JSON.stringify(resource.content);
    return <section className="vwb-resource-preview" aria-label="模板效果预览">
      <h4>模板效果预览</h4>
      {Array.isArray(resource.content.pages)
        ? <PrototypePreview sourceContent={sourceContent} />
        : <GraphPreview sourceContent={sourceContent} fitContent showToolbar={false} />}
    </section>;
  }
  if (resource.kind === "style_preset") {
    let source: Record<string, unknown> = { ...graphTemplate("flowchart", "sample") };
    if (canApplyVisualStyle(resource, doc) && doc) {
      try {
        const content = JSON.parse(doc.sourceContent);
        if (content && typeof content === "object" && !Array.isArray(content)) source = content;
      } catch {
        // A malformed current graph does not prevent previewing the sample.
      }
    }
    const sourceContent = JSON.stringify({ ...source, stylePreset: { id: resource.id, version: resource.version } });
    return <section className="vwb-resource-preview" aria-label="样式效果预览">
      <h4>样式效果预览</h4>
      <GraphPreview sourceContent={sourceContent} fitContent showToolbar={false} />
    </section>;
  }
  return null;
}

function PrototypePreview({ sourceContent }: { sourceContent: string }) {
  const content = useMemo(() => parsePrototype(sourceContent), [sourceContent]);
  return <PrototypeInteractionSimulator content={content} />;
}

const recipeFields: Record<string, string> = {
  id: "ID", version: "版本", goal: "目标", compatibleKinds: "适用画布",
  requiredContext: "所需上下文", recommendedTemplateId: "推荐模板",
  recommendedStylePresetId: "推荐样式", systemInstructions: "系统指令",
  userPromptTemplate: "用户提示词模板", outputContract: "输出契约",
  qualityChecklist: "质量检查清单", forbiddenBehaviors: "禁止行为",
};

function RecipeViewer({ resource }: { resource: VisualResource }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const sections = Object.entries(resource.content).map(([key, value]) => [
    recipeFields[key] ?? key,
    typeof value === "string" ? value : JSON.stringify(value, null, 2),
  ]);
  const copy = async () => {
    setError("");
    setCopied(false);
    try {
      await navigator.clipboard.writeText(sections.map(([label, value]) => `## ${label}\n${value}`).join("\n\n"));
      setCopied(true);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };
  return <section className="vwb-recipe" aria-label="提示词配方全文">
    <button type="button" className="btn small" onClick={() => void copy()}>复制完整配方</button>
    {copied && <span role="status">已复制</span>}
    {error && <p role="alert">复制失败：{error}</p>}
    {sections.map(([label, value]) => <section key={label}><h4>{label}</h4><pre>{value}</pre></section>)}
  </section>;
}
