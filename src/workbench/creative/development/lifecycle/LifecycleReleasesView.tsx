import { useEffect, useState } from "react";
import type { EntityRef, LifecyclePlan, WorkItem } from "../../../../lib/developmentLifecycle";
import { queryLifecycleReleases, type LifecycleRelease } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { LifecyclePublishDialog, LifecycleReleaseEditor, LifecycleRetroDialog } from "./LifecycleReleaseForms";
import { LifecycleSnapshotSource, type SnapshotSource } from "./LifecycleSnapshotSource";
import { useLifecycleResource } from "./useLifecycleResource";
import { LIFECYCLE_RELATION_LABELS } from "../../../../lib/developmentLifecycleTrace";
import { LIFECYCLE_NATIVE_STATUS_LABELS } from "./LifecycleViews";
import { DELIVERABLE_STATUS_LABELS } from "../../../projectManagement/labels";

const STATUS = { draft: "草稿", published: "已登记发布", withdrawn: "已登记撤回" };
const KINDS: Record<string, string> = { feature: "功能快照", bug: "Bug 快照", deliverable: "交付物快照", build: "构建快照",
  issue: "来源需求", requirement: "来源需求", task: "关联任务", acceptance: "人工验收", review: "功能人工验收", evidence: "回归证据" };
const SNAPSHOT_TERMS: Record<string, string> = { ...LIFECYCLE_RELATION_LABELS, ...DELIVERABLE_STATUS_LABELS,
  ...LIFECYCLE_NATIVE_STATUS_LABELS, pass: "通过", fail: "失败", waived: "豁免" };
function snapshotDetail(value: string, kind: string) {
  return value.replace(/^([a-z_]+)(?=[ \t]*(?:[·:：|–—\n\r]|$))/, (word) =>
    (kind === "deliverable" ? DELIVERABLE_STATUS_LABELS[word] : null) ?? SNAPSHOT_TERMS[word] ?? word);
}

export default function LifecycleReleasesView({ root, items, plans, active, revision, readOnly, onSelect, onChanged, targetReleaseId }: {
  root: string; items: readonly WorkItem[]; plans: readonly LifecyclePlan[]; active: boolean; revision: number;
  readOnly: boolean; onSelect: (ref: EntityRef) => void; onChanged: () => void;
  targetReleaseId?: string;
}) {
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<string | null>(targetReleaseId ?? null);
  const [exactId, setExactId] = useState<string | undefined>(targetReleaseId);
  const [beforeId, setBeforeId] = useState<string | undefined>();
  const [previousPages, setPreviousPages] = useState<(string | undefined)[]>([]);
  useEffect(() => { setExactId(targetReleaseId); setSelected(targetReleaseId ?? null); }, [targetReleaseId]);
  const [edit, setEdit] = useState<LifecycleRelease | "new" | null>(null);
  const [dialog, setDialog] = useState<"publish" | "withdraw" | "feedback" | null>(null);
  const [source, setSource] = useState<{ releaseId: string; target: SnapshotSource } | null>(null);
  const result = useLifecycleResource(JSON.stringify([root, exactId, beforeId]), () => queryLifecycleReleases(root,
    exactId ? { releaseId: exactId } : { beforeId }), active, revision + refresh);
  const data = result.data;
  const current = data?.releases.find((release) => release.id === selected) ?? null;
  function sourceButton(target: SnapshotSource) {
    if (!current) return null;
    return <button className="btn ghost small" type="button" aria-label={`打开原记录：${target.title}`}
      onClick={() => setSource({ releaseId: current.id, target })}>打开原记录</button>;
  }
  const editable = active && !readOnly && data?.readOnly === false && !result.error;
  function changed() { setDialog(null); if (selected) setExactId(selected); setRefresh((value) => value + 1); onChanged(); }
  if (edit && data && editable) return <LifecycleReleaseEditor root={root} release={edit === "new" ? null : edit}
    snapshot={data} items={items} onClose={() => setEdit(null)} onChanged={(id) => {
      setSelected(id); setExactId(id); setEdit(null); setRefresh((value) => value + 1); onChanged(); }} />;
  return <section className="lifecycle-detail-body" aria-label="版本清单与发布记录">
    <div className="lifecycle-actions"><h3>版本清单与发布记录</h3>
      {editable && <button className="btn" type="button" onClick={() => setEdit("new")}>建立版本清单</button>}
      <button className="btn small" type="button" disabled={result.busy} onClick={() => setRefresh((value) => value + 1)}>刷新版本</button></div>
    <div className="lifecycle-actions">
      {exactId && <button className="btn small" type="button" onClick={() => { setExactId(undefined); setSelected(null); setBeforeId(undefined); setPreviousPages([]); }}>返回版本列表</button>}
      {!exactId && previousPages.length > 0 && <button className="btn small" type="button" disabled={result.busy} onClick={() => {
        setBeforeId(previousPages[previousPages.length - 1]); setPreviousPages((pages) => pages.slice(0, -1)); setSelected(null);
      }}>上一页版本</button>}
      {!exactId && data?.nextBeforeId && <button className="btn small" type="button" disabled={result.busy} onClick={() => {
        setPreviousPages((pages) => [...pages, beforeId]); setBeforeId(data.nextBeforeId!); setSelected(null);
      }}>更早版本</button>}
    </div>
    <p>版本范围、人工结论和产物按保存时的快照追溯；发布记录描述已发生的事实，不执行部署。</p>
    {result.busy && <p role="status">正在读取版本、构建和交付物…</p>}
    {result.error && <p role="alert">{errorMessage(result.error)}</p>}
    {data?.truncated && <p role="status">只显示当前读取范围内的版本或候选，请保留历史来源核对。</p>}
    {data && !data.releases.length && <p>尚未建立版本清单。先整理本次包含的功能、Bug、构建和交付物，再建立清单。</p>}
    <ul className="lifecycle-records">{data?.releases.map((release) => <li key={release.id}>
      <button className="btn ghost small" type="button" aria-pressed={release.id === selected}
        onClick={() => setSelected(release.id)}>{release.version}</button><span>{STATUS[release.status]}{release.targetDate ? ` · 目标 ${release.targetDate}` : ""}</span>
    </li>)}</ul>
    {current && <section className="lifecycle-detail-body" aria-label="版本详情">
      <h4>{current.version} · {STATUS[current.status]}</h4>
      <div className="lifecycle-actions">
        {editable && current.status === "draft" && <><button className="btn small" type="button" onClick={() => setEdit(current)}>维护版本草稿</button>
          <button className="btn" type="button" onClick={() => setDialog("publish")}>登记发布</button></>}
        {editable && current.status === "published" && <button className="btn small" type="button" onClick={() => setDialog("withdraw")}>登记撤回</button>}
        {editable && current.status !== "draft" && <button className="btn small" type="button" onClick={() => setDialog("feedback")}>复盘并回流需求</button>}
      </div>
      <section><h5>变更说明</h5><p className="lifecycle-prose">{current.notes || "未填写"}</p></section>
      <section><h5>已知问题</h5><p className="lifecycle-prose">{current.knownIssues || "未登记已知问题，不代表没有问题。"}</p></section>
      <section aria-label="版本范围快照"><h5>版本范围快照</h5><ul className="lifecycle-records">
        {current.items.map((item) => <li key={`${item.kind}:${item.id}`}><details>
          <summary>{KINDS[item.kind]} · {item.title}</summary><p className="lifecycle-prose">{snapshotDetail(item.detail, item.kind)}</p>
          {sourceButton(item)}
          <h6>保存时的追溯信息</h6>
          {item.trace?.length ? <ul>{item.trace.map((record) => <li key={`${record.kind}:${record.id}`}>
            <strong>{KINDS[record.kind] ?? "来源记录"}：{record.title}</strong><p className="lifecycle-prose">{snapshotDetail(record.detail, record.kind)}</p>
            {sourceButton(record)}
          </li>)}</ul> : <p>该快照未包含额外追溯条目。</p>}
        </details></li>)}</ul></section>
      <section aria-label="发布事件历史"><h5>发布与撤回事实</h5>
        {!current.events.length && <p>尚无发布或撤回记录。</p>}
        <ol className="lifecycle-records">{current.events.map((event, index) => <li key={index}>
          <strong>{event.kind === "publish" ? "登记发布" : "登记撤回"} · {formatLocalizedDateTime(event.at)}</strong>
          <p>目标：{event.target} · 方式：{event.method} · 确认人：{event.actor}</p><p className="lifecycle-prose">证据：{event.evidence}</p>
        </li>)}</ol>
      </section>
      <section aria-label="版本复盘历史"><h5>复盘与反馈来源</h5><ol className="lifecycle-records">
        {current.retros.map((retro, index) => <li key={index}><p>问题：{retro.problem}</p><p>原因：{retro.cause}</p><p>改进行动：{retro.action}</p>
          {retro.issueId && retro.planningProjectId ? <button className="btn ghost small" type="button" onClick={() => onSelect({
            workspaceProjectId: root, kind: "issue", id: retro.issueId!, planningProjectId: retro.planningProjectId,
          })}>打开回流反馈</button> : <p>来源反馈已删除，复盘记录仍保留。</p>}</li>)}</ol></section>
    </section>}
    {current && editable && dialog && (dialog === "feedback" ? <LifecycleRetroDialog root={root} release={current} plans={plans}
      onClose={() => setDialog(null)} onChanged={changed} /> : <LifecyclePublishDialog root={root} release={current} kind={dialog}
      onClose={() => setDialog(null)} onChanged={changed} />)}
    {active && source && current?.id === source.releaseId && <LifecycleSnapshotSource key={`${root}:${source.target.kind}:${source.target.id}`}
      root={root} source={source.target} onClose={() => setSource(null)} />}
  </section>;
}
