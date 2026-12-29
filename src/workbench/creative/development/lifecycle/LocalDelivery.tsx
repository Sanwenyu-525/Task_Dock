import { useState } from "react";
import { Dialog } from "../../../../components/ui";
import { errorMessage } from "../../../../lib/errors";
import { executeLocalDelivery, queryLocalChannel, type LifecycleRelease } from "../../../../lib/developmentLifecycleDelivery";
import { useLifecycleMutation, useLifecycleResource } from "./useLifecycleResource";

export function LocalDelivery({ root, release, writable, onChanged }: {
  root: string; release: LifecycleRelease; writable: boolean; onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [openError, setOpenError] = useState("");
  const mutation = useLifecycleMutation();
  const source = useLifecycleResource(JSON.stringify([root, refresh]), () => queryLocalChannel(root), open);
  const channel = source.data;
  const publishing = release.status === "draft";
  const rollback = release.status === "published" && channel?.active?.releaseId === release.id;
  const files = [...new Map(release.items.flatMap(item => {
    const a = item.review?.artifact;
    if (!a) return [];
    const file = { name: a.artifactName, bytes: a.bytes, sha256: a.artifactSha256 };
    return [[JSON.stringify(file), file] as const];
  })).values()];
  const canSubmit = writable && !source.busy && !source.error && channel && confirmed && !mutation.busy
    && (rollback || (publishing && !channel.unavailableReason && files.length > 0));
  const previous = channel?.previous;
  const action = publishing ? "发布到本机" : previous ? "回滚到上一版" : "撤下本机版本";
  function submit() {
    if (!canSubmit || !channel) return;
    const request = { releaseId: release.id, expectedRevision: release.revision, expectedSequence: channel.sequence,
      confirmed, rollback, approval: publishing ? { confirmed: true as const, files } : null };
    void mutation.run(request, operationId => executeLocalDelivery(root, { ...request, operationId }), () => {
      setOpen(false);
      onChanged();
    });
  }
  async function reveal(path: string) {
    try {
      const { openDirInFilesWorkspace } = await import("../../../../services/filesWorkspace/reveal");
      if (openDirInFilesWorkspace(path).ok) setOpen(false);
      else setOpenError("请处理当前页面的切换提示，或复制目录路径后打开。");
    } catch (cause) { setOpenError(errorMessage(cause)); }
  }
  return <>
    <button className="btn small" type="button" disabled={publishing && !writable} onClick={() => {
      setConfirmed(false); setRefresh(v => v + 1); setOpenError(""); setOpen(true);
    }}>{publishing ? "发布到本机" : "本机交付区"}</button>
    {open && <Dialog open title="本机交付区" onClose={() => { if (!mutation.busy) setOpen(false); }} footer={
      (publishing || rollback) && writable ? <button className="btn primary" type="button" disabled={!canSubmit}
        onClick={submit}>{mutation.busy ? "正在核验文件…" : `确认${action}`}</button> : undefined}>
      <div className="lifecycle-form">
        {source.busy && <p role="status">正在读取当前交付版本…</p>}
        {source.error && <p role="alert">{errorMessage(source.error)}</p>}
        {channel && !source.busy && !source.error && <>
          <strong>当前版本 · {channel.active?.version ?? "暂无"}</strong>
          {channel.unavailableReason && <p role="alert">{channel.unavailableReason}</p>}
          {channel.directory && <div><p className="lifecycle-prose">{channel.directory}</p>
            <button className="btn small" type="button" disabled={mutation.busy} onClick={() => void reveal(channel.directory!)}>打开当前交付目录</button></div>}
          {openError && <p role="alert">{openError}</p>}
          {publishing && <p>将版本 {release.version} 的已验收文件复制到新的本机目录，复核通过后切换当前版本。原版本文件保留。</p>}
          {rollback && <p>{previous ? `将撤回 ${release.version}，复核并恢复 ${previous.version} 的交付副本。` : "没有更早的本机版本。撤回后交付区将没有当前版本，原文件仍保留。"}</p>}
          {!publishing && !rollback && <p>该版本当前未启用。请从当前版本的交付区执行回滚。</p>}
          <p className="lifecycle-delivery-hint">只管理本机文件，不运行安装程序，也不改变远端环境。</p>
          <ul className="lifecycle-records">{(publishing ? files : rollback ? previous?.files ?? [] : channel.active?.files ?? []).map(file =>
            <li key={JSON.stringify(file)}><strong>{file.name}</strong> · {file.bytes} 字节<p className="lifecycle-prose">SHA-256 {file.sha256}</p></li>)}</ul>
          {writable && (publishing || rollback) && <label><input type="checkbox" checked={confirmed} disabled={mutation.busy}
            onChange={event => setConfirmed(event.target.checked)} />我已核对版本与文件，确认{action}</label>}
        </>}
        {mutation.error && <p role="alert">{errorMessage(mutation.error)}</p>}
        {(source.error || mutation.error) && <button type="button" className="btn small" disabled={mutation.busy || source.busy}
          onClick={() => { setConfirmed(false); setRefresh(v => v + 1); }}>重新核对本机版本</button>}
      </div>
    </Dialog>}
  </>;
}
