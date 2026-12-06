import type { ReactNode } from "react";
import type { CapabilityRecipeRunStep } from "../../../lib/bridge";
import { useGlobalSearchStore } from "../../../store/useGlobalSearchStore";
import { useUiStore } from "../../../store/useUiStore";
import type { Translator } from "./shared";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export default function RecipeStepOutput({ t, step }: { t: Translator; step: CapabilityRecipeRunStep }) {
  const output = step.output;
  if (output == null) return <p className="cap-muted">{t("cap.recipe.noOutputYet")}</p>;
  const raw = <pre className="cap-content">{JSON.stringify(output, null, 2)}</pre>;
  let result: ReactNode;
  if (record(output)) {
    if (output.truncated === true && typeof output.preview === "string") {
      return <><p className="cap-muted">{t("cap.recipe.outputTruncated")}</p><pre className="cap-content">{output.preview}</pre></>;
    }
    if (step.stepType === "knowledge_search" && Array.isArray(output.hits) && typeof output.query === "string" && typeof output.total === "number") {
      const hits = output.hits.filter(record);
      result = <>
        <strong>{t("cap.recipe.matches", { query: output.query, total: output.total, count: hits.length })}</strong>
        {hits.length > 0 && <ul className="rcp-hit-results">{hits.map((hit, index) => <li key={index}>
          {typeof hit.title === "string" && <strong>{hit.title}</strong>}
          {typeof hit.snippet === "string" && <p>{hit.snippet}</p>}
        </li>)}</ul>}
      </>;
    } else if (step.stepType === "save_note" && step.status === "succeeded" && typeof output.title === "string" && typeof output.noteId === "string" && output.noteId) {
      const id = output.noteId;
      result = <div className="rcp-note-result"><strong>{t("cap.recipe.savedNote", { title: output.title })}</strong>
        <button type="button" className="btn sm" onClick={() => {
          const ui = useUiStore.getState();
          if (ui.setTab("inbox") !== "switched") return;
          ui.setCollectionSub("notes");
          useGlobalSearchStore.getState().requestLocate({ category: "notes", kind: "note", id, parentId: null, keyword: "" });
        }}>{t("cap.recipe.openNote")}</button></div>;
    } else if (step.stepType === "mcp_tool" && typeof output.tool === "string") {
      const text = typeof output.content === "string" ? [output.content] : Array.isArray(output.content)
        ? output.content.filter(record).filter(item => item.type === "text" && typeof item.text === "string").map(item => String(item.text)) : [];
      result = <><strong>{t("cap.recipe.toolResult", { tool: output.tool })}</strong>{text.map((line, i) => <p className="rcp-tool-text" key={i}>{line}</p>)}</>;
    }
  }
  return result ? <div className="rcp-result">{result}<details><summary>{t("cap.recipe.rawOutput")}</summary>{raw}</details></div> : raw;
}
