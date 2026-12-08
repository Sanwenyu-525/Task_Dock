import { useEffect, useId, useRef, useState } from "react";
import { Select } from "../../../components/ui";
import type { NovelContinuityObservation, NovelContinuityObservationPage } from "./continuity";
import { stampText } from "./continuity";
import { novelContinuityObservationsList } from "./continuityIpc";
import { novelContinuityReviewSource, type ContinuityReviewSource } from "./continuityReviewIpc";
import { errorText, Field } from "./shared";

type Records = { items: NovelContinuityObservation[]; total: number; nextOffset: number; hasMore: boolean };
const empty: Records = { items: [], total: 0, nextOffset: 0, hasMore: false };
const resultText = (item: NovelContinuityObservation) => item.outcome === "not_matched" ? "未再发现" : "发现问题";

function checkPage(page: NovelContinuityObservationPage, projectId: string, findingId: string, offset: number) {
  if (!page || !Array.isArray(page.items) || page.offset !== offset ||
    page.items.some(item => item.projectId !== projectId || item.findingId !== findingId) || (page.hasMore && !page.items.length)) {
    throw new Error("复查记录与当前问题不匹配，请重新读取。");
  }
  return page;
}

type Props = {
  projectId: string;
  issueId: string;
  hasSourceMarker: boolean;
  value: string;
  disabled: boolean;
  onChange: (observationId: string) => void;
};

/** 已选凭证只属于当前问题；刷新列表不改变作者选择。 */
export function ReviewWorkflowObservationPicker(props: Props) {
  return <ObservationPickerContent key={`${props.projectId}:${props.issueId}`} {...props} />;
}

function ObservationPickerContent({ projectId, issueId, hasSourceMarker, value, disabled, onChange }: Props) {
  const id = useId();
  const [source, setSource] = useState<ContinuityReviewSource | null>(null);
  const [records, setRecords] = useState<Records>(empty);
  const [selectedRecord, setSelectedRecord] = useState<NovelContinuityObservation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const request = useRef(0), pending = useRef(false);
  useEffect(() => {
    const token = ++request.current;
    pending.current = true; setLoading(true); setError("");
    void (async () => {
      const found = await novelContinuityReviewSource(projectId, { issueId });
      if (request.current !== token) return;
      if (!found) { setSource(null); return; }
      if (found.projectId !== projectId || found.issueId !== issueId) throw new Error("连续性来源与当前审校问题不匹配，请重新读取。");
      if (selectedRecord && found.findingId !== selectedRecord.findingId) throw new Error("连续性来源与已选复查记录不匹配，请重试，或主动取消引用后重新选择。");
      setSource(found);
      const page = checkPage(await novelContinuityObservationsList({ projectId, findingId: found.findingId }), projectId, found.findingId, 0);
      if (request.current === token) setRecords({ items: page.items, total: page.total, nextOffset: page.items.length, hasMore: page.hasMore });
    })().catch(cause => { if (request.current === token) setError(errorText(cause)); })
      .finally(() => { if (request.current === token) { pending.current = false; setLoading(false); } });
    return () => { ++request.current; pending.current = false; };
  }, [projectId, issueId, attempt]);

  async function loadMore() {
    if (!source || pending.current || disabled) return;
    const token = request.current;
    pending.current = true; setLoading(true); setError("");
    try {
      const page = checkPage(await novelContinuityObservationsList({ projectId, findingId: source.findingId, offset: records.nextOffset }),
        projectId, source.findingId, records.nextOffset);
      if (request.current === token) setRecords(current => ({ items: [...current.items, ...page.items.filter(item => !current.items.some(old => old.id === item.id))],
        total: page.total, nextOffset: page.offset + page.items.length, hasMore: page.hasMore }));
    } catch (cause) { if (request.current === token) setError(errorText(cause)); }
    finally { if (request.current === token) { pending.current = false; setLoading(false); } }
  }

  const eligible = records.items.filter(item => item.baseline.coverage === "structured_rules");
  const selected = selectedRecord?.id === value ? selectedRecord : eligible.find(item => item.id === value);
  const choices = selected && !eligible.some(item => item.id === selected.id) ? [selected, ...eligible] : eligible;
  if (!source && !hasSourceMarker && !value) return null;
  return <section aria-label="引用连续性规则复查" aria-busy={loading}>
    <Field label="关联连续性复查（选填）" htmlFor={id}>
      <Select id={id} ariaLabel="关联连续性复查（选填）" value={value} block disabled={disabled || loading || !source}
        options={[{ value: "", label: "仅记录人工复核，不关联规则复查" }, ...choices.map(item => ({ value: item.id,
          label: `第 ${item.sequence} 次 · ${resultText(item)} · ${stampText(item.createdAt)}` }))]}
        onChange={observationId => {
          setSelectedRecord(choices.find(item => item.id === observationId) ?? null);
          onChange(observationId);
        }} />
    </Field>
    <p className="novel-meta">可选本问题的一次结构规则检查，或留空只记录人工结论。</p>
    {loading && <p role="status" className="novel-meta">正在读取本问题的连续性复查记录…</p>}
    {!loading && !error && !source && <p className="novel-meta">{value
      ? "当前无法核验连续性来源，已选引用仍保留。请重试读取，或主动取消引用后仅记录人工复核。"
      : "未找到可核验的连续性来源，可以继续人工复核。"}</p>}
    {!loading && source && !eligible.length && !error && <p className="novel-meta">已加载记录中尚无可引用的结构规则复查；AI 建议不作为规则复查凭证。</p>}
    {selected && <section className="novel-rv-detail-desc" aria-label="选中的规则复查">
      <p>当次结果：第 {selected.sequence} 次 · {resultText(selected)} · {stampText(selected.createdAt)}</p>
      <p className="novel-meta">{selected.snapshot.ruleTitle} v{selected.snapshot.ruleVersion} · 运行：{selected.runId}</p>
      <p className="novel-meta">记录：{selected.id}</p>
      {!eligible.some(item => item.id === selected.id) && <p className="novel-meta">已选记录来自此前加载的页面，刷新列表不会替换此引用。</p>}
      <p className="novel-meta">这是当时的规则结果，不代表当前正文；请独立填写下面的人工复核结论。</p>
    </section>}
    {source && records.items.length > 0 && <p className="novel-meta">已加载 {records.items.length} / 共 {records.total} 次检查记录，其中 {eligible.length} 次为结构规则检查。</p>}
    {error && <p className="novel-field-error" role="alert">连续性复查记录读取失败：{error} {value
      ? "已选引用仍保留，保存时会核验其真实关联；可重试或主动取消引用。"
      : "可以重试，或仅记录人工复核。"}</p>}
    <div className="novel-form-actions">
      {value && <button type="button" className="novel-btn-ghost" disabled={disabled} onClick={() => {
        setSelectedRecord(null); onChange("");
      }}>取消规则复查引用</button>}
      {records.hasMore && <button type="button" className="novel-btn-ghost" disabled={disabled || loading} onClick={() => void loadMore()}>加载更早的复查记录</button>}
      <button type="button" className="novel-btn-ghost" disabled={disabled || loading} onClick={() => setAttempt(current => current + 1)}>重新读取连续性复查</button>
    </div>
  </section>;
}
