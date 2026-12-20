//! 自 VaultPanel.tsx 原样拆出的子组件：RecoverySetupDialog。

import { useState, FormEvent } from "react";
import Spinner from "../../ui/Spinner";
import { Dialog } from "../../ui";
import { errorMessage } from "../../../lib/errors";
import { vaultApi } from "../../../lib/vault";

export function RecoverySetupDialog({
  open,
  onClose,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password !== confirm) {
      setError("两次输入不一致");
      return;
    }
    setBusy(true);
    try {
      await vaultApi.recoverSetPassword(password);
      setPassword("");
      setConfirm("");
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="设置新的主密码" size="sm" dismissOnScrim={false}>
      <form className="vault-form" onSubmit={submit}>
        <p>恢复模式下数据可读但不可写。设置新主密码后会重新封装同一数据密钥，记录无需重写。</p>
        {error ? <div className="vault-error">{error}</div> : null}
        <label className="vault-label">
          新主密码
          <input
            className="input"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
          />
        </label>
        <label className="vault-label">
          再次输入
          <input
            className="input"
            type="password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            autoComplete="new-password"
          />
        </label>
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? <Spinner size={14} /> : null} 设置并继续
        </button>
      </form>
    </Dialog>
  );
}
