import { useEffect, useRef, useState } from "react";
import { Dialog, Select } from "../../../components/ui";
import { errorMessage } from "../../../lib/errors";
import { runSnapshotBuild } from "./ipc";
import type { DwsLedgerSnapshot } from "./types";

export function SnapshotBuild({ projectId, snapshots, repositoryForBuild, onRefresh, disabled }: {
  projectId: string; snapshots: DwsLedgerSnapshot[];
  repositoryForBuild: (path: string) => string | null;
  onRefresh: () => void; disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [platform, setPlatform] = useState("desktop");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ error: boolean; text: string } | null>(null);
  const lock = useRef(false);
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const choices = snapshots.flatMap(s => {
    const devProjectId = repositoryForBuild(s.repoRoot);
    if (!devProjectId || !/^snap-\d+$/.test(s.id) || !s.commit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(s.commit)) return [];
    return [{ snapshot: s.id, commit: s.commit, devProjectId, path: s.repoRoot,
      value: JSON.stringify([devProjectId, s.id, s.commit]), label: `${s.repoName} · ${s.id} · ${s.commit.slice(0, 10)}` }];
  });
  const selected = choices.find(c => c.value === key);
  async function start() {
    if (!selected || disabled || lock.current) return;
    lock.current = true;
    setBusy(true);
    setResult(null);
    try {
      const id = await runSnapshotBuild({ projectId, devProjectId: selected.devProjectId, snapshot: selected.snapshot,
        commit: selected.commit, platform });
      if (alive.current) setResult({ error: false, text: `构建 ${id} 已核对。请在构建历史中选择制品并关联测试报告。` });
    } catch (e) {
      if (alive.current) setResult({ error: true, text: errorMessage(e) });
    } finally {
      lock.current = false;
      if (alive.current) { setBusy(false); onRefresh(); }
    }
  }
  return <>
    <button className="d1-btn" data-size="sm" type="button" disabled={disabled && !busy}
      onClick={() => setOpen(true)}>{busy ? "查看构建进度" : "构建快照"}</button>
    {open && <Dialog open title="构建集成快照" onClose={() => setOpen(false)} footer={
      <button className="btn primary" type="button" onClick={start} disabled={busy || !selected || disabled}>
        {busy ? "等待构建结果…" : "核对并启动构建"}</button>}>
      <div className="lifecycle-form">
        <label>集成快照<Select ariaLabel="集成快照" value={key} disabled={busy}
          options={[{ value: "", label: "选择快照" }, ...choices.map(({ value, label }) => ({ value, label }))]}
          onChange={v => { setKey(v); setResult(null); }} /></label>
        <label>构建平台<Select ariaLabel="构建平台" value={platform} disabled={busy} onChange={v => { setPlatform(v); setResult(null); }}
          options={[{value:"desktop",label:"桌面安装包"},{value:"web",label:"Web 前端"},{value:"android",label:"Android 安装包"}]} /></label>
        {!choices.length && <p role="status">请先在主仓库通过集成工具创建带完整提交号的快照，再刷新台账。</p>}
        {selected && <p className="lifecycle-prose">{selected.path}<br />提交 {selected.commit}</p>}
        <p>系统确认后运行该仓库的集成脚本，可能复用相同配置的构建。请只运行可信仓库。</p>
        {platform === "web" && <p>Web 构建输出为目录。本机交付需要经过验收的文件制品。</p>}
        {busy && <p role="status">正在等待系统确认或执行构建。关闭此窗口不会取消构建。</p>}
        {result && <p role={result.error ? "alert" : "status"}>{result.text}</p>}
      </div>
    </Dialog>}
  </>;
}
