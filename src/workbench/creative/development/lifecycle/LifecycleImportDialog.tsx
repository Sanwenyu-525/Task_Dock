import { useState } from "react";
import { Dialog, Select } from "../../../../components/ui";
import type { LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { commitLifecycleImport, previewLifecycleImport, type LifecycleImportPreview, type LifecycleImportResult } from "../../../../lib/developmentLifecycleTrace";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleMutation } from "./useLifecycleResource";

export default function LifecycleImportDialog({ workspaceProjectId, plans, onClose, onChanged }: {
  workspaceProjectId: string; plans: readonly LifecyclePlan[]; onClose: () => void; onChanged: () => void;
}) {
  const writable = plans.filter((plan) => !plan.archived);
  const [planId, setPlanId] = useState(writable.find((plan) => plan.active)?.id ?? (writable.length === 1 ? writable[0].id : ""));
  const [source, setSource] = useState("用户清单");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<LifecycleImportPreview | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [result, setResult] = useState<LifecycleImportResult | null>(null);
  const mutation = useLifecycleMutation();
  const valid = Boolean(planId && source.trim() && text.trim());
  function invalidate() { setPreview(null); setSelected([]); setResult(null); }
  const input = { workspaceProjectId, planningProjectId: planId, source, text };
  return <Dialog open title="导入需求清单" size="lg" onClose={() => !mutation.busy && onClose()}
    footer={preview ? <button className="btn primary" type="button" disabled={mutation.busy || !selected.length}
      onClick={() => void mutation.run({ ...input, previewHash: preview.previewHash, selectedIndexes: selected },
        (operationId) => commitLifecycleImport({ ...input, previewHash: preview.previewHash,
          selectedIndexes: selected, confirmed: true, operationId }),
        (value) => { setResult(value); onChanged(); })}>
      {mutation.busy ? "正在导入…" : result ? "重试本次导入" : `确认导入 ${selected.length} 项`}</button>
      : <button className="btn primary" type="button" disabled={!valid || mutation.busy}
        onClick={() => void mutation.run(input, () => previewLifecycleImport(input), (value) => {
          setPreview(value); setSelected(value.candidates.map((candidate) => candidate.index)); setResult(null);
        })}>{mutation.busy ? "正在解析…" : "预览清单"}</button>}>
    <div className="lifecycle-form">
      <p>先预览、查重并选择条目，再明确写入计划。不会自动合并或删除相似需求。</p>
      <label>写入计划<Select ariaLabel="导入计划" value={planId} disabled={mutation.busy}
        options={writable.map((plan) => ({ value: plan.id, label: plan.title }))}
        onChange={(value) => { setPlanId(value); invalidate(); }} placeholder="明确选择计划" /></label>
      <label>清单来源<input className="input" value={source} disabled={mutation.busy}
        onChange={(event) => { setSource(event.target.value); invalidate(); }} /></label>
      <label>选择清单文件<input type="file" accept=".txt,.md,.json,text/plain,application/json" disabled={mutation.busy}
        onChange={(event) => { const file = event.target.files?.[0]; if (file) void mutation.run(file.name,
          () => file.text(), (value) => { setText(value); setSource(file.name); invalidate(); }); }} /></label>
      <label>粘贴清单<textarea className="input" rows={7} value={text} disabled={mutation.busy}
        placeholder="每行一个需求；可保留 [bug]、[improvement]、[P1] 标记，或粘贴 JSON 清单"
        onChange={(event) => { setText(event.target.value); invalidate(); }} /></label>
      {preview && <section aria-label="导入预览">
        <h3>预览 {preview.candidates.length} 项</h3>
        <ol className="lifecycle-import-list">{preview.candidates.map((candidate) => {
          const submitted = result?.results.find((row) => row.index === candidate.index);
          return <li key={candidate.index}>
            <label><input type="checkbox" disabled={mutation.busy || Boolean(result)} checked={selected.includes(candidate.index)}
              onChange={(event) => setSelected((previous) => event.target.checked ? [...previous, candidate.index]
                : previous.filter((index) => index !== candidate.index))} />{candidate.input.title}</label>
            <p>{candidate.input.kind === "bug" ? "Bug" : "需求"} · {candidate.input.priority ?? "未标注优先级"}</p>
            {candidate.duplicates.length > 0 && <p>相似记录：{candidate.duplicates.map((duplicate) => duplicate.title).join("、")}。请核对后选择。</p>}
            {candidate.warnings.map((warning) => <p key={warning}>{warning}</p>)}
            {submitted && <p role={submitted.status === "failed" ? "alert" : "status"}>
              {submitted.status === "created" ? "已创建" : submitted.status === "replayed" ? "已确认创建，不重复写入" : "导入失败"}
              {submitted.message ? `：${submitted.message}` : ""}</p>}
          </li>;
        })}</ol>
      </section>}
      {result && <p role="status">创建 {result.created} 项，确认已有 {result.replayed} 项，失败 {result.failed} 项。
        重试会保留本次条目和幂等标识；已成功条目不会重复创建。</p>}
      {mutation.error && <p role="alert">{errorMessage(mutation.error)}</p>}
    </div>
  </Dialog>;
}
