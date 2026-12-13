import { useEffect, useRef, useState } from "react";
import { Dialog } from "../../../../components/ui";
import { errorMessage } from "../../../../lib/errors";
import { listRequirementTargets, REQUIREMENT_PAGE_SIZE, requirementKinds, requirementStatus, type RequirementKind, type RequirementTarget } from "./api";
import RequirementTargetDetail from "./RequirementTargetDetail";

export default function RequirementLinkPicker({ projectId, kind, linkedIds, busy, error, onChoose, onClose, onCreateSource }: {
  projectId: string;
  kind: RequirementKind;
  linkedIds: string[];
  busy: boolean;
  error: string;
  onChoose: (targetId: string) => void;
  onClose: () => void;
  onCreateSource: () => void;
}) {
  const [targets, setTargets] = useState<RequirementTarget[]>([]);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<RequirementTarget | null>(null);
  const seq = useRef(0);
  const category = requirementKinds.find((row) => row.kind === kind)!;
  useEffect(() => {
    const request = ++seq.current;
    let active = true;
    setLoading(true); setLoadError(""); setSelected("");
    let redirecting = false;
    listRequirementTargets(projectId, kind, offset).then((page) => {
      if (!active || request !== seq.current) return;
      if (offset > 0 && offset >= page.total) {
        // After a refresh, do not publish an invalid page as a genuinely empty source.
        redirecting = true;
        setOffset(Math.floor(Math.max(0, page.total - 1) / REQUIREMENT_PAGE_SIZE) * REQUIREMENT_PAGE_SIZE);
        return;
      }
      setTargets(page.targets);
      setTotal(page.total);
    }).catch((cause) => { if (active && request === seq.current) setLoadError(errorMessage(cause)); })
      .finally(() => { if (active && request === seq.current && !redirecting) setLoading(false); });
    return () => { active = false; };
  }, [projectId, kind, offset, attempt]);
  return <Dialog open onClose={() => { if (!busy) onClose(); }} title={category.action} size="lg" dismissOnScrim={false}
    footer={<div className="gr-actions"><button className="ws-btn ws-btn-primary" disabled={busy || loading || !!loadError || !selected}
      onClick={() => onChoose(selected)}>{busy ? "正在关联…" : "关联所选记录"}</button>
      <button className="ws-btn" disabled={busy} onClick={onClose}>取消</button></div>}>
    <p className="gr-muted">选择一条真实记录，核对具体内容后关联到当前需求。</p>
    {kind === "design_version" && <p className="gr-muted">这里只列出已经批准的设计版本。</p>}
    {(loadError || error) && <p className="gr-error" role="alert">{loadError || error}
      {loadError && <button className="ws-btn" onClick={() => setAttempt((n) => n + 1)}>重新读取</button>}</p>}
    {loading ? <p role="status">正在读取可关联记录…</p> : !loadError && !targets.length ? <p className="gr-empty">
      暂无可选的{category.label}。请先创建记录，再返回关联。
      <button className="ws-btn" disabled={busy} onClick={onCreateSource}>前往创建记录</button></p> : !loadError && <fieldset className="gr-targets" disabled={busy}>
      <legend className="gr-muted">可选记录</legend>
      {targets.map((target) => {
        const linked = linkedIds.includes(target.id);
        return <div className="gr-target-row" key={target.id}>
          <label><input type="radio" name="requirement-target" value={target.id} checked={selected === target.id}
            disabled={linked || !target.valid} onChange={() => setSelected(target.id)} />
            <span><strong>{target.title}</strong><small>{linked ? "已关联" : requirementStatus(target.status)}</small>
              {!target.valid && <small>{target.invalidReason || "来源已失效"}</small>}</span></label>
          <button className="ws-btn ws-btn-quiet" aria-label={`查看${target.title}的具体内容`} onClick={() => setPreview(target)}>查看内容</button>
        </div>;
      })}
    </fieldset>}
    {total > REQUIREMENT_PAGE_SIZE && <nav className="gr-actions" aria-label="可关联记录分页">
      <button className="ws-btn" disabled={!offset || loading || busy} onClick={() => setOffset((n) => n - REQUIREMENT_PAGE_SIZE)}>上一页</button>
      <span>{offset + 1}–{Math.min(offset + REQUIREMENT_PAGE_SIZE, total)} / {total}</span>
      <button className="ws-btn" disabled={offset + REQUIREMENT_PAGE_SIZE >= total || loading || busy}
        onClick={() => setOffset((n) => n + REQUIREMENT_PAGE_SIZE)}>下一页</button></nav>}
    {preview && <RequirementTargetDetail target={preview} onClose={() => setPreview(null)} />}
  </Dialog>;
}
