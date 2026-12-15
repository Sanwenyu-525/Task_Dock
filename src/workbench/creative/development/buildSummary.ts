import type { DwsBuildTrace, DwsLedgerBuild } from "./types";
import { VERDICT_LABELS } from "./types";
import { describeBuildStatus } from "./buildStatus";

export function buildGroup(build: DwsLedgerBuild) {
  const status = describeBuildStatus(build.status, build.exitCode);
  if (status.tone === "ok") return "success";
  if (status.tone === "bad") return status.label.includes("状态冲突") ? "conflict" : "failed";
  return /^(running|building)$/i.test(build.status.trim()) ? "running" : "other";
}

export function summarizeBuilds(trace: DwsBuildTrace | null) {
  // 后端按 RFC3339 的绝对时间倒序返回，未知时间排在末尾。
  const builds = trace?.builds ?? [];
  const records = new Map((trace?.acceptanceRecords ?? []).map((record) => [record.id, record]));
  function recordForLink(link: DwsBuildTrace["links"][number]) {
    const record = records.get(link.acceptanceRecordId);
    return record?.subjectKind === "task" && (!link.taskId || link.taskId === record.subjectId) ? record : null;
  }
  function repositoryForBuild(repoRoot: string) {
    if (!repoRoot || !trace) return null;
    const sources = trace.sources.filter((source) => source.available && source.repoRoot === repoRoot);
    return sources.length === 1 ? sources[0].devProjectId : null;
  }
  const partial = Boolean(trace && (trace.acceptanceError || trace.acceptanceRecordsTruncated ||
    trace.acceptanceTasksCovered < trace.acceptanceTasksTotal));
  const ledgerPartial = trace?.sources.some((source) => !source.available || source.truncated || source.reason);
  const byId = new Map<string, DwsLedgerBuild[]>();
  for (const build of builds) {
    const rows = byId.get(build.id) ?? [];
    rows.push(build);
    byId.set(build.id, rows);
  }
  const linked = new Map<DwsLedgerBuild, DwsBuildTrace["acceptanceRecords"][number]>();
  const unresolved = new Set<DwsLedgerBuild>();
  for (const link of trace?.links ?? []) {
    if (!link.buildId || !link.acceptanceRecordId) continue;
    const targets = (byId.get(link.buildId) ?? []).filter((build) =>
      link.devProjectId == null || link.devProjectId === repositoryForBuild(build.repoRoot));
    const record = recordForLink(link);
    if (targets.length !== 1 || !record) {
      targets.forEach((build) => unresolved.add(build));
      continue;
    }
    const build = targets[0];
    const prior = linked.get(build);
    if (!prior || record.createdAt > prior.createdAt) linked.set(build, record);
  }
  // 缺失的关联可能指向更新的结论，不能用较早的通过记录覆盖。
  for (const build of unresolved) linked.delete(build);
  const verdict = (build: DwsLedgerBuild) => linked.get(build)?.verdict ?? null;
  const acceptanceLabel = (build: DwsLedgerBuild) => {
    const current = verdict(build);
    if (current) return VERDICT_LABELS[current] ?? current;
    if ((byId.get(build.id)?.length ?? 0) > 1) return "编号重复，验收未确认";
    if (partial || unresolved.has(build)) return "待核对";
    return buildGroup(build) === "success" ? "待验收" : "未登记";
  };
  const latest = [...linked].sort(([, a], [, b]) => b.createdAt.localeCompare(a.createdAt))[0];
  return { builds, byId, repositoryForBuild, verdict, acceptanceLabel, partial, ledgerPartial, unresolved, records, recordForLink,
    latest: latest ? { build: latest[0], verdict: latest[1].verdict } : null };
}
