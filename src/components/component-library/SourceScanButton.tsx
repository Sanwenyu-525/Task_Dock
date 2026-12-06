import { RefreshCw } from "lucide-react";
import { t } from "../../i18n";
import type { ComponentSourceSummary } from "../../lib/componentLibrary/manifestTypes";
import RebindSourceButton from "./RebindSourceButton";

interface Props {
  source: ComponentSourceSummary | null;
  projectId: string | null;
  scanning: boolean;
  onScan: (sourceId: string) => void;
  onRebound: (source: ComponentSourceSummary) => void;
}

export default function SourceScanButton({ source, projectId, scanning, onScan, onRebound }: Props) {
  if (!source) return null;
  if (source.sourceKind === "local_project" && source.rootPath === null) {
    return <RebindSourceButton key={`${projectId}:${source.id}`} source={source} projectId={projectId}
      disabled={scanning} onRebound={onRebound} />;
  }
  return <button type="button" className="btn sm cl-ghost" onClick={() => onScan(source.id)} disabled={scanning}>
    <RefreshCw size={14} aria-hidden="true" />
    {t("cl.action.rescan")}
  </button>;
}
