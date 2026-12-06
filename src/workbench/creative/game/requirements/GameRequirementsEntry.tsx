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
  return <section className="gr-entry" aria-label="游戏需求分析入口">
    <div><h3><ClipboardList size={18} /> 从玩家需求开始</h3>
      <p>明确玩家问题与目标体验，再核对设计、制作、测试和最终发行依据。</p></div>
    <button className="ws-btn ws-btn-primary" onClick={() => setOpen(true)}>需求分析</button>
    {open && <GameRequirementsDialog projectId={projectId} archived={archived} onClose={() => setOpen(false)} onSwitchModule={onSwitchModule} />}
  </section>;
}
