import { useLayoutEffect, useRef, useState } from "react";
import { Checkbox, Dialog, Select } from "../../../../components/ui";
import type { EntityRef, LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { commitLifecycleImport, previewLifecycleImport, type LifecycleImportPreview, type LifecycleImportResult } from "../../../../lib/developmentLifecycleTrace";
import { errorMessage } from "../../../../lib/errors";
import { lifecyclePlanLabel } from "./lifecyclePlanLabel";
import "./lifecycleIntake.css";
import { useLifecycleMutation } from "./useLifecycleResource";

export default function LifecycleImportDialog({ workspaceProjectId, plans, allPlans = plans, open = true, onOpenExisting, onClose, onChanged }: {
  allPlans?: readonly LifecyclePlan[];
  open?: boolean; onOpenExisting?: (ref: EntityRef, source: HTMLElement) => void;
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
  const plan = writable.find(entry => entry.id === planId);
  const valid = Boolean(plan && source.trim() && text.trim());
  const duplicates = preview?.candidates.filter(candidate => candidate.duplicates.length) ?? [];
  const selectedDuplicates = duplicates.filter(candidate => selected.includes(candidate.index)).length;
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const returnTarget = useRef<HTMLButtonElement>(null);
  const opened = useRef<string | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    (returnTarget.current ?? feedback.current ?? previewTitle.current ?? editor.current)?.focus();
    opened.current = null;
  }, [open, preview, result, mutation.error]);
  function invalidate() { opened.current = null; setPreview(null); setSelected([]); setResult(null); }
  const input = { workspaceProjectId, planningProjectId: planId, source, text };
  return <Dialog open={open} panelClassName="lifecycle-import-dialog" dismissOnScrim={false} title="导入需求清单" size="lg" onClose={() => !mutation.busy && onClose()}
    footer={preview ? <>
      {selectedDuplicates > 0 && !result && <span role="status">含 {selectedDuplicates} 项疑似重复</span>}
      <button className="btn primary" type="button" disabled={mutation.busy || !valid || !selected.length}
      onClick={() => void mutation.run({ ...input, previewHash: preview.previewHash, selectedIndexes: selected },
        (operationId) => commitLifecycleImport({ ...input, previewHash: preview.previewHash,
          selectedIndexes: selected, confirmed: true, operationId }),
        (value) => { setResult(value); onChanged(); })}>
      {mutation.busy ? "正在导入…" : result ? "重试本次导入" : `确认导入 ${selected.length} 项`}</button>
      <button className="btn" type="button" disabled={mutation.busy} onClick={result ? onClose : invalidate}>
        {result ? "完成" : "返回编辑清单"}</button>
    </>
      : <button className="btn primary" type="button" disabled={!valid || mutation.busy}
        onClick={() => void mutation.run(input, async () => {
          const value = await previewLifecycleImport(input);
          if (value.workspaceProjectId !== workspaceProjectId || value.planningProjectId !== planId) {
            throw new Error("导入预览与所选项目或计划不一致，请重新预览。");
          }
          return value;
        }, (value) => {
          setPreview(value);
          setSelected(value.candidates.filter(candidate => !candidate.duplicates.length).map(candidate => candidate.index));
          setResult(null);
        })}>{mutation.busy ? "正在解析…" : "预览清单"}</button>}>
    <div className="lifecycle-form lifecycle-intake">
      {mutation.error && <p ref={feedback} tabIndex={-1} role="alert">{errorMessage(mutation.error)}</p>}
      {!preview && <>
      <p>先预览、查重并选择条目，再明确写入计划。不会自动合并或删除相似需求。</p>
      <label>写入计划（必填）<Select ariaLabel="导入计划" value={planId} disabled={mutation.busy}
        options={writable.map((plan) => ({ value: plan.id, label: lifecyclePlanLabel(plan, allPlans) }))}
        onChange={(value) => { setPlanId(value); invalidate(); }} placeholder="明确选择计划" /></label>
      <label><span>清单来源<span aria-hidden="true">（必填）</span></span><input required className="input" value={source} disabled={mutation.busy}
        onChange={(event) => { setSource(event.target.value); invalidate(); }} /></label>
      <div className="lifecycle-actions">
        <button type="button" className="btn small" disabled={mutation.busy} onClick={() => fileInput.current?.click()}>选择清单文件</button>
        <span className="lifecycle-intake-meta">TXT、Markdown 或 JSON，也可以直接粘贴</span>
        <input hidden ref={fileInput} aria-label="选择清单文件" type="file" accept=".txt,.md,.json,text/plain,application/json" disabled={mutation.busy}
        onChange={(event) => { const file = event.target.files?.[0]; if (file) void mutation.run(file.name,
          () => file.text(), (value) => { setText(value); setSource(file.name); invalidate(); });
          event.currentTarget.value = ""; }} />
      </div>
      <label><span>粘贴清单<span aria-hidden="true">（必填）</span></span><textarea ref={editor} required className="input" rows={7} value={text} disabled={mutation.busy}
        placeholder="每行一个需求，可保留 [bug]、[improvement]、[P1] 标记，或粘贴 JSON 清单"
        onChange={(event) => { setText(event.target.value); invalidate(); }} /></label>
      </>}
      {preview && <section className="lifecycle-intake-preview" aria-label="导入预览">
        <h3 ref={previewTitle} tabIndex={-1}>预览 {preview.candidates.length} 项</h3>
        <p>写入计划：{plan ? lifecyclePlanLabel(plan, allPlans) : "计划已不可写"} · 来源：{source}</p>
        {duplicates.length > 0 && !result && <p>发现 {duplicates.length} 项疑似重复，默认未选。请查看已有记录后决定是否导入。</p>}
        <ol className="lifecycle-import-list">{preview.candidates.map((candidate) => {
          const submitted = result?.results.find((row) => row.index === candidate.index);
          return <li key={candidate.index}>
            <Checkbox label={candidate.input.title} disabled={mutation.busy || Boolean(result)} checked={selected.includes(candidate.index)}
              onChange={(checked) => setSelected((previous) => checked ? [...previous, candidate.index]
                : previous.filter((index) => index !== candidate.index))} />
            <p>{candidate.input.kind === "bug" ? "Bug" : "需求"} · {candidate.input.priority ?? "未标注优先级"}</p>
            {candidate.duplicates.map(duplicate => {
              const key = `${candidate.index}:${duplicate.id}`;
              const label = `查看已有${duplicate.kind === "bug" ? " Bug" : "需求"}：${duplicate.title}`;
              return onOpenExisting ? <button key={key} type="button" className="btn small lifecycle-import-existing"
                ref={opened.current === key ? returnTarget : undefined} disabled={mutation.busy}
                onClick={event => {
                  opened.current = key;
                  onOpenExisting({ workspaceProjectId, planningProjectId: planId, id: duplicate.id, kind: "issue" }, event.currentTarget);
                }}>{label}</button> : <p key={key}>相似记录：{duplicate.title}</p>;
            })}
            {candidate.warnings.map((warning) => <p key={warning}>{warning}</p>)}
            {submitted && <p role={submitted.status === "failed" ? "alert" : "status"}>
              {submitted.status === "created" ? "已创建" : submitted.status === "replayed" ? "已确认创建，不重复写入" : "导入失败"}
              {submitted.message ? `：${submitted.message}` : ""}</p>}
          </li>;
        })}</ol>
      </section>}
      {result && <p ref={mutation.error ? undefined : feedback} tabIndex={-1} role="status">创建 {result.created} 项，确认已有 {result.replayed} 项，失败 {result.failed} 项。
        重试会保留本次条目和幂等标识；已成功条目不会重复创建。</p>}
    </div>
  </Dialog>;
}
