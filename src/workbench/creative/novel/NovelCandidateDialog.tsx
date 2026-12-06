import { useEffect, useRef, useState } from "react";
import { Dialog } from "../../../components/ui";
import { errorMessage } from "../../../lib/errors";
import { openWorkbenchAndWait } from "../../../lib/workbenchNav";
import { useUiStore } from "../../../store/useUiStore";
import { useOptionalProjectContext } from "../../ProjectContext";
import { CandidateResearch } from "./CandidateResearch";
import { adoptCandidate, getCandidate, saveCandidate, type NovelCandidate } from "./candidateIpc";
import "./novelCandidate.css";

type Action = "candidate" | "shelved" | "adopted";
const labels = { candidate: "待决定", shelved: "已搁置", adopted: "已采用并立项" };

export function NovelCandidateDialog({ noteId, title, original, onClose }: {
  noteId: string; title: string; original: string; onClose: () => void;
}) {
  const projectContext = useOptionalProjectContext();
  const [base, setBase] = useState<NovelCandidate | null>(null);
  const [sample, setSample] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [projectName, setProjectName] = useState(title);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [discard, setDiscard] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const writing = useRef(false);

  function show(record: NovelCandidate) {
    setBase(record);
    setIds(record.researchNoteIds);
    setSample(record.sample);
    setReason(record.reason);
  }
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void getCandidate(noteId).then((value) => {
      if (active) show(value ?? { noteId, sample: "", researchNoteIds: [], status: "candidate",
        reason: "", projectId: null, revision: 0, history: [] });
    }, (e) => { if (active) setError(errorMessage(e)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [noteId, readAttempt]);
  const adopted = base?.status === "adopted";
  const sampleChanged = base && (sample !== base.sample || ids.length !== base.researchNoteIds.length
    || ids.some((id, index) => id !== base.researchNoteIds[index]));
  const dirty = base && !adopted && (sampleChanged || reason !== base.reason || projectName !== title);
  function close() {
    if (writing.current) return;
    if (dirty) setDiscard(true);
    else onClose();
  }
  async function openProject(projectId: string) {
    setBusy(true);
    setError("");
    try {
      if (projectContext) {
        const projects = projectContext.projects.some((project) => project.id === projectId)
          ? projectContext.projects : await projectContext.refreshProjects();
        if (!projects.some((project) => project.id === projectId)) throw new Error("项目列表中未找到已立项的小说");
        if (!await projectContext.selectProject(projectId)) throw new Error("未能切换到小说项目，请重试");
        useUiStore.getState().setTab("workspace", { after: onClose });
      } else {
        const result = await openWorkbenchAndWait({ tab: "workspace", projectId });
        if (result.ok) onClose();
        else setError(result.error || "未能打开小说项目");
      }
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  async function persist(action: Action) {
    if (!base || adopted || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      let latest = base;
      if (action === "adopted") {
        if (sampleChanged || !base.revision) {
          latest = await saveCandidate({ noteId, sample, researchNoteIds: ids,
            reason: base.reason, status: base.status === "shelved" ? "shelved" : "candidate", expectedRevision: base.revision });
          setBase(latest);
        }
        latest = await adoptCandidate({ noteId, projectName: projectName.trim(), reason: reason.trim(), expectedRevision: latest.revision });
      } else {
        latest = await saveCandidate({ noteId, sample, researchNoteIds: ids, reason: reason.trim(),
          status: action, expectedRevision: base.revision });
      }
      show(latest);
      setMessage(action === "adopted" ? "小说项目与第一章已创建。试写样稿已单独保留。" :
        action === "shelved" ? "已保存搁置原因和试写样稿。" : "试写样稿和调研关联已保存。");
      setDiscard(false);
    } catch (e) { setError(errorMessage(e)); }
    finally { writing.current = false; setBusy(false); }
  }

  return <Dialog open title="小说选题与试写" onClose={close} dismissOnScrim={false} size="lg" footer={
    discard ? <>
      <span role="status">还有未保存的修改</span>
      <button type="button" className="btn" onClick={() => setDiscard(false)}>继续编辑</button>
      <button type="button" className="btn" onClick={onClose}>放弃修改并关闭</button>
    </> : <>
      {base && !adopted && <>
        <button type="button" className="btn" disabled={busy || !reason.trim()} onClick={() => void persist("shelved")}>搁置想法</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void persist("candidate")}>
          {base.status === "shelved" ? "重新列为候选" : "保存试写"}</button>
        <button type="button" className="btn primary" disabled={busy || !sample.trim() || !projectName.trim() || !reason.trim()}
          onClick={() => void persist("adopted")}>采用并立项</button>
      </>}
      {adopted && base?.projectId && <button type="button" className="btn primary" disabled={busy}
        onClick={() => { if (base.projectId) void openProject(base.projectId); }}>打开小说项目</button>}
      <button type="button" className="btn" disabled={busy} onClick={close}>返回笔记</button>
    </>
  }>
    <div className="novel-candidate" onChange={() => setMessage("")} onKeyDown={(event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopPropagation();
        if (base && !adopted) void persist(base.status === "shelved" ? "shelved" : "candidate");
      }
    }}>
      {loading && <p role="status">正在读取选题…</p>}
      {error && <div role="alert">{error} {!base && <button type="button" className="btn sm" onClick={() => setReadAttempt(readAttempt + 1)}>重新读取</button>}</div>}
      {base && <>
        <div className="candidate-heading"><strong>{title || "无标题灵感"}</strong><span>{labels[base.status]}</span></div>
        {original && <details><summary>查看原始灵感</summary><p className="candidate-original">{original}</p></details>}
        <fieldset disabled={busy} className="candidate-fields">
          <CandidateResearch noteId={noteId} ids={ids} disabled={adopted} onChange={setIds} />
          <div className="candidate-field">
            <label htmlFor="novel-candidate-sample">试写样稿</label>
            <textarea id="novel-candidate-sample" rows={6} value={sample} readOnly={adopted} onChange={(e) => setSample(e.target.value)} />
          </div>
          <div className="candidate-field">
            <label htmlFor="novel-candidate-reason">{adopted ? "采用原因" : "决定原因"}</label>
            <textarea id="novel-candidate-reason" rows={2} value={reason} readOnly={adopted}
              placeholder={adopted ? undefined : "采用或搁置前，写下做这个决定的原因"} onChange={(e) => setReason(e.target.value)} />
          </div>
          {!adopted && <div className="candidate-field">
            <label htmlFor="novel-candidate-book-title">立项书名</label>
            <input id="novel-candidate-book-title" value={projectName} maxLength={120} onChange={(e) => setProjectName(e.target.value)} />
          </div>}
        </fieldset>
        {!adopted && <p>写下样稿、决定原因和书名即可立项。第一章会从样稿开始，之后续写不会改变原样稿。</p>}
        {base.history.length > 0 && <details><summary>决定记录（{base.history.length}）</summary>
          <ol>{base.history.map((entry, index) => <li key={index}><strong>{labels[entry.status]}</strong> · {entry.reason}</li>)}</ol>
        </details>}
      </>}
      {message && <p role="status">{message}</p>}
    </div>
  </Dialog>;
}
