import { capabilityKbList, capabilityKnowledgeStats, type KnowledgeListScope } from "../../../lib/bridge";

export type ScopeContext = Readonly<{ scope: KnowledgeListScope; projectId: string | null; scopeKey: string }>;

export function makeScopeContext(scope: KnowledgeListScope, projectId: string | null): ScopeContext {
  // 当前项目不是查询身份：只有项目视图携带项目 ID。
  const queryProjectId = scope === "project" ? projectId : null;
  return { scope, projectId: queryProjectId, scopeKey: JSON.stringify([scope, queryProjectId]) };
}

export function requestProjectId(context: ScopeContext): string | undefined {
  return context.scope === "project" ? (context.projectId ?? undefined) : undefined;
}

export function sameScope(current: ScopeContext, requested: ScopeContext): boolean {
  // 引用身份也拦截切走后返回同一口径时的旧请求。
  return current === requested && current.scopeKey === requested.scopeKey;
}

export function isSharedScopeSwitch(current: ScopeContext, next: ScopeContext): boolean {
  return (current.scope === "all" && next.scope === "global")
    || (current.scope === "global" && next.scope === "all");
}

export function readScopeLists(context: ScopeContext) {
  return Promise.all([
    capabilityKnowledgeStats(),
    capabilityKbList(undefined, undefined, context.scope, requestProjectId(context)),
  ]);
}
