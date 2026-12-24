//! 手机互传 · 配对会话内核（全局配对弹层与胶囊内嵌配对视图共用）。
//!
//! 行为约束（与 `MobilePairingDialog` 原有语义一致，搬到这里成为唯一实现）：
//! - 打开后先探测服务；未开启时由调用方展示「一键开启并继续」；
//! - 服务启动有上限（12s），端口占用/未检测到局域网时给出可操作错误；
//! - 成功后每 1s 轮询一次配对状态（单飞）；关闭/成功即停止并取消会话；
//! - 重新生成在原会话上原子覆盖，不先取消避免闪空白；
//! - 关闭时广播变更事件，让设备列表刷新。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  mobileSyncCancelPairing,
  mobileSyncStartPairing,
  mobileSyncStatus,
  type MobileSyncPairedNotice,
  type MobileSyncPairingOffer,
} from "../../lib/bridge";
import { encodeQr, qrToSvgPath } from "../../lib/qr";
import { localizedErrorMessage } from "../../i18n/errors";
import { useLocale } from "../../hooks/useLocale";
import { useSettingsStore } from "../../store/useSettingsStore";
import { notifyMobileSyncChanged } from "../../lib/mobilePairing";

/** 服务从「已开启设置」到真正绑定端口的等待上限（主管任务 1s 轮询 + 失败 5s 重试）。 */
const START_TIMEOUT_MS = 12_000;
const START_POLL_MS = 600;
const PAIR_POLL_MS = 1_000;

export type PairingPhase = "loading" | "disabled" | "starting" | "ready" | "error";

export interface MobilePairingCore {
  phase: PairingPhase;
  offer: MobileSyncPairingOffer | null;
  paired: MobileSyncPairedNotice | null;
  error: string | null;
  busy: boolean;
  regenerating: boolean;
  /** 配对码或「开启并生成」在途（禁用重复点击）。 */
  enableAndPair: () => Promise<void>;
  regenerate: () => void;
  retry: () => void;
  /** 结束本次配对：作废在途响应、重置状态、取消服务端会话并广播变更。 */
  cancel: () => void;
  /** 剩余有效秒数；仅在 offer 存在时有意义。 */
  remaining: number;
  /** 二维码 SVG path（仅 offer 有效且输入可编码时非 null）。 */
  qr: { size: number; path: string } | null;
}

export function useMobilePairingCore(open: boolean): MobilePairingCore {
  const { t } = useLocale();
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);

  const enabled = settings?.mobile_sync_enabled ?? false;
  const settingsReady = settings !== null;

  const [phase, setPhase] = useState<PairingPhase>("loading");
  const [offer, setOffer] = useState<MobileSyncPairingOffer | null>(null);
  const [paired, setPaired] = useState<MobileSyncPairedNotice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** 本地倒计时截止时间（毫秒）：不依赖轮询回包，避免刚打开时把有效二维码误判为过期。 */
  const [deadline, setDeadline] = useState<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());

  /** 会话代次：关闭/重来时让在途的开始请求失效，避免晚到的响应重新打开弹层。 */
  const epoch = useRef(0);
  const pairBusy = useRef(false);

  const cancel = useCallback(() => {
    epoch.current += 1;
    pairBusy.current = false;
    setPhase("loading");
    setOffer(null);
    setPaired(null);
    setError(null);
    setDeadline(null);
    void mobileSyncCancelPairing().catch(() => {
      // 关闭失败由 120s TTL 兜底；不阻塞 UI。
    });
    notifyMobileSyncChanged();
  }, []);

  const enableAndPair = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await update({ mobile_sync_enabled: true });
      // enabled 变化后主 effect 重新探测服务并生成配对码。
    } catch (reason) {
      setError(localizedErrorMessage(reason));
      setPhase("error");
    } finally {
      setBusy(false);
    }
  }, [update]);

  // 重新生成只替换服务端会话（start_pairing 原子覆盖旧会话），不先取消：
  // 取消会让弹层回到 loading 再重建，出现一次可见的空白闪烁。这里原地换码，
  // 旧二维码保持可见到新码返回，随后按新 code 重挂载并播放一次淡入。
  const regenerate = useCallback(() => {
    if (pairBusy.current) return;
    const myEpoch = epoch.current;
    pairBusy.current = true;
    setRegenerating(true);
    setError(null);
    void mobileSyncStartPairing()
      .then((next) => {
        if (epoch.current !== myEpoch) {
          // 会话已结束/重来：作废刚落库的会话，避免留下 120s 空窗。
          void mobileSyncCancelPairing().catch(() => undefined);
          return;
        }
        setOffer(next);
        setDeadline(Date.now() + next.expires_in_secs * 1000);
        setClock(Date.now());
        setPhase("ready");
      })
      .catch((reason) => {
        if (epoch.current === myEpoch) {
          setError(localizedErrorMessage(reason));
          setPhase("error");
        }
      })
      .finally(() => {
        pairBusy.current = false;
        setRegenerating(false);
      });
  }, []);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // 打开（或重试）后：探测服务 → 等待绑定 → 生成一次性配对码。
  useEffect(() => {
    if (!open) return;
    if (!settingsReady) {
      setPhase("loading");
      return;
    }
    const myEpoch = ++epoch.current;
    const stale = () => epoch.current !== myEpoch;
    let timer: number | null = null;

    const fail = (reason: unknown) => {
      if (stale()) return;
      setError(localizedErrorMessage(reason));
      setPhase("error");
    };

    const start = async () => {
      if (pairBusy.current) return;
      pairBusy.current = true;
      try {
        const next = await mobileSyncStartPairing();
        if (stale()) {
          // 会话已关闭或重来：作废刚落库的会话，避免留下 120s 空窗。
          void mobileSyncCancelPairing().catch(() => undefined);
          return;
        }
        setOffer(next);
        setDeadline(Date.now() + next.expires_in_secs * 1000);
        setClock(Date.now());
        setPhase("ready");
      } catch (reason) {
        fail(reason);
      } finally {
        pairBusy.current = false;
      }
    };

    const poll = async (expiresAt: number) => {
      if (stale()) return;
      if (!enabled) {
        setPhase("disabled");
        return;
      }
      try {
        const current = await mobileSyncStatus();
        if (stale()) return;
        if (current.running && current.lan_ip) {
          await start();
          return;
        }
        if (current.error) {
          setError(current.error);
          setPhase("error");
          return;
        }
        if (Date.now() >= expiresAt) {
          setError(t("settings.mobileSync.serviceTimeout"));
          setPhase("error");
          return;
        }
        setPhase("starting");
        timer = window.setTimeout(() => void poll(expiresAt), START_POLL_MS);
      } catch (reason) {
        fail(reason);
      }
    };

    setPhase("loading");
    setOffer(null);
    setPaired(null);
    setError(null);
    setDeadline(null);
    void poll(Date.now() + START_TIMEOUT_MS);

    return () => {
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [open, settingsReady, enabled, attempt, t]);

  // 配对码有效期内轮询配对结果：单飞、1s 间隔、成功/关闭即停止。
  useEffect(() => {
    if (!open || phase !== "ready" || paired) return;
    let cancelled = false;
    let inFlight = false;
    const timer = window.setInterval(() => {
      setClock(Date.now());
      if (inFlight) return;
      inFlight = true;
      mobileSyncStatus()
        .then((next) => {
          if (cancelled) return;
          // 重新生成期间旧会话可能刚好配对成功：以新码为准，不把旧结果当成本次成功。
          if (next.paired_device && !pairBusy.current) {
            setPaired(next.paired_device);
            setError(null);
            notifyMobileSyncChanged();
          }
        })
        .catch((reason) => {
          if (!cancelled) setError(localizedErrorMessage(reason));
        })
        .finally(() => {
          inFlight = false;
        });
    }, PAIR_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, phase, paired]);

  const qr = useMemo(() => {
    if (!offer) return null;
    try {
      const matrix = encodeQr(offer.qr_payload);
      return { size: matrix.size, path: qrToSvgPath(matrix) };
    } catch {
      return null;
    }
  }, [offer]);

  const remaining = deadline ? Math.max(0, Math.ceil((deadline - clock) / 1000)) : 0;

  return {
    phase,
    offer,
    paired,
    error,
    busy,
    regenerating,
    enableAndPair,
    regenerate,
    retry,
    cancel,
    remaining,
    qr,
  };
}