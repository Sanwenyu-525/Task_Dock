import { useState, type RefObject } from "react";
import { Alert } from "react-native";

import { isConnectionCancelled, unpairConnection, type PairedConnection } from "../db/syncConnection";
import { useToast } from "../feedback/ToastProvider";
import type { ToastPlacement } from "../feedback/toastQueue";
import { describeError } from "../lib/errors";
import { reportLinkUnpaired } from "../lib/sync/linkState";

/** 设备页和同步页共用确认流程，弹窗只能解除打开时显示的那次配对。 */
export function useUnpairConnection(
  connection: PairedConnection | null,
  mounted: RefObject<boolean>,
  clearLocalState: () => void,
  placement?: ToastPlacement,
) {
  const { showToast } = useToast();
  const [unpairing, setUnpairing] = useState(false);

  async function confirm(expected: PairedConnection) {
    if (!mounted.current) return;
    setUnpairing(true);
    try {
      const result = await unpairConnection(expected);
      if (result.signal.aborted) return;
      // 凭据已删除。即使页面离开或后续清理失败，全局链路也应退出配对态。
      reportLinkUnpaired();
      if (!mounted.current) return;
      clearLocalState();
      if (result.reset) {
        showToast("已解除本机配对", "success", placement);
      } else {
        showToast(`已解除本机配对，但同步状态清理失败：${describeError(result.error)}`, "warn", placement);
      }
    } catch (error) {
      if (mounted.current && !isConnectionCancelled(error)) {
        showToast(`解除配对失败：${describeError(error)}`, "danger", placement);
      }
    } finally {
      if (mounted.current) setUnpairing(false);
    }
  }

  function unpair() {
    if (!connection || unpairing) return;
    Alert.alert(
      "解除配对",
      `将删除本机保存的「${connection.serverName}」令牌。桌面端仍需在左侧导航「手机互传」撤销该设备，否则它会留在桌面端列表里。`,
      [
        { text: "取消", style: "cancel" },
        { text: "解除", style: "destructive", onPress: () => void confirm(connection) },
      ],
    );
  }

  return { unpair, unpairing };
}
