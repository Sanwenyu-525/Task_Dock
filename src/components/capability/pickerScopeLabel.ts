import type { MessageKey } from "../../i18n";

const labels: Readonly<Record<string, MessageKey>> = {
  personal: "cap.kb.kind.personal",
  project: "cap.skill.scope.project",
  workspace: "cap.skill.scope.workspace",
  global: "cap.skill.scope.global",
  user: "cap.skill.scope.user",
  custom: "cap.skill.scope.custom",
  managed: "cap.skill.scope.managed",
};

export function pickerScopeLabel(t: (key: MessageKey) => string, scope: string) {
  return Object.hasOwn(labels, scope) ? t(labels[scope]) : scope;
}
