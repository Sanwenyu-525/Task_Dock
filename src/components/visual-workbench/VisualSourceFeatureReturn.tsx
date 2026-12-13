import { useLayoutEffect, useRef, useState } from "react";
import type { VisualSourceFeature } from "../../store/workspaceVisualFocus";
import { errorMessage } from "../../lib/errors";
import type { VisualWorkbenchPanelProps } from "./VisualWorkbenchPanel";

export default function VisualSourceFeatureReturn({ source, documentId, disabled, onOpen }: {
  source: VisualSourceFeature; documentId: string; disabled: boolean;
  onOpen: NonNullable<VisualWorkbenchPanelProps["onOpenPlanningFeature"]>;
}) {
  const mounted = useRef(false);
  const unavailable = useRef(disabled);
  unavailable.current = disabled;
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function returnToFeature() {
    if (!mounted.current || unavailable.current || inFlight.current) return;
    inFlight.current = true; setPending(true); setFailure("");
    try {
      await onOpen(source.featureId, source.planningProjectId, documentId, () => mounted.current && !unavailable.current);
    } catch (cause) { if (mounted.current) setFailure(errorMessage(cause)); }
    finally { inFlight.current = false; if (mounted.current) setPending(false); }
  }
  return <>
    <button className="btn small" type="button" disabled={disabled || pending} onClick={() => void returnToFeature()}>返回来源功能</button>
    {failure && <span className="vwb-error" role="alert">{failure}</span>}
  </>;
}
