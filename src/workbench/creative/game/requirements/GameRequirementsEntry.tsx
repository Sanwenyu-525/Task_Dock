import { useState } from "react";
import { ClipboardList } from "lucide-react";
import type { CreativeModuleId } from "../../types";
import GameRequirementsDialog from "./GameRequirementsDialog";
import "./requirements.css";

export default function GameRequirementsEntry({ projectId, archived, onSwitchModule }: {
  projectId: string;
  archived: boolean;
  onSwitchModule: (id: CreativeModuleId) => void;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="ws-btn ws-btn-primary" onClick={() => setOpen(true)}>
      <ClipboardList size={15} aria-hidden="true" /> 需求分析
    </button>
    {open && <GameRequirementsDialog projectId={projectId} archived={archived} onClose={() => setOpen(false)} onSwitchModule={onSwitchModule} />}
  </>;
}
