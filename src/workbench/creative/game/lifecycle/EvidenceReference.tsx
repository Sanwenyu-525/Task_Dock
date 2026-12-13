import { useEffect, useState } from "react";
import Select from "../../../../components/ui/Select";
import { errorMessage } from "../../../../lib/errors";
import { gameBuildList, gameContentDesignVersionList, gameContentList } from "../ipc";
import { gameTestFactList, gameTestTrustLabel } from "../testFactApi";
import { listRequirements, REQUIREMENT_PAGE_SIZE } from "../requirements/api";
import type { EvidenceKind } from "./api";

type Choice = { value: string; label: string };
const blank = { value: "", label: "选择记录" };

async function choicesFor(projectId: string, kind: EvidenceKind, objectId: string): Promise<Choice[]> {
  if (kind === "design") {
    if (!objectId) {
      const { objects } = await gameContentList({ projectId, limit: 100 });
      return objects.map((row) => ({ value: row.id, label: row.name }));
    }
    const { versions } = await gameContentDesignVersionList({ projectId, objectId, limit: 100 });
    return versions.filter((row) => row.status === "approved")
      .map((row) => ({ value: row.id, label: `v${row.versionNo} · ${row.summary || row.contentHash.slice(0, 8)}` }));
  }
  const { builds } = await gameBuildList(projectId);
  return builds.filter((row) => row.status === "success")
    .map((row) => ({ value: row.id, label: [row.target, row.config, row.builtAt].filter(Boolean).join(" · ") }));
}

export default function EvidenceReference({ projectId, kind, value, onChange }: {
  projectId: string; kind: EvidenceKind; value: string; onChange: (id: string) => void;
}) {
  const [object, setObject] = useState<Choice | null>(null);
  const [manual, setManual] = useState(false);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [picked, setPicked] = useState<{ projectId: string; kind: EvidenceKind; choice: Choice } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const lookup = ["brief", "build", "test", "design", "release_plan", "release_receipt"].includes(kind);
  const optional = kind === "brief" || kind === "design" || kind === "feedback";
  useEffect(() => {
    if (!lookup || manual) return;
    let current = true;
    setLoading(true);
    setChoices([]);
    setError("");
    const load: Promise<{ rows: Choice[]; total?: number }> = kind === "brief"
      ? listRequirements(projectId, offset).then((page) => ({
        total: page.total,
        rows: page.requirements.map((row) => ({ value: row.id, label: row.title })),
      }))
      : kind === "test"
        ? gameTestFactList({ projectId, limit: REQUIREMENT_PAGE_SIZE, offset }).then((page) => ({
          total: page.total,
          rows: page.facts.filter((row) => row.result === "passed" && row.buildId && row.trust !== "legacy_unverified")
            .map((row) => ({ value: row.factId, label: `${row.title} · ${gameTestTrustLabel[row.trust]} · ${row.executedAt}` })),
        }))
        : choicesFor(projectId, kind, object?.value ?? "").then((rows) => ({ rows }));
    let redirecting = false;
    load.then((page) => {
      if (!current) return;
      if (page.total !== undefined && offset > 0 && offset >= page.total) {
        // The total counts server rows, not locally eligible test choices.
        redirecting = true;
        setOffset(Math.floor(Math.max(0, page.total - 1) / REQUIREMENT_PAGE_SIZE) * REQUIREMENT_PAGE_SIZE);
        return;
      }
      setTotal(page.total ?? 0);
      setChoices(page.rows);
      if (kind === "brief" || kind === "test") {
        setPicked((previous) => {
          if (!previous || previous.projectId !== projectId || previous.kind !== kind) return previous;
          const latest = page.rows.find((choice) => choice.value === previous.choice.value);
          return latest ? { ...previous, choice: latest } : previous;
        });
      }
    }, (cause) => { if (current) setError(errorMessage(cause)); })
      .finally(() => { if (current && !redirecting) setLoading(false); });
    return () => { current = false; };
  }, [projectId, kind, object, manual, lookup, attempt, offset]);
  if (!lookup && kind !== "feedback") return null;
  const label = kind === "brief" ? "关联玩家需求" : kind === "test" ? "关联测试" : kind === "design" ? "批准的设计版本"
    : kind === "feedback" ? "试玩观察 ID" : "关联构建";
  const pickingObject = kind === "design" && !object;
  const paged = kind === "brief" || kind === "test";
  const retained = paged && picked?.projectId === projectId && picked.kind === kind &&
    picked.choice.value === value && !choices.some((choice) => choice.value === value) ? picked.choice : null;
  const placeholder = loading ? "读取中…" : error ? "读取失败" : choices.length
    ? "选择记录" : kind === "test" && total > 0 ? "本页暂无符合条件的测试" : "暂无可选记录";
  if (manual || kind === "feedback") return <div className="gl-field">
    <label>{label}{optional ? "（可选）" : ""}<input className="ws-input" value={value} required={!optional}
      placeholder="记录 ID" onChange={(event) => onChange(event.target.value.trim())} /></label>
    {lookup && <button type="button" className="ws-btn ws-btn-quiet" onClick={() => { setManual(false); onChange(""); }}>从项目中选择</button>}
  </div>;
  return <div className="gl-field">
    <span>{pickingObject ? "游戏内容对象（外部设计可留空）" : kind === "brief" ? "关联玩家需求（可选）" : label}</span>
    <div className="gl-controls">
      <Select ariaLabel={pickingObject ? "游戏内容对象" : label} value={pickingObject ? "" : value} disabled={loading || !!error}
        options={[{ ...blank, label: placeholder }, ...(retained ? [retained] : []), ...choices]}
        onChange={(id) => {
          if (pickingObject) setObject(choices.find((row) => row.value === id) ?? null);
          else {
            const choice = choices.find((row) => row.value === id) ?? (retained?.value === id ? retained : null);
            if (paged) setPicked(choice ? { projectId, kind, choice } : null);
            onChange(id);
          }
        }} />
      {object && <button className="ws-btn ws-btn-quiet" type="button" onClick={() => { setObject(null); onChange(""); }}>{object.label} · 重选对象</button>}
      <button className="ws-btn ws-btn-quiet" type="button" onClick={() => setManual(true)}>输入记录 ID</button>
    </div>
    {(kind === "brief" || kind === "test") && total > REQUIREMENT_PAGE_SIZE && <div className="gl-controls">
      <button type="button" className="ws-btn ws-btn-quiet" disabled={loading || offset === 0}
        onClick={() => setOffset(offset - REQUIREMENT_PAGE_SIZE)}>{kind === "test" ? "上一页测试" : "上一页需求"}</button>
      <button type="button" className="ws-btn ws-btn-quiet" disabled={loading || offset + REQUIREMENT_PAGE_SIZE >= total}
        onClick={() => setOffset(offset + REQUIREMENT_PAGE_SIZE)}>{kind === "test" ? "下一页测试" : "下一页需求"}</button>
    </div>}
    {error && <div className="gl-error" role="alert">{error} <button type="button" className="ws-btn" onClick={() => setAttempt((n) => n + 1)}>重新读取</button></div>}
  </div>;
}
