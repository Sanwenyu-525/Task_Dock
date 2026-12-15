import type { LifecyclePlan } from "../../../../lib/developmentLifecycle";

export function lifecyclePlanLabel(plan: LifecyclePlan, plans: readonly LifecyclePlan[]): string {
  const others = plans.filter(other => other.id !== plan.id && other.title.trim() === plan.title.trim());
  if (!others.length) return plan.title;
  const prefix = plan.id.slice(0, 8);
  const code = others.some(other => other.id.startsWith(prefix)) ? plan.id : prefix;
  const status = plan.archived ? "已归档 · " : plan.active ? "当前 · " : "";
  return `#${code} · ${status}${plan.title}`;
}
