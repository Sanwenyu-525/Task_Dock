import { useLayoutEffect, useRef, useState } from "react";
import { errorMessage } from "../../../../lib/errors";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import { readCurrentFeatureCreation, type PendingFeatureCreation } from "./featureCreationPending";
import { useLifecycleResource } from "./useLifecycleResource";
import "./lifecycleFeaturePlanning.css";

export function FeatureCreationPendingNotice({ pending, writable, onCheck, onRetry }: {
  pending: PendingFeatureCreation; writable: boolean; onCheck: () => void; onRetry: () => void;
}) {
  const busy = pending.phase === "checking" || pending.phase === "writing";
  const message = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => { if (pending.error) message.current?.focus(); }, [pending.error]);
  return <>
    {pending.error && <p role="alert" tabIndex={-1} ref={message}>{errorMessage(pending.error)}</p>}
    <p role="status">{pending.phase === "writing" ? "正在保存本次功能创建…" : pending.phase === "checking" ? "正在核对本次历史回执…"
      : pending.notObserved ? "本次读取尚未观察到提交回执，原请求仍可能完成。不会生成新的操作标识。"
      : "保存是否完成尚未确认，已锁定本次内容。可以核对原回执，或在可写时重试同一次请求。"}</p>
    <p className="lifecycle-meta">待核对：{pending.original.title} · {pending.original.planningProjectId}</p>
    <button type="button" className="btn" disabled={busy} onClick={onCheck}>核对本次保存回执</button>
    {writable && <button type="button" className="btn" disabled={busy} onClick={onRetry}>重试并找回保存结果</button>}
    {!writable && <p role="status">当前范围只读，仅可核对历史回执，不会重新提交创建。</p>}
    <p className="lifecycle-meta">可以返回来源；本窗口会保留待核对请求，关闭应用后不保证恢复。</p>
  </>;
}

export function HistoricalFeatureCreation({ pending, onSelect, onOpenFeature, onFinish }: {
  pending: PendingFeatureCreation; onSelect?: (ref: EntityRef) => void;
  onOpenFeature?: (ref: EntityRef, source: EntityRef) => void; onFinish: () => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);
  const ids = pending.historicalReceipt!;
  const current = useLifecycleResource(JSON.stringify([pending.source, pending.original.operationId, ids]),
    () => readCurrentFeatureCreation(pending), true, refresh);
  const link = !current.busy && !current.error ? current.data?.link : null;
  return <section className="lifecycle-planning-receipt" aria-label="功能创建历史回执">
    <h3 ref={heading} tabIndex={-1}>{link ? "功能规划已保存" : "历史回执已确认：曾成功提交功能"}</h3>
    <p role="status">已找回上次保存结果，没有重复创建。历史回执不代表当前功能与关系仍存在。</p>
    <dl className="lifecycle-planning-facts">
      <div><dt>功能 ID</dt><dd>{ids.featureId}</dd></div>
      <div><dt>关联 ID</dt><dd>{ids.linkId}</dd></div>
    </dl>
    {current.busy && <p role="status">正在核对当前功能与追溯关系…</p>}
    {current.error && <p role="alert">当前对象未能核对：{errorMessage(current.error)}。已保留历史提交结果。</p>}
    {!current.busy && !current.error && !link && <p role="status">{current.data?.truncated
      ? "当前关系读取范围不完整，尚不能确认原关系仍存在。" : "当前未找到原追溯关系，历史提交结果仍有效。"}</p>}
    {link && <><p>当前已核对功能「{current.data!.feature.item.title}」及原追溯关系。</p>
      {onSelect && <button type="button" className="btn primary" onClick={() => { onFinish(); onSelect(link.target); }}>查看功能详情</button>}
      {onOpenFeature && <button type="button" className="btn" onClick={() => { onFinish(); onOpenFeature(link.target, pending.source); }}>在项目规划中打开</button>}
    </>}
    {!link && <button type="button" className="btn" disabled={current.busy} onClick={() => setRefresh(value => value + 1)}>重新核对当前对象</button>}
  </section>;
}
