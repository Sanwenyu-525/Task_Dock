//! 自 VaultPanel.tsx 原样拆出的子组件：MasterPasswordDialog。

import { useState, FormEvent } from "react";
import { Dialog } from "../../ui";
import { errorMessage } from "../../../lib/errors";
import { vaultApi } from "../../../lib/vault";

export function MasterPasswordDialog({
  open,
  onClose,
  onDone,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
  onError: (message: string) => void;
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (next !== confirm) {
      onError("两次输入的新主密码不一致");
      return;
    }
    setBusy(true);
    try {
      await vaultApi.changeMasterPassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      onDone();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="修改主密码"
      size="sm"
      footer={
        <>
          <button type="submit" form="vault-master-form" className="btn primary" disabled={busy}>
            保存
          </button>
          <button type="button" className="btn ghost" onClick={onClose}>
            取消
          </button>
        </>
      }
    >
      <form id="vault-master-form" className="vault-form" onSubmit={submit}>
        <label className="vault-label">
          当前主密码
          <input
            className="input"
            type="password"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
            autoComplete="current-password"
          />
        </label>
        <label className="vault-label">
          新主密码（8–128 字符）
          <input
            className="input"
            type="password"
            value={next}
            onChange={(event) => setNext(event.target.value)}
            autoComplete="new-password"
          />
        </label>
        <label className="vault-label">
          再次输入新主密码
          <input
            className="input"
            type="password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            autoComplete="new-password"
          />
        </label>
      </form>
    </Dialog>
  );
}
