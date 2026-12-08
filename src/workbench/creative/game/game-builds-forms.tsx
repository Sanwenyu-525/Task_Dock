import { useId, type FormEvent } from "react";
import Select from "../../../components/ui/Select";
import type { WorkspaceItem } from "../../../lib/bridge";
import { GAME_BUILD_STATUSES, GAME_TEST_RESULTS, type GameBuild, type GameTestRecord } from "./types";

export interface BuildDraft {
  id?: string;
  builtAt?: string;
  target: string;
  engine: string;
  config: string;
  status: string;
  logPath: string;
  logSummary: string;
  artifactPath: string;
  itemId: string;
  note: string;
}
export interface TestDraft {
  id?: string;
  testedAt?: string;
  buildId: string;
  title: string;
  scope: string;
  result: string;
  summary: string;
  defectCount: number;
  itemId: string;
  note: string;
}
export function buildDraft(build?: GameBuild): BuildDraft {
  return {
    id: build?.id, builtAt: build?.builtAt, target: build?.target ?? "", engine: build?.engine ?? "",
    config: build?.config ?? "", status: build?.status ?? "planned", logPath: build?.logPath ?? "",
    logSummary: build?.logSummary ?? "", artifactPath: build?.artifactPath ?? "", itemId: build?.itemId ?? "", note: build?.note ?? "",
  };
}
export function testDraft(test?: GameTestRecord): TestDraft {
  return {
    id: test?.id, testedAt: test?.testedAt, buildId: test?.buildId ?? "", title: test?.title ?? "",
    scope: test?.scope ?? "", result: test?.result ?? "unknown", summary: test?.summary ?? "",
    defectCount: test?.defectCount ?? 0, itemId: test?.itemId ?? "", note: test?.note ?? "",
  };
}
function itemOptions(items: WorkspaceItem[], selected: string) {
  return [
    { value: "", label: "不关联事项" },
    ...(selected && !items.some((row) => row.id === selected) ? [{ value: selected, label: "原关联事项（已失效）" }] : []),
    ...items.map((row) => ({ value: row.id, label: row.title })),
  ];
}

export function BuildEditor({ draft, items, busy, onChange, onSave, onCancel }: {
  draft: BuildDraft; items: WorkspaceItem[]; busy: boolean; onChange: (value: BuildDraft) => void;
  onSave: () => void; onCancel: () => void;
}) {
  const id = useId();
  function submit(event: FormEvent) { event.preventDefault(); onSave(); }
  return <form className="game-build-editor" aria-label={draft.id ? "编辑构建记录" : "登记构建"} onSubmit={submit}>
    <h4>{draft.id ? "编辑构建记录" : "登记构建"}</h4>
    <fieldset className="game-build-fields" disabled={busy}>
      <label htmlFor={`${id}-target`}>构建目标<input id={`${id}-target`} className="ws-input" required autoFocus placeholder="构建目标（如 Windows / Android）" value={draft.target} onChange={(e) => onChange({ ...draft, target: e.target.value })} /></label>
      <label htmlFor={`${id}-engine`}>引擎<input id={`${id}-engine`} className="ws-input" placeholder="引擎（可选）" value={draft.engine} onChange={(e) => onChange({ ...draft, engine: e.target.value })} /></label>
      <label htmlFor={`${id}-config`}>配置<input id={`${id}-config`} className="ws-input" placeholder="配置（Debug/Release）" value={draft.config} onChange={(e) => onChange({ ...draft, config: e.target.value })} /></label>
      <div className="game-build-field"><span>构建状态</span><Select ariaLabel="构建状态" value={draft.status} options={GAME_BUILD_STATUSES} onChange={(status) => onChange({ ...draft, status })} disabled={busy} /></div>
      <label className="game-build-wide" htmlFor={`${id}-log`}>日志路径<input id={`${id}-log`} className="ws-input" placeholder="日志路径（绝对路径，可选）" value={draft.logPath} onChange={(e) => onChange({ ...draft, logPath: e.target.value })} /></label>
      <label className="game-build-wide" htmlFor={`${id}-artifact`}>产物路径<input id={`${id}-artifact`} className="ws-input" placeholder="产物路径（绝对路径，可选）" value={draft.artifactPath} onChange={(e) => onChange({ ...draft, artifactPath: e.target.value })} /></label>
      <div className="game-build-field"><span>关联制作事项</span><Select ariaLabel="关联制作事项" value={draft.itemId} options={itemOptions(items, draft.itemId)} onChange={(itemId) => onChange({ ...draft, itemId })} disabled={busy} /></div>
      <label htmlFor={`${id}-summary`}>日志摘要<textarea id={`${id}-summary`} className="ws-textarea" placeholder="日志摘要（可选）" value={draft.logSummary} onChange={(e) => onChange({ ...draft, logSummary: e.target.value })} /></label>
      <label htmlFor={`${id}-note`}>备注<textarea id={`${id}-note`} className="ws-textarea" placeholder="备注（可选）" value={draft.note} onChange={(e) => onChange({ ...draft, note: e.target.value })} /></label>
    </fieldset>
    <div className="game-build-actions"><button className="ws-btn" type="submit" disabled={busy}>{busy ? "保存中…" : "保存"}</button><button className="ws-btn ws-btn-quiet" type="button" disabled={busy} onClick={onCancel}>取消</button></div>
  </form>;
}

export function TestEditor({ draft, builds, items, busy, onChange, onSave, onCancel }: {
  draft: TestDraft; builds: GameBuild[]; items: WorkspaceItem[]; busy: boolean; onChange: (value: TestDraft) => void;
  onSave: () => void; onCancel: () => void;
}) {
  const id = useId();
  return <form className="game-build-editor" aria-label={draft.id ? "编辑测试记录" : "登记测试"} onSubmit={(event) => { event.preventDefault(); onSave(); }}>
    <h4>{draft.id ? "编辑测试记录" : "登记测试"}</h4>
    <p className="ws-meta">人工执行与登记；不会生成受控自动化执行凭证。</p>
    <fieldset className="game-build-fields" disabled={busy}>
      <label htmlFor={`${id}-title`}>测试标题<input id={`${id}-title`} className="ws-input" required autoFocus placeholder="测试标题" value={draft.title} onChange={(e) => onChange({ ...draft, title: e.target.value })} /></label>
      <div className="game-build-field"><span>关联构建</span><Select ariaLabel="关联构建" value={draft.buildId} options={[
        { value: "", label: "不关联构建" },
        ...(draft.buildId && !builds.some((row) => row.id === draft.buildId) ? [{ value: draft.buildId, label: "原关联构建（未在当前批次中）" }] : []),
        ...builds.map((row) => ({ value: row.id, label: `${row.target} · ${row.config || row.id}` })),
      ]} onChange={(buildId) => onChange({ ...draft, buildId })} disabled={busy} /></div>
      <div className="game-build-field"><span>测试结果</span><Select ariaLabel="测试结果" value={draft.result} options={GAME_TEST_RESULTS} onChange={(result) => onChange({ ...draft, result })} disabled={busy} /></div>
      <label htmlFor={`${id}-defects`}>缺陷数<input id={`${id}-defects`} className="ws-input" type="number" min={0} max={100000} step={1} value={draft.defectCount} onChange={(e) => onChange({ ...draft, defectCount: Number(e.target.value) })} /></label>
      <label htmlFor={`${id}-scope`}>测试范围<input id={`${id}-scope`} className="ws-input" placeholder="测试范围（可选）" value={draft.scope} onChange={(e) => onChange({ ...draft, scope: e.target.value })} /></label>
      <div className="game-build-field"><span>关联制作事项</span><Select ariaLabel="关联制作事项" value={draft.itemId} options={itemOptions(items, draft.itemId)} onChange={(itemId) => onChange({ ...draft, itemId })} disabled={busy} /></div>
      <label htmlFor={`${id}-summary`}>结果摘要<textarea id={`${id}-summary`} className="ws-textarea"
        required={["failed", "blocked", "skipped"].includes(draft.result)}
        placeholder="失败、阻塞或跳过须填写原因" value={draft.summary} onChange={(e) => onChange({ ...draft, summary: e.target.value })} /></label>
      <label htmlFor={`${id}-note`}>备注<textarea id={`${id}-note`} className="ws-textarea" placeholder="备注（可选）" value={draft.note} onChange={(e) => onChange({ ...draft, note: e.target.value })} /></label>
    </fieldset>
    <div className="game-build-actions"><button className="ws-btn" type="submit" disabled={busy}>{busy ? "保存中…" : "保存"}</button><button className="ws-btn ws-btn-quiet" type="button" disabled={busy} onClick={onCancel}>取消</button></div>
  </form>;
}
