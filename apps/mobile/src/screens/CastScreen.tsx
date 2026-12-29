// 手机投屏（3A：MJPEG 推流）与远程控制（3B：受控会话）入口。
//
// 页面只负责：告诉用户「投到哪台电脑」、控制开始/停止、展示真实状态与授权门禁。
// 画面采集、TLS 推流、v2 控制帧读取与输入注入全在原生模块，本页不持有画面或输入数据。
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, ScrollView, StyleSheet, Text, View } from "react-native";

import { AppBar } from "../components/AppBar";
import { Badge } from "../components/Badge";
import { GlassCard } from "../components/GlassCard";
import { PressableScale } from "../components/PressableScale";
import { SettingActionRow } from "../components/SettingActionRow";
import { SettingSection } from "../components/SettingSection";
import { StatusPill, type StatusTone } from "../components/StatusPill";
import { useToast } from "../feedback/ToastProvider";
import { loadConnection, readToken, type PairedConnection } from "../db/syncConnection";
import {
  addCastStateListener,
  isCastAvailable,
  readCastStatus,
  startPhoneCast,
  stopPhoneCast,
  type CastStatus,
} from "../features/cast/service";
import {
  describeReadinessBlocker,
  getRemoteControlReadiness,
  openRemoteControlAccessibilitySettings,
  startRemoteControl,
  stopRemoteControl,
} from "../features/control/remoteControl";
import { formatBytes } from "../lib/capture/summary";
import { AppError, describeError } from "../lib/errors";
import { useWindowInsets } from "../lib/insets";
import type { Nav } from "../lib/nav";
import { ensurePermission } from "../notifications/reminders";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";
import {
  addGateStateListener,
  getGateSnapshot,
  type GateSnapshot,
} from "../../modules/local-auth";
import {
  getInputCapability,
  type InputControlCapability,
} from "../../modules/input-control";

const IDLE_STATUS: CastStatus = {
  state: "idle",
  error: null,
  deviceName: "",
  mode: "view",
  controlSessionId: null,
  frames: 0,
  bytes: 0,
  width: 0,
  height: 0,
  fps: 0,
  startedAt: 0,
};

const TERMINAL_STATES = new Set(["SESSION_EXPIRED", "SESSION_REVOKED", "SESSION_FAILED"]);

function pendingGateLabel(gate: GateSnapshot): string {
  switch (gate.state) {
    case "REQUEST_RECEIVED":
    case "IDENTITY_VERIFIED":
    case "LOCAL_AUTH_REQUIRED":
    case "LOCAL_AUTHENTICATING":
      return "等待本机认证…";
    case "LOCAL_AUTH_SUCCESS":
      return "等待系统录屏授权…";
    case "PERMISSION_GRANTED":
    case "SESSION_ESTABLISHING":
      return "正在连接电脑…";
    default:
      return "正在建立受控会话…";
  }
}

function describeGateFailure(code: string): string | null {
  switch (code) {
    case "stopped":
    case "user_cancelled":
      return null;
    case "auth_cancelled":
      return "已取消本机认证，远程控制未建立";
    case "auth_failed":
      return "本机认证失败，远程控制未建立";
    case "auth_timeout":
      return "本机认证超时（60 秒），请重新发起";
    case "unsupported":
      return "当前设备不支持本机认证，无法建立远程控制";
    case "projection_denied":
      return "没有拿到屏幕采集授权，远程控制未建立";
    case "device_locked":
      return "手机已锁屏或息屏，远程控制已结束";
    case "blocked_window":
      return "手机停留在系统认证或敏感页面，远程控制已结束";
    case "accessibility_unavailable":
      return "无障碍服务不可用，远程控制已结束";
    case "injection_failed":
    case "injection_cancelled":
      return "输入注入失败，远程控制已结束";
    case "protocol_violation":
      return "收到不合规的控制指令，远程控制已结束";
    case "idle_timeout":
      return "5 分钟没有操作，远程控制已自动结束";
    case "max_duration":
      return "远程控制已达到 15 分钟上限，已自动结束";
    case "connection_closed":
      return "与电脑的连接已断开，远程控制已结束";
    case "grant_expired":
    case "request_expired":
      return "授权已过期，请重新发起";
    default:
      return `远程控制已结束（${code}）`;
  }
}

function topStateLabel(status: CastStatus, gate: GateSnapshot | null, controlLive: boolean): string {
  if (controlLive) return "电脑正在控制本机";
  if (gate && !TERMINAL_STATES.has(gate.state) && gate.state !== "IDLE" && gate.state !== "SESSION_ACTIVE") {
    return pendingGateLabel(gate);
  }
  switch (status.state) {
    case "starting":
      return "正在连接电脑…";
    case "streaming":
      if (status.mode === "control") return "电脑连接已建立";
      return status.deviceName ? `正在投屏到 ${status.deviceName}` : "正在投屏";
    case "error":
      return status.mode === "control" ? "远程控制已停止" : "投屏已停止";
    default:
      return "未投屏";
  }
}

function stateTone(status: CastStatus, controlLive: boolean, pending: boolean): StatusTone {
  if (controlLive || status.state === "streaming") return "ok";
  if (pending || status.state === "starting") return "warn";
  if (status.state === "error") return "danger";
  return "neutral";
}

export function CastScreen({ nav }: { nav: Nav }) {
  const { tokens } = useTheme();
  const insets = useWindowInsets();
  const { showToast } = useToast();

  const [connection, setConnection] = useState<PairedConnection | null>(null);
  const [hasToken, setHasToken] = useState(false);
  const [status, setStatus] = useState<CastStatus>(IDLE_STATUS);
  const [gate, setGate] = useState<GateSnapshot | null>(null);
  const [inputCapability, setInputCapability] = useState<InputControlCapability | null>(null);
  const [busy, setBusy] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const mounted = useRef(true);

  const refreshConnection = useCallback(async () => {
    try {
      const [meta, token] = await Promise.all([
        loadConnection().catch(() => null),
        readToken().catch(() => null),
      ]);
      if (!mounted.current) return;
      setConnection(meta);
      setHasToken(Boolean(token));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    const next = await readCastStatus();
    if (mounted.current) setStatus(next);
  }, []);

  const refreshControlState = useCallback(async () => {
    const [snap, capability] = await Promise.all([
      getGateSnapshot().catch(() => null),
      getInputCapability().catch(() => null),
    ]);
    if (!mounted.current) return;
    setGate(snap);
    setInputCapability(capability);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refreshConnection();
    void refreshStatus();
    void refreshControlState();
    // 原生层是状态唯一来源：页面只订阅，不自己推断「大概在投屏/受控中」。
    const castSub = addCastStateListener((next) => {
      if (mounted.current) setStatus(next);
    });
    const gateSub = addGateStateListener((snapshot) => {
      if (!mounted.current) return;
      setGate(snapshot);
      if (TERMINAL_STATES.has(snapshot.state)) void refreshStatus();
    });
    const appStateSub = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        void refreshControlState();
        void refreshStatus();
      }
    });
    return () => {
      mounted.current = false;
      castSub.remove();
      gateSub.remove();
      appStateSub.remove();
    };
  }, [refreshConnection, refreshControlState, refreshStatus]);

  const paired = Boolean(connection && hasToken);
  const streaming = status.state === "starting" || status.state === "streaming";
  const available = isCastAvailable();
  const controlLive = (streaming && status.mode === "control") || gate?.state === "SESSION_ACTIVE";
  const controlPending =
    Boolean(gate && gate.state !== "IDLE" && gate.state !== "SESSION_ACTIVE" && !TERMINAL_STATES.has(gate.state));
  const controlSessionActive = controlLive || controlPending;

  const handleStart = useCallback(async () => {
    if (!paired) {
      nav.push("pairing");
      return;
    }
    if (controlSessionActive) {
      showToast("请先断开当前远程控制会话", "warn");
      return;
    }
    setBusy(true);
    try {
      // 投屏通知需要通知权限才可见；拿不到也继续，前台服务本身不受影响。
      await ensurePermission().catch(() => false);
      const next = await startPhoneCast();
      if (!mounted.current) return;
      setStatus(next);
      showToast("已开始投屏，电脑端会出现投屏窗口", "success");
    } catch (error) {
      if (!mounted.current) return;
      await refreshStatus();
      if (error instanceof AppError && error.code === "ERR_CAST_PERMISSION_DENIED") {
        showToast("没有拿到屏幕采集授权，投屏未开始", "warn");
      } else {
        showToast(`投屏没有开始：${describeError(error)}`, "danger");
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [paired, nav, refreshStatus, showToast, controlSessionActive]);

  const handleStop = useCallback(async () => {
    setBusy(true);
    try {
      await stopPhoneCast();
      await Promise.all([refreshStatus(), refreshControlState()]);
      showToast("已停止投屏", "success");
    } catch (error) {
      showToast(`停止失败：${describeError(error)}`, "danger");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [refreshControlState, refreshStatus, showToast]);

  const handleStartControl = useCallback(async () => {
    if (!paired) {
      nav.push("pairing");
      return;
    }
    setControlBusy(true);
    try {
      await ensurePermission().catch(() => false);
      const readiness = await getRemoteControlReadiness();
      if (!readiness.ready) {
        const message = describeReadinessBlocker(readiness) || "远程控制当前不可用";
        showToast(message, readiness.blocker === "accessibility_disabled" ? "warn" : "danger");
        await refreshControlState();
        return;
      }
      const started = await startRemoteControl();
      if (!mounted.current) return;
      setStatus(started.status);
      await refreshControlState();
      showToast("已允许电脑控制本机，可随时在此断开", "success");
    } catch (error) {
      if (!mounted.current) return;
      await Promise.all([refreshStatus(), refreshControlState()]);
      if (error instanceof AppError && error.code === "ERR_CAST_PERMISSION_DENIED") {
        showToast("没有拿到屏幕采集授权，远程控制未开始", "warn");
      } else if (error instanceof AppError && error.code === "ERR_LOCAL_AUTH_CANCELLED") {
        showToast("已取消本机认证，远程控制未开始", "warn");
      } else {
        showToast(`远程控制没有开始：${describeError(error)}`, "danger");
      }
    } finally {
      if (mounted.current) setControlBusy(false);
    }
  }, [paired, nav, refreshControlState, refreshStatus, showToast]);

  const handleStopControl = useCallback(async () => {
    setControlBusy(true);
    try {
      await stopRemoteControl(status.controlSessionId ?? gate?.sessionId ?? undefined);
      await Promise.all([refreshStatus(), refreshControlState()]);
      showToast("已断开远程控制", "success");
    } catch (error) {
      showToast(`断开失败：${describeError(error)}`, "danger");
    } finally {
      if (mounted.current) setControlBusy(false);
    }
  }, [gate?.sessionId, refreshControlState, refreshStatus, showToast, status.controlSessionId]);

  const handleOpenAccessibility = useCallback(async () => {
    const opened = await openRemoteControlAccessibilitySettings();
    if (!opened) {
      showToast("无法打开系统无障碍设置，请手动前往系统设置开启", "warn");
    }
  }, [showToast]);

  const target = connection?.serverName ?? "电脑";
  const resolution =
    status.width > 0 && status.height > 0 ? `${status.width} × ${status.height}` : "—";
  const bitrate = status.startedAt > 0
    ? `${formatBytes(status.bytes)}（本次会话累计）`
    : "—";

  const primaryBusy = busy || controlBusy;
  const primaryStops = streaming || controlLive;
  const primaryControlStop = controlSessionActive;
  const primaryDanger = primaryStops || primaryControlStop;
  const primaryDisabled = primaryBusy || (!primaryStops && !primaryControlStop && !available && paired === false);

  const primaryLabel = primaryBusy
    ? "处理中…"
    : primaryControlStop
      ? "断开远程控制"
      : primaryStops
        ? "停止投屏"
        : paired
          ? "开始投屏"
          : "去配对";

  const controlButtonLabel = primaryBusy ? "处理中…" : "允许电脑控制";
  const controlButtonDisabled =
    primaryBusy || (streaming && !controlLive);

  const accessibilityReady = Boolean(
    inputCapability?.supported && inputCapability.accessibilityEnabled && inputCapability.serviceConnected,
  );
  const accessibilityText =
    inputCapability == null
      ? "检查中…"
      : !inputCapability.supported
        ? "当前设备不支持"
        : accessibilityReady
          ? "已开启并连接"
          : inputCapability.accessibilityEnabled
            ? "已开启，等待系统连接"
            : "未开启";

  const gateFailure =
    !primaryStops && gate && TERMINAL_STATES.has(gate.state) && gate.error
      ? describeGateFailure(gate.error)
      : null;
  const visibleError =
    status.state === "error" && status.error ? status.error : gateFailure;

  return (
    <View style={[styles.container, { backgroundColor: tokens.bg }]}>
      <AppBar title="手机投屏" onBack={nav.back} />

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xxl }]}
        showsVerticalScrollIndicator={false}
      >
        <GlassCard level="primary" style={styles.statusCard}>
          <View style={styles.statusTop}>
            <View style={styles.statusMain}>
              <Text style={[styles.statusEyebrow, { color: tokens.muted }]}>投屏与会话</Text>
              <Text numberOfLines={1} style={[styles.statusTitle, { color: tokens.text }]}>
                {topStateLabel(status, gate, controlLive)}
              </Text>
            </View>
            <StatusPill
              label={
                controlLive
                  ? "受控中"
                  : status.state === "idle"
                    ? controlPending
                      ? "认证中"
                      : "未开始"
                    : status.state === "error"
                      ? "已停止"
                      : "进行中"
              }
              tone={stateTone(status, controlLive, controlPending)}
            />
          </View>

          <Text style={[styles.statusDesc, { color: tokens.textSoft }]}>
            {available
              ? `投到 ${target}。开始投屏仅供查看；「允许电脑控制」需先验证锁屏密码并授权录屏，电脑可发送点击、长按、滑动、滚轮与导航键。`
              : "当前安装包不含投屏模块（iOS 与 Web 不支持），请使用 Android 安装包。"}
          </Text>

          {visibleError ? (
            <Text style={[styles.errorText, { color: tokens.danger }]}>{visibleError}</Text>
          ) : null}

          {!loading && !paired ? (
            <Text style={[styles.statusDesc, { color: tokens.warn }]}>
              还没有配对的电脑：投屏与远程控制都需要先完成扫码配对，端口与证书都来自配对信息。
            </Text>
          ) : null}

          <PressableScale
            onPress={() => void (controlSessionActive ? handleStopControl() : primaryStops ? handleStop() : handleStart())}
            disabled={primaryDisabled}
            accessibilityLabel={primaryLabel}
            contentStyle={[
              styles.primary,
              {
                backgroundColor: primaryDanger ? tokens.dangerSoft : tokens.accentFill,
                opacity: primaryDisabled ? 0.55 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.primaryText,
                { color: primaryDanger ? tokens.danger : tokens.onAccent },
              ]}
            >
              {primaryLabel}
            </Text>
          </PressableScale>

          {available && !controlSessionActive ? (
            <PressableScale
              onPress={() => void handleStartControl()}
              disabled={controlButtonDisabled}
              accessibilityLabel={controlButtonLabel}
              contentStyle={[
                styles.secondary,
                {
                  borderColor: tokens.cardBorder,
                  backgroundColor: tokens.card,
                  opacity: controlButtonDisabled ? 0.5 : 1,
                },
              ]}
            >
              <Text style={[styles.secondaryText, { color: tokens.text }]}>
                {controlButtonLabel}
              </Text>
            </PressableScale>
          ) : null}
        </GlassCard>

        <SettingSection icon="shield" title="远程控制门禁">
          <SettingActionRow
            label="无障碍输入服务"
            helper="用于注入点击、长按、滑动与返回/Home/最近任务；锁屏或系统认证页会自动拒绝"
            trailing={<Text style={[styles.value, { color: tokens.textSoft }]}>{accessibilityText}</Text>}
          />
          {available && inputCapability?.supported && !accessibilityReady ? (
            <PressableScale
              onPress={() => void (inputCapability.accessibilityEnabled ? refreshControlState() : handleOpenAccessibility())}
              accessibilityLabel={inputCapability.accessibilityEnabled ? "重新检查无障碍连接" : "去开启无障碍服务"}
              contentStyle={[
                styles.secondary,
                { borderColor: tokens.cardBorder, backgroundColor: tokens.card },
              ]}
            >
              <Text style={[styles.secondaryText, { color: tokens.text }]}>
                {inputCapability.accessibilityEnabled ? "重新检查连接" : "去开启无障碍服务"}
              </Text>
            </PressableScale>
          ) : null}
        </SettingSection>

        <SettingSection icon="gauge" title="会话统计">
          <SettingActionRow label="目标设备" helper={connection?.baseUrl ?? "尚未配对"} trailing={<Text style={[styles.value, { color: tokens.textSoft }]}>{target}</Text>} />
          <SettingActionRow label="采集分辨率" helper="长边 ≤ 1280，保证手机侧编码不吃满 CPU" trailing={<Text style={[styles.value, { color: tokens.textSoft }]}>{resolution}</Text>} />
          <SettingActionRow label="平均帧率" helper="目标 5 fps；画面静止时不重复发送" trailing={<Text style={[styles.value, { color: tokens.textSoft }]}>{status.fps > 0 ? `${status.fps.toFixed(1)} fps` : "—"}</Text>} />
          <SettingActionRow label="已发送" helper="本次会话累计帧数与 JPEG 流量" trailing={<Text style={[styles.value, { color: tokens.textSoft }]}>{status.frames > 0 ? `${status.frames} 帧 · ${bitrate}` : bitrate}</Text>} />
        </SettingSection>

        <SettingSection icon="bell" title="会话期间">
          <Text style={[styles.note, { color: tokens.textSoft }]}>
            {controlLive
              ? `电脑正在查看并操作本机，通知栏常驻「手机正被电脑控制」；点通知里的「停止」或本页「断开远程控制」立即结束，锁屏/息屏会自动停止。`
              : `投屏会以「媒体投影」类型的前台服务运行，通知栏常驻一条「正在投屏到 ${target}」，点通知里的「停止」即可结束；退出应用、断开网络或电脑端停止都会立刻停止采集。`}
          </Text>
          <Text style={[styles.note, { color: tokens.muted }]}>
            同时只允许一个投屏或受控会话；本机认证授权只保存在内存、单次使用；不后台保活、不自动重连。
          </Text>
        </SettingSection>

        <View style={styles.metaRow}>
          <Badge label="MJPEG" />
          <Badge label="TLS + 一次性票据" />
          {controlLive ? <Badge label="双门禁 + 递增序号" /> : null}
        </View>

        <Text style={[styles.footer, { color: tokens.faint }]}>
          投屏与受控通道复用配对时的自签证书指纹校验；票据 60 秒内单次有效，不写日志、不入库。
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    gap: space.md,
  },
  statusCard: {
    padding: space.md + 2,
    gap: space.sm,
  },
  statusTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
  },
  statusMain: {
    flex: 1,
    gap: 2,
  },
  statusEyebrow: {
    fontSize: font.label,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  statusTitle: {
    fontSize: font.title,
    fontWeight: "700",
  },
  statusDesc: {
    fontSize: font.meta,
    lineHeight: 18,
  },
  errorText: {
    fontSize: font.meta,
    lineHeight: 18,
    fontWeight: "600",
  },
  primary: {
    minHeight: 48,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryText: {
    fontSize: font.title,
    fontWeight: "700",
  },
  secondary: {
    minHeight: 42,
    borderRadius: radius.control,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.md,
  },
  secondaryText: {
    fontSize: font.meta,
    fontWeight: "600",
  },
  value: {
    fontSize: font.meta,
    fontVariant: ["tabular-nums"],
  },
  note: {
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    fontSize: font.meta,
    lineHeight: 19,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.xs,
    paddingHorizontal: space.xs,
  },
  footer: {
    marginTop: space.xs,
    fontSize: font.label,
    lineHeight: 17,
    textAlign: "center",
  },
});