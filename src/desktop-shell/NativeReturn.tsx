//! 原生任务栏临时预览时的返回浮窗：点击返回 Task Dock 三岛任务栏。

import { useState } from "react";
import { desktopShellSetNativePreview } from "../lib/bridge";
import ShellIcon from "./shellIcons";
import { useShellTheme } from "./useShellTheme";

export default function NativeReturn() {
  useShellTheme();
  const [busy, setBusy] = useState(false);

  const goBack = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await desktopShellSetNativePreview(false);
    } catch {
      setBusy(false);
    }
  };

  return (
    <div className="ds-native-return-root">
      <button
        type="button"
        className="ds-native-return-btn"
        disabled={busy}
        onClick={() => void goBack()}
      >
        <ShellIcon name="chevLeft" size={14} />
        <span>返回 Task Dock 任务栏</span>
      </button>
    </div>
  );
}