// 手机投屏（3A：MJPEG 推流 → 桌面投屏窗口）。
//
// 页面职责只有三件：告诉用户「投到哪台电脑」、控制开始/停止、如实展示会话统计。
// 真正的采集与推流在前台服务里（modules/cast-stream），本页不持有任何画面数据。
import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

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
import { formatBytes } from "../lib/capture/summary";
import { AppError, describeError } from "../lib/errors";
import { useWindowInsets } from "../lib/insets";
import type { Nav } from "../lib/nav";
import { ensurePermission } from "../notifications/reminders";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

const IDLE_STATUS: CastStatus = {
  state: "idle",
  error: null,
  deviceName: "",
  frames: 0,
  bytes: 0,
  width: 0,
  height: 0,
  fps: 0,
  startedAt: 0,
};

function stateLabel(status: CastStatus): string {
  switch (status.state) {
    case "starting":
      return "正在连接电脑…";
    case "streaming":
      return status.deviceName ? `正在投屏到 ${status.deviceName}` : "正在投屏";
    case "error":
      return "投屏已停止";
    default:
      return "未投屏";
  }
}

function stateTone(status: CastStatus): StatusTone {
  switch (status.state) {
    case "streaming":
      return "ok";
    case "starting":
      return "warn";
    case "error":
      return "danger";
    default:
      return "neutral";
  }
}

export function CastScreen({ nav }: { nav: Nav }) {
  const { tokens } = useTheme();
  const insets = useWindowInsets();
  const { showToast } = useToast();

  const [connection, setConnection] = useState<PairedConnection | null>(null);
  const [hasToken, setHasToken] = useState(false);
  const [status, setStatus] = useState<CastStatus>(IDLE_STATUS);
  const [busy, setBusy] = useState(false);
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

  useEffect(() => {
    mounted.current = true;
    void refreshConnection();
    void refreshStatus();
    // 原生层是状态唯一来源：页面只订阅，不自己推断「大概在投屏」。
    const subscription = addCastStateListener((next) => {
      if (mounted.current) setStatus(next);
    });
    return () => {
      mounted.current = false;
      subscription.remove();
    };
  }, [refreshConnection, refreshStatus]);

  const paired = Boolean(connection && hasToken);
  const streaming = status.state === "starting" || status.state === "streaming";
  const available = isCastAvailable();

  const handleStart = useCallback(async () => {
    if (!paired) {
      nav.push("pairing");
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
  }, [paired, nav, refreshStatus, showToast]);

  const handleStop = useCallback(async () => {
    setBusy(true);
    try {
      await stopPhoneCast();
      await refreshStatus();
      showToast("已停止投屏", "success");
    } catch (error) {
      showToast(`停止失败：${describeError(error)}`, "danger");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [refreshStatus, showToast]);

  const target = connection?.serverName ?? "电脑";
  const resolution =
    status.width > 0 && status.height > 0 ? `${status.width} × ${status.height}` : "—";
  const bitrate = status.startedAt > 0
    ? `${formatBytes(status.bytes)}（本次会话累计）`
    : "—";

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
              <Text style={[styles.statusEyebrow, { color: tokens.muted }]}>投屏会话</Text>
              <Text numberOfLines={1} style={[styles.statusTitle, { color: tokens.text }]}>
                {stateLabel(status)}
              </Text>
            </View>
            <StatusPill label={status.state === "idle" ? "未开始" : status.state === "error" ? "已停止" : "进行中"} tone={stateTone(status)} />
          </View>

          <Text style={[styles.statusDesc, { color: tokens.textSoft }]}>
            {available
              ? `投到 ${target}。开始后电脑端会打开投屏窗口，画面只在本机局域网内传输。`
              : "当前安装包不含投屏模块（iOS 与 Web 不支持），请使用 Android 安装包。"}
          </Text>

          {status.state === "error" && status.error ? (
            <Text style={[styles.errorText, { color: tokens.danger }]}>{status.error}</Text>
          ) : null}

          {!loading && !paired ? (
            <Text style={[styles.statusDesc, { color: tokens.warn }]}>
              还没有配对的电脑：投屏需要先完成扫码配对，投屏端口与证书都来自配对信息。
            </Text>
          ) : null}

          <PressableScale
            onPress={() => void (streaming ? handleStop() : handleStart())}
            disabled={busy || (!available && streaming === false && paired === false)}
            accessibilityLabel={streaming ? "停止投屏" : paired ? "开始投屏" : "去配对"}
            contentStyle={[
              styles.primary,
              {
                backgroundColor: streaming ? tokens.dangerSoft : tokens.accentFill,
                opacity: busy ? 0.6 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.primaryText,
                { color: streaming ? tokens.danger : tokens.onAccent },
              ]}
            >
              {busy
                ? "处理中…"
                : streaming
                  ? "停止投屏"
                  : paired
                    ? "开始投屏"
                    : "去配对"}
            </Text>
          </PressableScale>
        </GlassCard>

        <SettingSection icon="gauge" title="会话统计">
          <SettingActionRow label="目标设备" helper={connection?.baseUrl ?? "尚未配对"} trailing={<Text style={[styles.value, { color: tokens.textSoft }]}>{target}</Text>} />
          <SettingActionRow label="采集分辨率" helper="长边 ≤ 1280，保证手机侧编码不吃满 CPU" trailing={<Text style={[styles.value, { color: tokens.textSoft }]}>{resolution}</Text>} />
          <SettingActionRow label="平均帧率" helper="目标 5 fps；画面静止时不重复发送" trailing={<Text style={[styles.value, { color: tokens.textSoft }]}>{status.fps > 0 ? `${status.fps.toFixed(1)} fps` : "—"}</Text>} />
          <SettingActionRow label="已发送" helper="本次会话累计帧数与 JPEG 流量" trailing={<Text style={[styles.value, { color: tokens.textSoft }]}>{status.frames > 0 ? `${status.frames} 帧 · ${bitrate}` : bitrate}</Text>} />
        </SettingSection>

        <SettingSection icon="bell" title="会话期间">
          <Text style={[styles.note, { color: tokens.textSoft }]}>
            投屏会以「媒体投影」类型的前台服务运行，通知栏常驻一条「正在投屏到 {target}」，
            点通知里的「停止」即可结束；退出应用、断开网络或电脑端停止都会立刻停止采集。
          </Text>
          <Text style={[styles.note, { color: tokens.muted }]}>
            同时只允许一个投屏会话；不后台保活、不自动重连，停止后不会自行恢复。
          </Text>
        </SettingSection>

        <View style={styles.metaRow}>
          <Badge label="MJPEG" />
          <Badge label="TLS + 一次性票据" />
        </View>

        <Text style={[styles.footer, { color: tokens.faint }]}>
          投屏通道复用配对时的自签证书指纹校验；票据 60 秒内单次有效，不写日志、不入库。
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