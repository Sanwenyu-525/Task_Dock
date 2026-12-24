//! 开始菜单底部：账户区 + 电源菜单（锁定 / 睡眠 / 关机 / 重启）。

import type { DesktopShellSystemAction } from "../lib/bridge";
import ShellIcon from "./shellIcons";

const POWER_ACTIONS: Array<{
  action: DesktopShellSystemAction;
  label: string;
  icon: "lock" | "moon" | "power" | "restart";
  danger?: boolean;
}> = [
  { action: "lock", label: "锁定", icon: "lock" },
  { action: "sleep", label: "睡眠", icon: "moon" },
  { action: "shutdown", label: "关机", icon: "power", danger: true },
  { action: "restart", label: "重启", icon: "restart" },
];

interface Props {
  userName: string;
  powerOpen: boolean;
  onTogglePower: () => void;
  onAccount: () => void;
  onRunPower: (action: DesktopShellSystemAction) => void;
}

export default function StartMenuFooter({
  userName,
  powerOpen,
  onTogglePower,
  onAccount,
  onRunPower,
}: Props) {
  return (
    <div className="ds-menu-footer">
      <button
        type="button"
        className="ds-account-btn"
        data-tip={`${userName} · 本地账户`}
        onClick={onAccount}
      >
        <span className="ds-account-avatar"><ShellIcon name="user" size={17} /></span>
        <span className="ds-account-name">{userName}</span>
      </button>
      <div className="ds-menu-footer-right">
        <div className={`ds-power-menu${powerOpen ? " open" : ""}`} role="menu" aria-label="电源选项">
          {POWER_ACTIONS.map((item) => (
            <button
              key={item.action}
              type="button"
              role="menuitem"
              className={`ds-power-item${item.danger ? " danger" : ""}`}
              onClick={() => onRunPower(item.action)}
            >
              <span className="ds-power-item-ic"><ShellIcon name={item.icon} size={16} /></span>
              {item.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="ds-power-btn"
          aria-haspopup="menu"
          aria-expanded={powerOpen}
          aria-label="电源选项"
          onClick={onTogglePower}
        >
          <ShellIcon name="power" />
        </button>
      </div>
    </div>
  );
}