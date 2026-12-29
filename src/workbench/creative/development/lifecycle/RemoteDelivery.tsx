import { useState } from "react";
import { Dialog } from "../../../../components/ui";
import { errorMessage } from "../../../../lib/errors";
import { executeRemoteDelivery, queryRemoteChannel, type LifecycleRelease } from "../../../../lib/developmentLifecycleDelivery";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";

export function RemoteDelivery({ root, release, writable }: {
  root: string; release: LifecycleRelease; writable: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn small" onClick={() => setOpen(true)}>远端部署</button>
    {open && <RemoteDialog root={root} release={release} writable={writable} close={() => setOpen(false)} />}
  </>;
}

function RemoteDialog({ root, release, writable, close }: {
  root: string; release: LifecycleRelease; writable: boolean; close: () => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const source = useLifecycleResource(JSON.stringify([root, refresh]), () => queryRemoteChannel(root));
  const mutation = useLifecycleMutation();
  const data = source.data;
  const current = data?.current;
  const rollback = current?.active?.releaseId === release.id;
  const target = rollback ? current?.previous : data?.candidate;
  const action = rollback ? target ? "回滚远端版本" : "撤下远端版本" : "部署到共享目录";
  const allowed = writable && (rollback || (target?.releaseId === release.id && !data?.warning));
  function reload() {
    setConfirmed(false);
    setRefresh(v => v + 1);
  }
  async function submit() {
    if (!allowed || !confirmed || !data || mutation.busy || failedAt === refresh) return;
    setConfirmed(false);
    setMessage("");
    const request = { releaseId: release.id, expectedToken: data.token, confirmed, rollback };
    setFailedAt(refresh);
    await mutation.run(request, operationId => executeRemoteDelivery(root, { ...request, operationId }), result => {
      setMessage(result.active ? "远端已切换至 " + result.active.version : "已撤下远端版本");
      reload();
    });
  }
  return <Dialog open title="远端部署" onClose={() => { if (!mutation.busy) close(); }}>
    <div className="lifecycle-form">
      <p>仅切换 Windows 共享目录中的文件清单，不启动程序或重启服务。本机版本独立管理。</p>
      {message && <p role="status">{message}</p>}
      {source.busy && <p role="status">正在核对本机和远端文件…</p>}
      {source.error && <p role="alert">{errorMessage(source.error)}</p>}
      {data && !source.error && !source.busy && <>
        <p className="lifecycle-prose">{data.directory}</p>
        <strong>远端当前版本 · {current?.active?.version ?? "暂无"}</strong>
        {current && <p>第 {current.sequence} 次切换 · {current.switchedAt}</p>}
        {data.warning && <p role="alert">{data.warning}</p>}
        {allowed ? <>
          <p>{target ? "目标版本 · " + target.version : "没有可直接回滚的版本，撤下后将无当前版本。历史文件保留。"}</p>
          <ul className="lifecycle-records">{target?.files.map(file => <li key={file.name}>
            <strong>{file.name}</strong> · {file.bytes} 字节<p className="lifecycle-prose">SHA-256 {file.sha256}</p>
          </li>)}</ul>
          <label><input type="checkbox" checked={confirmed} disabled={mutation.busy || failedAt === refresh}
            onChange={e => setConfirmed(e.target.checked)} />我已核对共享目录、版本和文件，确认{action}</label>
          <button type="button" className="btn primary" disabled={!confirmed || mutation.busy || failedAt === refresh}
            onClick={() => void submit()}>{mutation.busy ? "正在核验并切换…" : "确认" + action}</button>
        </> : <p>{writable ? "请从本机当前版本部署，或从远端当前版本回滚。" : "当前仅可查看。"}</p>}
      </>}
      {mutation.error && failedAt === refresh && <p role="alert">{errorMessage(mutation.error)}</p>}
      <button className="btn small" type="button" disabled={source.busy || mutation.busy} onClick={reload}>重新核对远端状态</button>
    </div>
  </Dialog>;
}
