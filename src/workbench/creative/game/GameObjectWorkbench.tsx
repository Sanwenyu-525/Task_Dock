import { useId, useState, type ReactNode } from "react";
import { ClipboardCheck, Gamepad2, Handshake, Hammer, PencilRuler } from "lucide-react";
import SectionTabs from "../../../components/ui/SectionTabs";
import "./GameObjectWorkbench.css";

const views = [
  { id: "design", label: "内容设计", icon: PencilRuler },
  { id: "production", label: "工程与事项", icon: Hammer },
  { id: "playtest", label: "试玩反馈", icon: Gamepad2 },
  { id: "quality", label: "测试与验收", icon: ClipboardCheck },
  { id: "handoff", label: "Agent 交接", icon: Handshake },
] as const;
export type ObjectView = typeof views[number]["id"];

export default function GameObjectWorkbench({ initialView, children, production, playtest, quality, handoff }: {
  initialView: ObjectView; children: ReactNode; production: ReactNode; playtest: ReactNode; quality: ReactNode; handoff: ReactNode;
}) {
  const id = useId();
  const [active, setActive] = useState(initialView);
  // 首次进入才挂载；返回已经打开的制作页时保留未提交的表单。
  const [opened, setOpened] = useState<Set<ObjectView>>(() => new Set([initialView]));
  const panels = { design: children, production, playtest, quality, handoff };
  return <div className="gc-object-workbench">
    <SectionTabs items={views} activeId={active} idPrefix={id} aria-label="内容对象工作视图" onChange={(view) => {
      setActive(view);
      setOpened((prev) => prev.has(view) ? prev : new Set([...prev, view]));
    }} />
    {views.map(({ id: key }) => <div key={key} hidden={key !== active} role="tabpanel"
      id={`${id}-panel-${key}`} aria-labelledby={`${id}-tab-${key}`}>{opened.has(key) && panels[key]}</div>)}
  </div>;
}
