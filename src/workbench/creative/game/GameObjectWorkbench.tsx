import { useId, useState, type ReactNode } from "react";
import {
  ClipboardCheck,
  Gamepad2,
  Handshake,
  Hammer,
  PencilRuler,
} from "lucide-react";
import SectionTabs from "../../../components/ui/SectionTabs";
import "./GameObjectWorkbench.css";

const views = [
  { id: "design", label: "内容设计", icon: PencilRuler },
  { id: "production", label: "工程与事项", icon: Hammer },
  { id: "playtest", label: "试玩反馈", icon: Gamepad2 },
  { id: "quality", label: "测试与验收", icon: ClipboardCheck },
  { id: "handoff", label: "Agent 交接", icon: Handshake },
] as const;
export type ObjectView = (typeof views)[number]["id"];

const descriptions: Record<ObjectView, string> = {
  design:
    "先定义对象目标、规则与关联关系，再保存设计快照。版本历史与对比保留每轮设计的真实内容。",
  production:
    "把制作事项、资源和工程实现关联到当前对象。影响分析汇总这些直接关联，帮助判断设计变更的影响。",
  playtest:
    "用构建或外部版本组织试玩，记录观察与证据，再关联后续制作事项。试玩观察与正式测试结果分别留痕。",
  quality:
    "测试运行关联设计版本与构建；验收决定引用当时的测试、缺陷和证据。对象状态与人工说明不会替代验收记录。",
  handoff:
    "交接当前对象的设计基线、制作目标与验收要求，再独立核验 Agent 回执。交接历史保留当时的对象 revision。",
};

export default function GameObjectWorkbench({
  initialView,
  children,
  production,
  playtest,
  quality,
  handoff,
  onViewChange,
}: {
  initialView: ObjectView;
  children: ReactNode;
  production: ReactNode;
  playtest: ReactNode;
  quality: ReactNode;
  handoff: ReactNode;
  onViewChange?: (view: ObjectView) => void;
}) {
  const id = useId();
  const [active, setActive] = useState(initialView);
  // 首次进入才挂载；返回已经打开的制作页时保留未提交的表单。
  const [opened, setOpened] = useState<Set<ObjectView>>(
    () => new Set([initialView]),
  );
  const panels = { design: children, production, playtest, quality, handoff };
  return (
    <div className="gc-object-workbench">
      <SectionTabs
        items={views}
        activeId={active}
        idPrefix={id}
        aria-label="内容对象工作视图"
        onChange={(view) => {
          setActive(view);
          setOpened((prev) =>
            prev.has(view) ? prev : new Set([...prev, view]),
          );
          onViewChange?.(view);
        }}
      />
      {views.map(({ id: key }) => (
        <div
          key={key}
          hidden={key !== active}
          role="tabpanel"
          id={`${id}-panel-${key}`}
          aria-labelledby={`${id}-tab-${key}`}
          aria-describedby={`${id}-help-${key}`}
        >
          {opened.has(key) && (
            <>
              <p className="gc-workflow-guide" id={`${id}-help-${key}`}>
                {descriptions[key]}
              </p>
              {panels[key]}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
