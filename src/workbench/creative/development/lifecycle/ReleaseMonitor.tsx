import { useEffect, useRef, useState } from "react";
import { Dialog } from "../../../../components/ui";
import type { EntityRef, LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { queryReleaseMonitor, runMonitorAction, type LifecycleRelease, type MonitorAction } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";

interface Props {
  root: string; release: LifecycleRelease; plans: readonly LifecyclePlan[]; writable: boolean;
  onSelect: (ref: EntityRef) => void; onChanged: () => void;
}
const actions = { check: "健康检查", file: "转 Bug", resolve: "登记修复", retest: "上线复测", close: "人工验收并关闭" };
const statuses: Record<string,string> = { open: "待处理", triaged: "已分诊", in_progress: "修复中",
  resolved: "已解决", verified: "已验证", closed: "已关闭" };

export function ReleaseMonitor(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="btn small" type="button" onClick={() => setOpen(true)}>上线监控</button>
    {open && <MonitorDialog {...props} close={() => setOpen(false)} />}
  </>;
}

function MonitorDialog({ root, release, plans, writable, onSelect, onChanged, close }: Props & { close: () => void }) {
  const [refresh, setRefresh] = useState(0);
  const [plan, setPlan] = useState("");
  const [target, setTarget] = useState("");
  const [note, setNote] = useState("");
  const [auto, setAuto] = useState(false);
  const [failed, setFailed] = useState(false);
  const source = useLifecycleResource(JSON.stringify([root, release.id, refresh]), () => queryReleaseMonitor(root, release.id));
  const mutation = useLifecycleMutation();
  const view = source.data;
  const last = view?.history[0];
  const incident = last?.incident;
  const status = view?.issueStatus;
  const canClose = last?.action === "retest" && last.healthy && last.testedRevision === view?.issueRevision
    && view?.fixes.some(([id]) => id === last.testedRelease);
  const locked = !writable || mutation.busy || source.busy || !!source.error || failed || !view?.endpoint
    || (!!incident && incident.endpoint !== view.endpoint);
  const canCheck = !locked && release.status === "published" && view?.fixes.some(([id]) => id === release.id);
  const writablePlans = plans.filter(p => !p.archived);
  const reload = () => { setFailed(false); setRefresh(v => v + 1); };
  async function submit(action: MonitorAction) {
    if (locked || !view?.endpoint || (action === "check" && !canCheck)) return;
    const request = { releaseId: release.id, revision: view.revision, sequence: last?.sequence ?? 0,
      issueRevision: view.issueRevision, endpoint: view.endpoint, action,
      planId: action === "file" ? plan : undefined, targetId: action === "retest" ? target : undefined,
      note: action === "resolve" || action === "close" ? note.trim() : undefined };
    let saved = false;
    await mutation.run(request, operationId => runMonitorAction(root, { ...request, operationId }), entry => {
      saved = true;
      if (entry.incident) setAuto(false);
      setNote("");
      reload();
      if (action !== "check") onChanged();
    });
    if (!saved) { setAuto(false); setFailed(true); }
  }
  const tick = useRef(submit);
  tick.current = submit;
  useEffect(() => {
    if (!auto || !canCheck || incident) return;
    const timer = window.setTimeout(() => void tick.current("check"), 60000);
    return () => window.clearTimeout(timer);
  }, [auto, canCheck, incident, refresh]);
  return <Dialog open size="lg" title="上线监控" onClose={() => { if (!mutation.busy) close(); }}>
    <div className="lifecycle-form">
      <strong>版本 {release.version}</strong>
      {source.busy && <p role="status">正在读取检查记录…</p>}
      {source.error && <p role="alert">{errorMessage(source.error)}</p>}
      {view && <>
        <p className="lifecycle-prose">{view.endpoint ?? "请在 " + view.config + " 为项目 " + root + " 配置健康检查地址。"}</p>
        {release.status === "published" && <>
          <button type="button" className="btn small" disabled={!canCheck} onClick={() => void submit("check")}>立即检查</button>
          {!incident && <label><input type="checkbox" checked={auto} disabled={!canCheck}
            onChange={e => setAuto(e.target.checked)} />每分钟检查一次，发现异常或关闭窗口时停止</label>}
        </>}
        {incident && <>
          <p role="alert">待处理故障 · {incident.failure}</p>
          {incident.endpoint !== view.endpoint && <p role="alert">请恢复原检查地址 {incident.endpoint} 后处理故障。</p>}
          {!incident.issueId ? <>
            <label>反馈计划<select value={plan} disabled={locked} onChange={e => setPlan(e.target.value)}>
              <option value="">选择可写计划</option>
              {writablePlans.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select></label>
            {!writablePlans.length && <p>请先创建或恢复本项目的反馈计划。</p>}
            <button type="button" className="btn primary" disabled={locked || !writablePlans.some(p => p.id === plan)}
              onClick={() => void submit("file")}>转为 Bug</button>
          </> : <>
            <button className="btn small" type="button" disabled={mutation.busy || !status} onClick={() => {
              close(); onSelect({ workspaceProjectId: root, kind: "issue", id: incident.issueId!, planningProjectId: incident.planId });
            }}>查看 Bug · {status ? statuses[status] ?? status : "不可用"}</button>
            {status && ["open","triaged","in_progress"].includes(status) && <>
              <label>修复说明<textarea disabled={locked} value={note} onChange={e => setNote(e.target.value)} /></label>
              <button className="btn primary" type="button" disabled={locked || !note.trim()} onClick={() => void submit("resolve")}>登记修复</button>
            </>}
            {status && ["resolved","verified","closed"].includes(status) && <>
              <label>复测版本<select value={target} disabled={locked} onChange={e => { setTarget(e.target.value); setNote(""); }}>
                <option value="">选择已上线的版本</option>
                {view.fixes.map(([id,version]) => <option key={id} value={id}>{version}</option>)}
              </select></label>
              <button type="button" className="btn small" disabled={locked || !view.fixes.some(([id]) => id === target)}
                onClick={() => void submit("retest")}>复测并记录证据</button>
              <p>复测失败会重新打开 Bug。复测通过后，请核对业务功能并确认验收。</p>
              {canClose && (!target || target === last.testedRelease) && <>
                <strong>{last.detail}</strong>
                <label>验收说明<textarea disabled={locked} value={note} onChange={e => setNote(e.target.value)} /></label>
                <button type="button" className="btn primary" disabled={locked || !note.trim()}
                  onClick={() => void submit("close")}>确认验收并关闭故障</button>
              </>}
            </>}
          </>}
        </>}
        {last?.action === "close" && <p role="status">故障已验收关闭</p>}
        <h4>最近检查与处理记录</h4>
        {!last && <p>尚无检查记录</p>}
        <ol className="lifecycle-records">{view.history.map(e => <li key={e.sequence}>
          <strong>{actions[e.action]}{e.healthy === false ? " · 异常" : e.healthy ? " · 正常" : ""}</strong>
          <p>{e.at} · {e.detail}</p>{e.evidenceId && <p>复测证据 · {e.evidenceId}</p>}
        </li>)}</ol>
      </>}
      {mutation.busy && <p role="status">正在处理…</p>}
      {failed && mutation.error && <p role="alert">{errorMessage(mutation.error)}</p>}
      <button className="btn small" type="button" disabled={source.busy || mutation.busy}
        onClick={() => { setAuto(false); setNote(""); reload(); }}>重新读取监控</button>
    </div>
  </Dialog>;
}
