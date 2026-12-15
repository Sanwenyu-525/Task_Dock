import { useState } from "react";
import { Dialog } from "../../../components/ui";
import type { EntityRef, LifecyclePlan } from "../../../lib/developmentLifecycle";
import { LifecycleObjectDetail } from "./lifecycle/LifecycleObjectDetail";
import { useLifecycleObject } from "./lifecycle/useLifecycleQuery";

export function FailureBugDetail({ target, readOnly, plans, onClose }: {
  target: EntityRef; readOnly: boolean; plans: LifecyclePlan[]; onClose: () => void;
}) {
  const [stack, setStack] = useState<EntityRef[]>([]);
  const [version, setVersion] = useState(0);
  const selected = stack.at(-1) ?? target;
  const { data, busy, error } = useLifecycleObject(selected, version);
  const back = stack.length ? () => setStack(previous => previous.slice(0, -1)) : onClose;
  const reload = () => setVersion(previous => previous + 1);
  if (!data) return <Dialog open title="工作项详情" onClose={back}>
    {busy && <p role="status">正在读取详情…</p>}
    {error && <p role="alert">{error} <button type="button" className="btn small" onClick={reload}>重新读取</button></p>}
  </Dialog>;
  return <LifecycleObjectDetail key={JSON.stringify(selected)} detail={data} plans={plans}
    readOnly={readOnly || data.item.archived || plans.some(plan => plan.id === selected.planningProjectId && plan.archived)}
    onSelect={next => setStack(previous => [...previous, next])} onChanged={reload} onClose={back}
    onReturn={back} returnLabel={stack.length ? "返回来源对象" : "返回关联流程"} />;
}
