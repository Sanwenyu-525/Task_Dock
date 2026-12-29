// 配对成功后的首次连通性探测。
//
// 配对请求成功只证明令牌与指纹交换完成，不代表「当前连接」；但刚配对完就停在
// 「未检测」既浪费一次已经确认可达的连接，也和桌面端的在线状态对不上。配对落盘后
// 立即用新令牌发一次真实的 /v1/ping：
// - 成功：链路状态 → 在线，并刷新本机 lastSeenAt（桌面端同时刷新 last_seen_at）；
// - 失败：按既有失败矩阵收敛（offline / timeout / auth / tls），绝不删除配对凭据；
// - 探测期间用户解除或更换配对（连接信号作废）：结果直接丢弃，不污染新状态。
import {
  connectionSignal,
  isConnectionCancelled,
  readToken,
  touchConnection,
  withSyncConnection,
  type PairedConnection,
} from "../../db/syncConnection";

import {
  failureKindFromError,
  reportLinkChecking,
  reportLinkFailure,
  reportLinkOnline,
} from "./linkState";
import { pairingErrorMessage, pingDesktop } from "./pairClient";
import { normalizeTlsFingerprint } from "./pairing";

export interface PostPairProbeResult {
  /** 本次探测是否确认在线 */
  online: boolean;
  /** 失败时的可读原因；不弹 Toast，交给链路状态栏展示 */
  message?: string;
}

/** 对刚保存的连接做一次单次连通性探测并上报链路状态。不抛错。 */
export async function probeConnectionAfterPairing(
  connection: PairedConnection,
): Promise<PostPairProbeResult> {
  const signal = connectionSignal();
  try {
    // 只在本机读写期间核对连接身份；网络等待时允许用户解除或更换配对。
    const token = await withSyncConnection(signal, connection, readToken);
    if (signal.aborted) return { online: false };
    if (!token) {
      const message = "本机令牌缺失或已损坏，请重新配对";
      reportLinkFailure("auth", message);
      return { online: false, message };
    }
    // 缺少已钉住的指纹时禁止发送令牌（与同步、文件互传、连接测试同一 fail-closed 规则）。
    const pin = normalizeTlsFingerprint(connection.tlsFingerprint);
    if (!pin) {
      const message = "缺少桌面端 TLS 指纹，请重新扫码配对";
      reportLinkFailure("tls", message);
      return { online: false, message };
    }
    reportLinkChecking();
    await pingDesktop({
      address: { host: connection.host, port: connection.port, baseUrl: connection.baseUrl },
      token,
      tlsFingerprint: pin,
    });
    if (signal.aborted) return { online: false };
    const now = new Date().toISOString();
    await touchConnection(now, connection, signal);
    if (signal.aborted) return { online: false };
    reportLinkOnline(now);
    return { online: true };
  } catch (error) {
    if (signal.aborted || isConnectionCancelled(error)) return { online: false };
    const message = pairingErrorMessage(error);
    reportLinkFailure(failureKindFromError(error), message);
    return { online: false, message };
  }
}