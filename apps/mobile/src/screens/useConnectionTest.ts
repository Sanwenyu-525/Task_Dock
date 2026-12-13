import { useCallback, useState, type RefObject } from "react";

import {
  connectionSignal,
  isConnectionCancelled,
  readToken,
  touchConnection,
  withSyncConnection,
  type PairedConnection,
} from "../db/syncConnection";
import { useToast } from "../feedback/ToastProvider";
import type { ToastPlacement } from "../feedback/toastQueue";
import {
  failureKindFromError,
  reportLinkChecking,
  reportLinkFailure,
  reportLinkOnline,
} from "../lib/sync/linkState";
import { pingDesktop, pairingErrorMessage } from "../lib/sync/pairClient";
import { normalizeTlsFingerprint } from "../lib/sync/pairing";

export function useConnectionTest(
  connection: PairedConnection | null,
  mounted: RefObject<boolean>,
  setHasToken: (hasToken: boolean) => void,
) {
  const { showToast } = useToast();
  const [testingOn, setTestingOn] = useState<AbortSignal | null>(null);
  const testing = testingOn !== null && !testingOn.aborted;

  const testConnection = useCallback(async (placement: ToastPlacement = "top") => {
    if (!connection || testing) return;
    const signal = connectionSignal();
    setTestingOn(signal);
    try {
      // 只在本机读写期间校验配对，等待网络时允许用户解除或更换配对。
      const token = await withSyncConnection(signal, connection, readToken);
      if (!mounted.current || signal.aborted) return;
      if (!token) {
        setHasToken(false);
        showToast("本机令牌缺失或已损坏，请重新配对", "danger", placement);
        return;
      }
      // 缺少已固定的指纹时禁止发送令牌。
      const pin = normalizeTlsFingerprint(connection.tlsFingerprint);
      if (!pin) {
        const message = "缺少桌面端 TLS 指纹，请重新扫码配对";
        reportLinkFailure("tls", message);
        showToast(message, "danger", placement);
        return;
      }
      reportLinkChecking();
      const result = await pingDesktop({
        address: { host: connection.host, port: connection.port, baseUrl: connection.baseUrl },
        token,
        tlsFingerprint: pin,
      });
      if (signal.aborted) return;
      const now = new Date().toISOString();
      await touchConnection(now, connection, signal);
      if (!mounted.current || signal.aborted) return;
      reportLinkOnline(now);
      showToast(`连接正常：${result.serverName || connection.serverName}`, "success", placement);
    } catch (error) {
      if (!mounted.current || signal.aborted || isConnectionCancelled(error)) return;
      const message = pairingErrorMessage(error);
      reportLinkFailure(failureKindFromError(error), message);
      showToast(message, "danger", placement);
    } finally {
      if (mounted.current && !signal.aborted) setTestingOn(null);
    }
  }, [connection, mounted, setHasToken, showToast, testing]);

  return { testing, testConnection };
}
