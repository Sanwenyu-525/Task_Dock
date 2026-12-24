import { useState } from "react";
import { Dialog, InlineDisclosure } from "../../../../components/ui";
import { projectHubDeliverableHistory, projectHubGetProject, workspaceItemList } from "../../../../lib/bridge";
import { queryLifecycleObject, type EntityRef } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { WorkbenchDetailFacts } from "../../../pageDetail";
import { deliverableKindLabel, deliverableStatusLabel } from "../../../projectManagement/labels";
import LifecycleEvidenceDetail from "./LifecycleEvidenceDetail";
import { ITEM_STATUS_LABELS } from "./lifecycleStatus";
import { LifecycleObjectDetail } from "./LifecycleObjectDetail";
import { useLifecycleResource } from "./useLifecycleResource";

export type SnapshotSource = { kind: string; id: string; title: string };
type SourceProps = { root: string; source: SnapshotSource; onClose: () => void };

function objectKind(kind: string): EntityRef["kind"] | null {
  if (kind === "bug" || kind === "requirement" || kind === "issue") return "issue";
  return kind === "feature" || kind === "task" || kind === "collab_plan" ? kind : null;
}

/** 来源页保持原版本与快照；此层只读取所选对象的当前状态。 */
export function LifecycleSnapshotSource(props: SourceProps) {
  return <SnapshotSourcePanel key={JSON.stringify([props.root, props.source.kind, props.source.id])} {...props} />;
}

function SnapshotSourcePanel({ root, source, onClose }: SourceProps) {
  const kind = objectKind(source.kind);
  const [selected, setSelected] = useState<EntityRef | null>(() => kind ? {
    workspaceProjectId: root, planningProjectId: null, kind, id: source.id,
  } : null);
  const [origins, setOrigins] = useState<EntityRef[]>([]);
  const returnLabel = origins.length ? "返回来源对象" : "返回版本快照";
  function returnToSource() {
    const previous = origins[origins.length - 1];
    if (!previous) { onClose(); return; }
    setOrigins((values) => values.slice(0, -1));
    setSelected(previous);
  }
  if (selected) return <SnapshotObject root={root} target={selected} title={source.title}
    returnLabel={returnLabel} onReturn={returnToSource} onClose={onClose} onSelect={(ref, current) => {
      setOrigins((values) => [...values, current]); setSelected(ref);
    }} />;
  if (source.kind === "deliverable") return <SnapshotDeliverable root={root} source={source} onClose={onClose} />;
  if (source.kind === "item") return <SnapshotItem root={root} source={source} onClose={onClose} />;
  const evidenceKind = source.kind === "evidence" ? "collab" : source.kind;
  if (["collab", "build", "review", "acceptance", "handoff"].includes(evidenceKind)) {
    return <LifecycleEvidenceDetail workspaceProjectId={root} evidence={{ ...source, kind: evidenceKind }}
      sourceLabel="版本快照" onClose={onClose} />;
  }
  return <Dialog open title="版本来源对象" onClose={onClose}
    footer={<button className="btn" type="button" onClick={onClose}>返回版本快照</button>}>
    <p role="status">暂不支持打开这类来源对象。版本中保存的快照仍可查看。</p>
  </Dialog>;
}

function SnapshotObject({ root, target, title, returnLabel, onReturn, onClose, onSelect }: {
  root: string; target: EntityRef; title: string; returnLabel: string; onReturn: () => void; onClose: () => void;
  onSelect: (ref: EntityRef, current: EntityRef) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const detail = useLifecycleResource(JSON.stringify([root, target]), async () => {
    if (target.workspaceProjectId !== root) throw new Error("来源对象不属于当前项目");
    const result = await queryLifecycleObject(target);
    const ref = result.item.ref;
    if (ref.workspaceProjectId !== root || ref.kind !== target.kind || ref.id !== target.id) {
      throw new Error("原对象详情与所选来源不一致");
    }
    return result;
  }, true, refresh);
  if (detail.data && !detail.error) return <LifecycleObjectDetail key={JSON.stringify(detail.data.item.ref)}
    detail={detail.data} readOnly={detail.data.item.archived} onClose={onClose} onReturn={onReturn} returnLabel={returnLabel}
    onSelect={(ref) => onSelect(ref, detail.data!.item.ref)} onChanged={() => setRefresh((value) => value + 1)} />;
  return <Dialog open title={title || "版本来源对象"} ariaLabel="版本来源对象" onClose={onClose}
    footer={<button className="btn" type="button" onClick={onReturn}>{returnLabel}</button>}>
    {detail.busy && <p role="status">正在读取原对象的当前信息…</p>}
    {detail.error && <><p role="alert">原对象已删除、不可访问或读取失败：{errorMessage(detail.error)}。版本快照仍保留。</p>
      <button className="btn small" type="button" disabled={detail.busy} onClick={() => setRefresh((value) => value + 1)}>重试读取原对象</button></>}
  </Dialog>;
}

function SnapshotItem({ root, source, onClose }: SourceProps) {
  const [refresh, setRefresh] = useState(0);
  const identity = JSON.stringify([root, source.id]);
  const list = useLifecycleResource(identity, () => workspaceItemList(root), true, refresh);
  const item = list.data?.items.find((entry) => entry.id === source.id);
  return <Dialog open title={item?.title || source.title || "开发事项当前详情"} ariaLabel="开发事项当前详情" size="lg" onClose={onClose}
    footer={<button className="btn" type="button" onClick={onClose}>返回版本快照</button>}>
    <div className="lifecycle-detail-body">
      <p className="lifecycle-meta">当前开发事项状态 · 只读查看。返回后仍是版本保存时的快照。</p>
      {list.busy && !list.data && <p role="status">正在读取当前开发事项…</p>}
      {list.error && <><p role="alert">开发事项已删除、不可访问或读取失败：{errorMessage(list.error)}</p>
        <button className="btn small" type="button" disabled={list.busy} onClick={() => setRefresh((value) => value + 1)}>重试读取原对象</button></>}
      {list.data && !list.error && !item && <p role="alert">开发事项已删除或不在当前项目中，版本快照仍保留。</p>}
      {item && <dl className="lifecycle-delivery-facts" aria-label="当前事项状态">
        <div><dt>当前状态</dt><dd>{ITEM_STATUS_LABELS[item.status] ?? item.status}</dd></div>
        <div><dt>阶段</dt><dd>{item.stage || "未分阶段"}</dd></div>
        <div><dt>最近更新</dt><dd>{formatLocalizedDateTime(item.updatedAt)}</dd></div>
      </dl>}
    </div>
  </Dialog>;
}

function SnapshotDeliverable({ root, source, onClose }: SourceProps) {
  const [refresh, setRefresh] = useState(0);
  const identity = JSON.stringify([root, source.id]);
  const project = useLifecycleResource(identity, async () => {
    const result = await projectHubGetProject(root);
    if (result.project.id !== root) throw new Error("交付物详情不属于当前项目");
    return result;
  }, true, refresh);
  const history = useLifecycleResource(identity, () => projectHubDeliverableHistory(root, source.id), true, refresh);
  const snapshot = project.data;
  const item = snapshot?.deliverables.find((entry) => entry.id === source.id);
  return <Dialog open title={item?.title || source.title || "交付物当前详情"} ariaLabel="交付物当前详情" size="lg" onClose={onClose}
    footer={<button className="btn" type="button" onClick={onClose}>返回版本快照</button>}>
    <div className="lifecycle-detail-body">
      <p className="lifecycle-meta">当前交付物登记与验收历史 · 只读查看。返回后仍是版本保存时的快照。</p>
      {project.busy && <p role="status">正在读取当前交付物…</p>}
      {project.error && <p role="alert">交付物已删除、不可访问或读取失败：{errorMessage(project.error)}</p>}
      {(project.error || history.error) && <button className="btn small" type="button" disabled={project.busy || history.busy}
        onClick={() => setRefresh((value) => value + 1)}>重试读取交付物</button>}
      {snapshot && !project.error && <>
        {snapshot.project.status === "archived" && <p role="status">项目已归档，只读查看。</p>}
        {!item && <p role="status">交付物登记已删除或当前不可访问，版本快照仍保留。以下历史不代表登记仍存在。</p>}
        {item && <section aria-label="交付物当前信息"><WorkbenchDetailFacts rows={[
          { label: "状态", value: deliverableStatusLabel(item.status) },
          { label: "类型", value: deliverableKindLabel(item.kind) },
          { label: "关联阶段", value: snapshot.phases.find((phase) => phase.id === item.phaseId)?.name || "未关联阶段" },
          { label: "本地文件", value: item.targetPath || "未关联" },
          { label: "外部链接", value: item.externalUrl || "未关联" },
          { label: "交付证据", value: item.evidence || "未填写" },
          item.producedAt ? { label: "首次产出", value: formatLocalizedDateTime(item.producedAt) } : null,
          item.submittedAt ? { label: "最近提交", value: formatLocalizedDateTime(item.submittedAt) } : null,
          item.acceptedAt ? { label: "验收时间", value: formatLocalizedDateTime(item.acceptedAt) } : null,
          item.reviewNote ? { label: "验收意见", value: item.reviewNote } : null,
          item.rejectedAt ? { label: item.status === "rejected" ? "驳回时间" : "上次驳回时间", value: formatLocalizedDateTime(item.rejectedAt) } : null,
          item.rejectReason ? { label: item.status === "rejected" ? "驳回原因" : "上次驳回原因", value: item.rejectReason } : null,
        ]} /></section>}
        <section aria-label="交付物验收历史"><h4>验收历史</h4>
          {history.busy && <p role="status">正在读取验收历史…</p>}
          {history.error && <p role="alert">验收历史读取失败：{errorMessage(history.error)}</p>}
          {history.data && !history.error && (history.data.length ? <ol className="lifecycle-records">{history.data.map((entry) => <li key={entry.id}>
            <p>{entry.summary || "交付物历史记录"}</p><p className="lifecycle-meta">{entry.actor} · {formatLocalizedDateTime(entry.createdAt)}</p>
            {entry.payload && <InlineDisclosure title="查看当次原始记录"><pre className="lifecycle-prose">{JSON.stringify(entry.payload, null, 2)}</pre></InlineDisclosure>}
          </li>)}</ol> : <p>没有保留的验收历史。</p>)}
        </section>
      </>}
    </div>
  </Dialog>;
}
