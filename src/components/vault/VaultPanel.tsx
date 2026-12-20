//! 安全保险箱完整面板（P1）。
//!
//! 安全边界：本文件不接触 DEK/主密码明文；主密码只从输入框直接进 IPC。
//! 锁定事件到达时清空 Store（列表、详情、搜索结果）并回到锁屏。

import { useEffect } from "react";
import Spinner from "../ui/Spinner";
import { useVaultStore } from "../../store/useVaultStore";
import { VaultHome } from "./panel/VaultHome";
import { VaultLockScreen } from "./panel/VaultLockScreen";
import { VaultOnboarding } from "./panel/VaultOnboarding";
import "./vault-ui.css";

export default function VaultPanel() {
  const status = useVaultStore((s) => s.status);
  const refreshAll = useVaultStore((s) => s.refreshAll);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // 锁定/状态事件由 `useVaultStore` 的模块级订阅统一处理（面板卸载后仍然生效：
  // 否则离开页面时锁定，store 里的明文详情不会被清空）。这里只负责首次加载。

  if (!status) {
    return (
      <div className="vault-shell vault-centered">
        <Spinner size={20} />
        <span>正在读取保险箱状态…</span>
      </div>
    );
  }

  if (status.state === "noVault") {
    return <VaultOnboarding startupError={status.startupError} />;
  }

  if (!status.unlocked && status.state !== "recovery") {
    return <VaultLockScreen startupError={status.startupError} />;
  }

  return <VaultHome recoveryMode={status.recoveryMode} />;
}
