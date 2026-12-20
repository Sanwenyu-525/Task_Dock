//! 自 VaultPanel.tsx 原样拆出的子组件：BackupTab。

import { useState } from "react";
import { Upload, Download } from "lucide-react";
import { errorMessage } from "../../../lib/errors";
import { vaultApi } from "../../../lib/vault";
import { formatDate } from "./shared";

export function BackupTab({
  onNotice,
  onError,
  onImported,
}: {
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onImported: () => void;
}) {
  const [path, setPath] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [inspectPath, setInspectPath] = useState("");
  const [inspectResult, setInspectResult] = useState<string | null>(null);
  const [importPath, setImportPath] = useState("");
  const [importPassphrase, setImportPassphrase] = useState("");
  const [newMaster, setNewMaster] = useState("");
  const [busy, setBusy] = useState(false);

  async function exportBackup() {
    setBusy(true);
    try {
      const summary = await vaultApi.exportBackup(path, passphrase, true, overwrite);
      onNotice(`已导出 ${summary.recordCount} 条记录（${Math.round(summary.size / 1024)} KB）`);
      setPassphrase("");
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function inspect() {
    try {
      const info = await vaultApi.inspectBackup(inspectPath);
      setInspectResult(
        `版本 ${info.version} · ${info.recordCount} 条 · ${formatDate(info.createdAt)} · ${info.mode}`,
      );
    } catch (e) {
      onError(errorMessage(e));
    }
  }

  async function importBackup() {
    setBusy(true);
    try {
      const result = await vaultApi.importBackup(importPath, importPassphrase, newMaster);
      onNotice(`已导入 ${result.imported} 条记录`);
      onImported();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="vault-form">
      <h3>导出加密备份</h3>
      <p className="vault-footnote">
        备份载荷整体加密，文件头只暴露时间、条数与来源 ID。默认不提供明文导出。
      </p>
      <label className="vault-label">
        保存路径（绝对路径，建议放在非备份保留目录）
        <input className="input" value={path} onChange={(event) => setPath(event.target.value)} placeholder="D:\\Backups\\taskdock-vault-2026.tdvault" />
      </label>
      <label className="vault-label">
        备份口令（10–128 字符，独立于主密码）
        <input
          className="input"
          type="password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
        />
      </label>
      <label className="vault-check">
        <input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />
        允许覆盖同名文件
      </label>
      <button type="button" className="btn primary" disabled={busy || !path || !passphrase} onClick={() => void exportBackup()}>
        <Download size={14} /> 导出
      </button>

      <h3>检查备份</h3>
      <div className="vault-inline">
        <input className="input" value={inspectPath} onChange={(event) => setInspectPath(event.target.value)} placeholder="选择 .tdvault 路径" />
        <button type="button" className="btn" onClick={() => void inspect()} disabled={!inspectPath}>
          只读检查
        </button>
      </div>
      {inspectResult ? <p className="vault-muted">{inspectResult}</p> : null}

      <h3>导入到新保险箱</h3>
      <p className="vault-footnote">
        P1 导入只在<strong>尚未创建保险箱</strong>时可用；导入会建立新库并重新生成主密码/恢复密钥信封。
      </p>
      <label className="vault-label">
        备份文件
        <input className="input" value={importPath} onChange={(event) => setImportPath(event.target.value)} />
      </label>
      <label className="vault-label">
        备份口令
        <input className="input" type="password" value={importPassphrase} onChange={(event) => setImportPassphrase(event.target.value)} />
      </label>
      <label className="vault-label">
        新主密码
        <input className="input" type="password" value={newMaster} onChange={(event) => setNewMaster(event.target.value)} />
      </label>
      <button
        type="button"
        className="btn"
        disabled={busy || !importPath || !importPassphrase || !newMaster}
        onClick={() => void importBackup()}
      >
        <Upload size={14} /> 导入
      </button>
    </div>
  );
}
