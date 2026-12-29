import { useEffect, useState } from "react";
import { Dialog, InlineDisclosure } from "../../../../components/ui";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { queryLifecycleItemQuality, queryLifecycleQuality, type LifecycleQuality, type LifecycleRelease, type ReleaseReview } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { ReviewArtifact } from "./ReviewArtifact";
import { useLifecycleResource } from "./useLifecycleResource";
import "./releaseArtifactReview.css";

function checkReview(data: LifecycleQuality, featureId: string): ReleaseReview | string {
  if (data.featureId !== featureId) return "读取的验收记录不属于此功能，请重新读取。";
  if (data.readOnly) return "当前功能只读，无法绑定。";
  const latest = data.history[0];
  if (!latest) return "此功能尚无人工验收记录。";
  if (!latest.current) return `最新人工验收已过期。${latest.staleReason || ""}`;
  const artifact = latest.artifact;
  if (!artifact) return "最新人工验收未关联制品。";
  // current 由后端校验完成回执。纯完成操作会增加一次修订，原验收保持不变。
  if (!data.requiresArtifact || ![data.revision, data.revision - 1].includes(latest.featureRevision) || latest.criteriaVersion !== data.criteriaVersion
    || latest.codeSnapshot !== artifact.commit) return "功能修订、验收标准或代码提交与验收记录不一致。";
  if (artifact.verdict !== "pass") return "最新人工验收的测试报告未通过或不完整。";
  const criteria = data.criteria.split("\n").map(line => line.trim()).filter(Boolean);
  if (!criteria.length || criteria.length !== latest.results.length) return "最新人工验收没有逐条标准的完整结果。";
  const invalid = latest.results.find((row, index) => row.criterion !== criteria[index] || row.verdict !== "pass"
    || row.evidenceKind !== "artifact_test" || row.assertionStatus !== "passed"
    || !row.assertionName?.trim() || row.evidenceId !== artifact.runId);
  if (invalid) return `「${invalid.criterion}」未通过人工验收，或缺少本次执行的通过断言。`;
  return {
    reviewId: latest.id, featureRevision: latest.featureRevision, reviewedAt: latest.at, reviewer: latest.actor,
    criteriaVersion: latest.criteriaVersion, artifact,
    criteria: latest.results.map(row => ({ criterion: row.criterion, assertionName: row.assertionName!, note: row.note })),
  };
}

function ReviewSnapshot({ review }: { review: ReleaseReview }) {
  return <div className="release-artifact-review">
    <p>人工验收 · {review.reviewer} · {formatLocalizedDateTime(review.reviewedAt)} · 功能修订 {review.featureRevision}</p>
    <ReviewArtifact run={review.artifact} />
    <strong>验收标准 · {review.criteria.length} 项通过</strong>
    <ol>{review.criteria.map((row, index) => <li key={index}>{row.criterion}
      <p className="lifecycle-delivery-hint">通过断言 · {row.assertionName}</p>
      {row.note && <p className="lifecycle-prose">{row.note}</p>}
    </li>)}</ol>
    <p className="lifecycle-delivery-hint">标准版本 {review.criteriaVersion} · 验收记录 {review.reviewId}</p>
  </div>;
}

export function ReleaseArtifactDialog({ root, feature, onClose, onChoose }: {
  root: string; feature: { id: string; title: string; review?: ReleaseReview };
  onClose: () => void; onChoose: (review?: ReleaseReview) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const { data, busy, error } = useLifecycleResource(JSON.stringify([root, feature.id, refresh]),
    () => queryLifecycleQuality(root, feature.id));
  const result = data && checkReview(data, feature.id);
  const current = typeof result === "string" ? null : result;
  const same = current && current.reviewId === feature.review?.reviewId;
  return <Dialog open title="核对验收制品" size="lg" onClose={onClose}
    footer={<>
      {current && !same && <button type="button" className="btn primary" onClick={() => onChoose(current)}>
        {feature.review ? "更换验收制品" : "绑定验收制品"}</button>}
      {feature.review && <button type="button" className="btn" onClick={() => onChoose()}>移除绑定</button>}
      <button type="button" className="btn" onClick={onClose}>返回草稿</button>
    </>}>
    <div className="release-artifact-review">
      <strong>功能 · {feature.title}</strong>
      {feature.review && !same && <InlineDisclosure title={`草稿已绑定 · ${feature.review.artifact.artifactName}`}>
        <ReviewSnapshot review={feature.review} />
      </InlineDisclosure>}
      {busy && <p role="status">正在读取最新人工验收…</p>}
      {error && <p role="alert">无法读取人工验收。{errorMessage(error)}</p>}
      {typeof result === "string" && <p role="status" className="lifecycle-release-note">{result}
        {data?.featureId === feature.id && !data.readOnly && (data.requiresArtifact || feature.review)
          ? " 请到「质量与验收」核对构建和测试报告，重新登记人工验收。"
          : " 可先保留未绑定的草稿。"}</p>}
      {current && <><p role="status">{same ? "草稿已绑定最新人工验收。" : "最新人工验收全部通过。请核对制品、提交和测试结果后绑定。"}</p>
        <ReviewSnapshot review={current} /></>}
      {!busy && <div className="lifecycle-actions"><button className="btn small" type="button"
        onClick={() => setRefresh(value => value + 1)}>重新读取人工验收</button></div>}
    </div>
  </Dialog>;
}

export function missingArtifacts(release: LifecycleRelease) {
  const builds = new Set(release.items.flatMap(item => item.review ? [item.review.artifact.buildLinkId] : []));
  return release.items.filter(item => item.kind === "feature" ? item.requiresArtifact && !item.review
    : item.kind === "build" && !builds.has(item.id));
}

/** 发布前提示清单中事项的验收状态：只陈述事实，不阻断发布登记。 */
export function ItemReviewHints({ root, items }: { root: string; items: LifecycleRelease["items"] }) {
  const targets = items.filter((item) => item.kind === "item");
  const key = targets.map((item) => item.id).join(",");
  const [state, setState] = useState<{ key: string; result: { id: string; title: string; label: string; ok: boolean }[] | null; error: boolean }>({ key: "", result: null, error: false });
  useEffect(() => {
    if (!targets.length) return;
    let alive = true;
    setState({ key, result: null, error: false });
    void Promise.all(targets.map(async (item) => {
      const quality = await queryLifecycleItemQuality(root, item.id);
      const latest = quality.history[0];
      const allPass = Boolean(latest?.current && latest.results.length > 0 && latest.results.every((row) => row.verdict === "pass"));
      const label = !latest ? "未登记验收" : !latest.current ? "验收已过期，待复验"
        : allPass ? "已验收通过" : "当前验收未全部通过";
      return { id: item.id, title: item.title, label, ok: allPass };
    })).then((result) => { if (alive) setState({ key, result, error: false }); })
      .catch(() => { if (alive) setState({ key, result: null, error: true }); });
    return () => { alive = false; };
  }, [root, key]);
  if (!targets.length) return null;
  return <section className="lifecycle-delivery-section" aria-label="事项验收提示">
    <h5>事项验收提示（不阻断发布） · {targets.length} 项</h5>
    {state.key !== key && <p role="status">正在读取事项验收状态…</p>}
    {state.key === key && state.error && <p className="lifecycle-release-note" role="status">事项验收状态暂未读取；不影响发布登记，请到「质量与验收」核对。</p>}
    {state.key === key && state.result && <ul className="lifecycle-records">{state.result.map((row) => <li key={row.id}>
      <span className="lifecycle-delivery-record">事项 · {row.title} · {row.label}</span></li>)}</ul>}
    <p className="lifecycle-delivery-hint">仅作发布前提示，不阻止登记发布；验收结论仍在「质量与验收」逐条维护。</p>
  </section>;
}

export function ReleaseArtifactSummary({ release }: { release: LifecycleRelease }) {
  const missing = release.status === "draft" ? missingArtifacts(release) : [];
  const bound = release.items.filter(item => item.review);
  return <section className="lifecycle-delivery-section" aria-label="验收制品快照">
    <h5>验收制品快照 · {bound.length} 项</h5>
    {!!missing.length && <p className="lifecycle-release-note" role="status">
      {missing.map(item => item.kind === "build" ? `构建「${item.title}」(关联 ID ${item.id})` : `功能「${item.title}」`).join("、")}缺少对应的验收制品。
      请先维护版本草稿，选中对应功能并核对验收制品，保存绑定后再登记发布。</p>}
    {!bound.length && !missing.length && <p className="lifecycle-delivery-hint">{release.status === "draft"
      ? "此草稿未绑定验收制品。" : "此版本未保存制品快照，无法据此确认制品已验收。"}</p>}
    {!!bound.length && <div className="release-artifact-list">{bound.map(item => item.review &&
      <InlineDisclosure key={item.id} title={`${item.title} · ${item.review.artifact.artifactName}`}>
        <ReviewSnapshot review={item.review} />
      </InlineDisclosure>)}</div>}
  </section>;
}
