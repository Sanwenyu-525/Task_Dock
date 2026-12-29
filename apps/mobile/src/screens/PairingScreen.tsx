// 配对新设备：应用内扫码（expo-camera）+ 手动地址/配对码，真实调用桌面端 /v1/pair。
//
// 状态机：scan → confirm（仅扫码有指纹可确认）→ pairing → success。
// 布局：扫码态下取景不是滚动页里的一张小卡，而是占满 AppBar 以下的整块区域
// （从屏幕底部往上约 90% 高度），取景窗与扫描线居中，提示与入口收进底部面板；
// 手动输入 / 确认指纹 / 配对成功沿用滚动卡片布局。
// 安全边界：
// - 相机权限：未授权进入扫码态时自动弹系统权限询问弹窗（每次进入扫码只自动问一次，
//   用户拒绝后可点面板按钮继续弹系统询问，不把用户往系统设置赶）；只有系统已标记「不再询问」
//   （canAskAgain=false，系统不再弹授权窗）时，面板主操作改为「手动输入配对码」，
//   「去系统设置」仅作兜底；主动点回扫码分段时用应用自己的 PermissionSheet 说明，不再用原生 Alert；
// - 配对码与令牌不写日志；令牌只进 SecureStore（db/syncConnection）；
// - 扫码成功后立即卸载相机（避免持续取帧），返回扫码时再重新挂载；
// - 失败按桌面端稳定错误码给可操作文案，不把 HTTP 细节糊到用户脸上。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Keyboard,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";

import { AppBar } from "../components/AppBar";
import { Badge } from "../components/Badge";
import { GlassCard } from "../components/GlassCard";
import { AppIcon } from "../components/icons/AppIcon";
import { PermissionSheet } from "../components/PermissionSheet";
import { PressableScale } from "../components/PressableScale";
import { useToast } from "../feedback/ToastProvider";
import { loadConnection, loadOrCreateDeviceUid, saveConnection } from "../db/syncConnection";
import { describeError } from "../lib/errors";
import { useWindowInsets } from "../lib/insets";
import { useKeyboardHeight } from "../lib/keyboard";
import type { Nav } from "../lib/nav";
import {
  normalizeDesktopAddress,
  normalizePairingCode,
  parsePairingUri,
  targetToAddress,
  type PairingTarget,
} from "../lib/sync/pairing";
import { safeLog } from "../lib/safeLog";
import { pairWithDesktop, pairingErrorMessage } from "../lib/sync/pairClient";
import {
  AUTHORIZATION_LABEL,
  CONNECTION_LABEL,
  failureKindFromError,
  hydrateLinkState,
  reportLinkFailure,
  reportLinkPaired,
  useLinkState,
} from "../lib/sync/linkState";
import { consumePendingPairing, subscribePendingPairing } from "../lib/sync/pendingPairing";
import { probeConnectionAfterPairing } from "../lib/sync/postPairProbe";
import { useTheme } from "../theme/ThemeProvider";
import { useReduceMotion } from "../theme/MotionProvider";
import { font, radius, space } from "../theme/tokens";

const STEPS = ["扫描", "确认指纹", "完成"];

function deviceLabel(): string {
  return Platform.OS === "android" ? "Android 手机" : "iPhone";
}

function formatFingerprint(value: string): string {
  if (value.length === 8) return `${value.slice(0, 4)}-${value.slice(4)}`;
  if (value.length === 64) return `${value.slice(0, 12)}…${value.slice(-12)}`;
  return value || "—";
}

/** SPKI 指纹按 8 位分组：手动配对后需要与桌面端逐段核对，截断显示无法核对。 */
function formatSpki(value: string): string {
  const hex = value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) return value || "—";
  return hex.match(/.{1,8}/g)?.join(" ") ?? hex;
}

interface SuccessState {
  serverName: string;
  /** 落库钉住的桌面端证书 SPKI 指纹；空串表示没观察到（不应发生） */
  tlsFingerprint: string;
  /** true = 手动输码首轮首用信任，需要用户带外核对指纹 */
  tofu: boolean;
}

export function PairingScreen({ nav }: { nav: Nav }) {
  const { tokens } = useTheme();
  const insets = useWindowInsets();
  const reduceMotion = useReduceMotion();
  /** 与同步页/文件互传共享：配对成功先改「授权」，再由一次真实 /v1/ping 推进「连接」 */
  const link = useLinkState();
  const [permission, requestPermission] = useCameraPermissions();
  const [manual, setManual] = useState(false);
  /** 相机权限被系统永久关闭时，用户仍主动点「扫描二维码」才弹的应用内兜底弹层 */
  const [cameraHelpOpen, setCameraHelpOpen] = useState(false);
  /** requestPermission 明确返回 canAskAgain=false 时本地兜底，不依赖 hook 状态刷新时序 */
  const [permanentlyDenied, setPermanentlyDenied] = useState(false);
  const [target, setTarget] = useState<PairingTarget | null>(null);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<SuccessState | null>(null);
  const lastInvalidScan = useRef(0);
  /** 0 = 取景框顶部，1 = 底部；在框内上下往返（位移走 native driver）。 */
  const scanProgress = useRef(new Animated.Value(0.5)).current;

  const keyboardHeight = useKeyboardHeight(manual && !target && !success);
  /** 扫码态：AppBar 以下整块区域都是取景（从屏幕底部往上约占 90%）；确认/成功/手动输入走滚动页 */
  const scanning = !success && !target && !manual;
  /** 相机被系统永久关闭（不再询问）：面板主操作改走手动输入，系统设置仅作兜底文字链 */
  const cameraDeniedForever =
    !permission?.granted && (permanentlyDenied || permission?.canAskAgain === false);
  const { width: windowWidth } = useWindowDimensions();
  // 取景窗为居中正方形：窄屏也不超出左右安全边距
  const scanSize = Math.max(196, Math.min(Math.round(windowWidth * 0.66), 264));
  const scanRange = Math.max(40, Math.round(scanSize / 2 - 18));

  // 扫描线只在相机真正取景时往返；减少动态或未授权时停在正中（不消耗帧）。
  useEffect(() => {
    if (reduceMotion || !permission?.granted) {
      scanProgress.stopAnimation();
      scanProgress.setValue(0.5);
      return;
    }
    scanProgress.setValue(0);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(scanProgress, {
          toValue: 1,
          duration: 1600,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(scanProgress, {
          toValue: 0,
          duration: 1600,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [permission?.granted, reduceMotion, scanProgress]);

  const scanTranslateY = useMemo(
    () =>
      scanProgress.interpolate({
        inputRange: [0, 1],
        outputRange: [-scanRange, scanRange],
      }),
    [scanProgress, scanRange],
  );

  const { showToast } = useToast();

  useEffect(() => {
    void hydrateLinkState().catch(() => undefined);
  }, []);

  // 已配对过：预填上次桌面地址，方便换码重配；不覆盖正在输入的内容。
  useEffect(() => {
    let active = true;
    loadConnection()
      .then((connection) => {
        if (!active || !connection) return;
        setAddress((current) => current || `${connection.host}:${connection.port}`);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // 深链（系统相机扫码唤起）：挂载时取走待处理载荷，运行中由订阅者接收。
  useEffect(() => {
    const apply = (next: PairingTarget) => {
      setTarget(next);
      setManual(false);
      setSuccess(null);
      setError(null);
    };
    const pending = consumePendingPairing();
    if (pending) apply(pending);
    const unsubscribe = subscribePendingPairing(apply);
    return unsubscribe;
  }, []);

  const handleBarcode = useCallback(
    ({ data }: { data: string }) => {
      const parsed = parsePairingUri(data);
      if (!parsed) {
        // 相机每帧都可能回传同一无效码：2s 内只提示一次，避免 Toast 风暴。
        const now = Date.now();
        if (now - lastInvalidScan.current > 2000) {
          lastInvalidScan.current = now;
          showToast("这不是 Task Dock 的配对二维码", "danger");
        }
        return;
      }
      Keyboard.dismiss();
      setTarget(parsed);
      setError(null);
    },
    [showToast],
  );

  const runPair = useCallback(async (candidate: PairingTarget) => {
    setBusy(true);
    setError(null);
    try {
      const deviceUid = await loadOrCreateDeviceUid();
      const result = await pairWithDesktop({
        address: targetToAddress(candidate),
        code: candidate.code,
        deviceName: deviceLabel(),
        platform: Platform.OS,
        deviceUid,
        // v2：扫码必有 TLS 指纹（从首个字节起固定）；手动输码为空 = 首用信任，
        // TLS 仍强制，但信任锚在首轮连接后才建立。
        tlsFingerprint: candidate.tlsFingerprint || undefined,
      });
      const addressInfo = targetToAddress(candidate);
      // 手动配对没有预置指纹：采用连接上观察到的指纹（TOFU），落库钉住后续同步。
      const tlsFingerprint = candidate.tlsFingerprint || result.tlsFingerprint || "";
      await saveConnection({
        token: result.token,
        meta: {
          baseUrl: addressInfo.baseUrl,
          host: addressInfo.host,
          port: addressInfo.port,
          serverName: result.serverName || candidate.serverName || addressInfo.host,
          deviceId: result.deviceId,
          platform: Platform.OS,
          instanceId: candidate.instanceId,
          fingerprint: candidate.fingerprint,
          tlsFingerprint,
          pairedAt: result.pairedAt,
        },
      });
      // 取回带 pairingId 的落库连接，供配对成功后的首次连通性探测核对身份。
      const savedConnection = await loadConnection().catch(() => null);
      setSuccess({
        serverName: result.serverName || candidate.serverName || addressInfo.host,
        tlsFingerprint,
        // 扫码路径的指纹来自二维码，属于带外预置；手动路径只能首用信任。
        tofu: !candidate.tlsFingerprint,
      });
      setTarget(null);
      setCode("");
      // 授权=已配对；连接状态先回「未检测」，随后由真实 /v1/ping 探测推进到在线或离线。
      reportLinkPaired();
      if (savedConnection) void probeConnectionAfterPairing(savedConnection);
      // 配对结果采集：只记结果与设备 ID，绝不记配对码。
      safeLog.info("pairing", "配对成功", { deviceId: result.deviceId });
    } catch (reason) {
      setError(pairingErrorMessage(reason));
      // 只有授权/安全类问题才污染全局授权状态；配对码错误、地址错误等只在本页提示。
      const code =
        typeof reason === "object" && reason !== null && "code" in reason
          ? String((reason as { code?: unknown }).code ?? "")
          : "";
      // 失败采集：reason 是稳定错误码（invalid_code / network / ...），不带配对码。
      safeLog.warn("pairing", "配对失败", { reason: code || "unknown" });
      const kind = failureKindFromError(reason);
      if (kind === "auth" || kind === "tls" || code === "network") {
        reportLinkFailure(kind, pairingErrorMessage(reason));
      }
    } finally {
      setBusy(false);
    }
  }, []);

  const submitManual = useCallback(() => {
    const addressInfo = normalizeDesktopAddress(address);
    if (!addressInfo) {
      setError("请输入 IP 或 IP:端口");
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setError("配对码必须是 6 位数字");
      return;
    }
    Keyboard.dismiss();
    void runPair({
      host: addressInfo.host,
      port: addressInfo.port,
      code,
      serverName: "",
      instanceId: "",
      fingerprint: "",
      // 手动输入没有二维码携带的 TLS 指纹：连接仍是 TLS，但首轮按首用信任建立，
      // 配对成功后用连接上观察到的指纹钉住后续同步（见 runPair）。
      tlsFingerprint: "",
      raw: "",
    });
  }, [address, code, runPair]);

  /** 改用不依赖相机的手动输入：扫码权限被系统永久关闭时，这是最方便的第一选择 */
  const goManualInput = useCallback(() => {
    setCameraHelpOpen(false);
    setManual(true);
    setError(null);
  }, []);

  const fallbackToSettings = useCallback(() => {
    setCameraHelpOpen(false);
    void Linking.openSettings();
  }, []);

  // 进入扫码态且还没有相机权限：自动弹出系统权限询问弹窗（每次进入扫码只自动问一次，
  // 用户拒绝后可点面板按钮再次弹系统询问）。系统已标记「不再询问」时不自动弹任何弹窗，
  // 由面板直接给出手动输入主操作 + 去设置兜底文字链。
  const autoAskedCamera = useRef(false);
  useEffect(() => {
    if (!scanning) {
      autoAskedCamera.current = false;
      return;
    }
    if (!permission || permission.granted) return;
    if (autoAskedCamera.current) return;
    autoAskedCamera.current = true;
    if (permission.canAskAgain) {
      void requestPermission()
        .then((result) => {
          if (!result.granted && result.canAskAgain === false) {
            setPermanentlyDenied(true);
            showToast("相机权限已关闭，可改用手动输入", "warn");
          }
        })
        .catch((reason: unknown) => {
          showToast(`相机权限申请失败：${describeError(reason)}`, "danger");
        });
    }
  }, [permission, requestPermission, scanning, showToast]);

  // 授权恢复后清掉本地永久拒绝标记（例如用户去系统设置打开相机后返回）
  useEffect(() => {
    if (permission?.granted) setPermanentlyDenied(false);
  }, [permission?.granted]);

  const askCamera = useCallback(async () => {
    try {
      const result = await requestPermission();
      if (!result.granted) {
        if (result.canAskAgain === false) {
          setPermanentlyDenied(true);
          setCameraHelpOpen(true);
        } else {
          showToast("未授予相机权限，再点一次可重新授权", "warn");
        }
      }
    } catch (reason) {
      showToast(`相机权限申请失败：${describeError(reason)}`, "danger");
    }
  }, [requestPermission, showToast]);

  /** 从手动输入切回扫码：权限已被系统关闭时，用应用内兜底弹层说明原因并给出手动输入主操作 */
  const switchToScan = useCallback(() => {
    setManual(false);
    setError(null);
    if (cameraDeniedForever) setCameraHelpOpen(true);
  }, [cameraDeniedForever]);

  const gotoScan = useCallback(() => {
    setManual(false);
    setTarget(null);
    setError(null);
  }, []);

  const stepIndex = success ? 2 : target ? 1 : 0;

  // 「扫描二维码 / 手动输入」分段：扫码态浮在取景顶部，手动输入态在表单上方，同一份控件复用。
  const segmentControl = (
    <View style={[styles.segment, { backgroundColor: tokens.bgAccent }]}>
      <PressableScale
        onPress={switchToScan}
        accessibilityLabel="扫描二维码"
        accessibilityRole="tab"
        accessibilityState={{ selected: !manual }}
        style={styles.segmentItem}
        contentStyle={[styles.segmentItemInner, !manual && { backgroundColor: tokens.card }]}
      >
        <Text style={[styles.segmentText, { color: !manual ? tokens.text : tokens.muted }]}>
          扫描二维码
        </Text>
      </PressableScale>
      <PressableScale
        onPress={() => {
          setManual(true);
          setError(null);
        }}
        accessibilityLabel="手动输入"
        accessibilityRole="tab"
        accessibilityState={{ selected: manual }}
        style={styles.segmentItem}
        contentStyle={[styles.segmentItemInner, manual && { backgroundColor: tokens.card }]}
      >
        <Text style={[styles.segmentText, { color: manual ? tokens.text : tokens.muted }]}>
          手动输入
        </Text>
      </PressableScale>
    </View>
  );

  return (
    <View style={styles.container}>
      <AppBar
        title="配对新设备"
        badge={
          link.loaded && link.authorization !== "unpaired" ? (
            <Badge
              label={
                link.authorization === "paired"
                  ? "已配对"
                  : link.authorization === "security_error"
                    ? "安全校验异常"
                    : "需重新配对"
              }
              tone={link.authorization === "paired" ? "active" : "unimplemented"}
            />
          ) : (
            <Badge label="局域网" tone="active" />
          )
        }
        onBack={nav.back}
      />

      {scanning ? (
        <View style={[styles.scanStage, { backgroundColor: tokens.ink }]}>
          {permission?.granted ? (
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={handleBarcode}
              accessibilityLabel="二维码扫描取景框"
            />
          ) : null}

          <View style={styles.scanOverlay} pointerEvents="box-none">
            <View style={styles.scanTop}>{segmentControl}</View>

            <View style={styles.scanCenter} pointerEvents="none">
              <View
                style={[
                  styles.scanWindow,
                  { width: scanSize, height: scanSize, borderColor: tokens.inkBorder },
                ]}
              >
                {(["topLeft", "topRight", "bottomLeft", "bottomRight"] as const).map((corner) => (
                  <View key={corner} style={[styles.bracket, styles[corner]]}>
                    <View style={[styles.bracketH, { backgroundColor: tokens.accent }]} />
                    <View style={[styles.bracketV, { backgroundColor: tokens.accent }]} />
                  </View>
                ))}
                {/* 取景窗是恒暗底（ink）或实时相机画面：accentSoft 叠在 ink 上只有约
                    1.1:1（浅色）/ 1.3:1（深色），线稿几乎不可见。改用 accent 后对 ink
                    浅色 3.31:1、深色 8.27:1，满足非文字图形 3:1，也与四角括号同色。 */}
                <Animated.View
                  style={[
                    styles.scanLine,
                    {
                      width: scanSize - 44,
                      backgroundColor: tokens.accent,
                      transform: [{ translateY: scanTranslateY }],
                    },
                  ]}
                />
              </View>
            </View>

            <View
              style={[
                styles.scanPanel,
                {
                  backgroundColor: tokens.card,
                  borderColor: tokens.cardBorder,
                  paddingBottom: space.md + insets.bottom,
                },
              ]}
            >
              {!permission?.granted ? (
                <View style={styles.scanPrompt}>
                  <Text style={[styles.cameraPromptText, { color: tokens.textSoft }]}>
                    {cameraDeniedForever
                      ? "相机权限已被系统关闭，可改用手动输入。"
                      : "允许相机权限后即可扫码。"}
                  </Text>
                  <PressableScale
                    onPress={cameraDeniedForever ? goManualInput : () => void askCamera()}
                    accessibilityLabel={cameraDeniedForever ? "手动输入配对码" : "允许使用相机"}
                    contentStyle={[styles.cameraButton, { backgroundColor: tokens.accentFill }]}
                  >
                    <Text style={[styles.cameraButtonText, { color: tokens.onAccent }]}>
                      {cameraDeniedForever ? "手动输入配对码" : "允许使用相机"}
                    </Text>
                  </PressableScale>
                  {cameraDeniedForever ? (
                    <PressableScale
                      onPress={fallbackToSettings}
                      accessibilityLabel="去系统设置开启相机"
                      contentStyle={styles.cameraSettingsLink}
                    >
                      <Text style={[styles.cameraSettingsText, { color: tokens.muted }]}>
                        去系统设置开启相机
                      </Text>
                    </PressableScale>
                  ) : null}
                </View>
              ) : null}
              <View style={styles.scanMeta}>
                <Text style={[styles.scanHint, { color: tokens.textSoft }]}>
                  将桌面端二维码放入框内
                </Text>
                <Text style={[styles.scanNote, { color: tokens.muted }]}>
                  配对码 120 秒内有效 · 仅限局域网
                </Text>
              </View>
              <PressableScale
                onPress={() => nav.push("hub_pairing")}
                accessibilityLabel="打开 Personal Hub 配对"
                contentStyle={styles.scanHubLink}
              >
                <Text style={[styles.scanHubLinkText, { color: tokens.accentText }]}>
                  Personal Hub 配对
                </Text>
                <AppIcon name="chevronRight" size={14} color={tokens.accentText} />
              </PressableScale>
            </View>
          </View>
        </View>
      ) : (
      <ScrollView
        contentContainerStyle={{ paddingBottom: 40 + keyboardHeight + insets.bottom }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.intro, { color: tokens.textSoft }]}>
          与桌面端连接在同一 Wi-Fi。
        </Text>

        <GlassCard style={styles.steps}>
          <View style={styles.stepsBody}>
            {/* 连接线在两节点之间，不占节点容器宽度；首尾节点贴住轨道两端，中间节点居中。 */}
            <View
              style={[
                styles.stepLine,
                styles.stepLineFirst,
                { backgroundColor: stepIndex >= 1 ? tokens.accent : tokens.separator },
              ]}
            />
            <View
              style={[
                styles.stepLine,
                styles.stepLineSecond,
                { backgroundColor: stepIndex >= 2 ? tokens.accent : tokens.separator },
              ]}
            />
            {STEPS.map((label, index) => {
              const completed = success ? index <= stepIndex : index < stepIndex;
              const current = !success && index === stepIndex;
              return (
                <View
                  key={label}
                  style={[
                    styles.stepCol,
                    index === 0 ? styles.stepColStart : index === 2 ? styles.stepColEnd : null,
                  ]}
                >
                  <View
                    style={[
                      styles.stepDot,
                      {
                        backgroundColor: completed
                          ? tokens.okSoft
                          : current
                            ? tokens.accentFill
                            : tokens.card,
                        borderColor: completed
                          ? tokens.ok
                          : current
                            ? tokens.accentFill
                            : tokens.cardBorder,
                      },
                      current ? styles.stepDotCurrent : null,
                    ]}
                  >
                    {completed ? (
                      <AppIcon name="check" color={tokens.ok} size={13} />
                    ) : (
                      <Text
                        style={[
                          styles.stepIndex,
                          { color: current ? tokens.onAccent : tokens.muted },
                        ]}
                      >
                        {index + 1}
                      </Text>
                    )}
                  </View>
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.stepLabel,
                      {
                        color: current ? tokens.text : completed ? tokens.textSoft : tokens.muted,
                        fontWeight: current ? "700" : completed ? "600" : "400",
                      },
                    ]}
                  >
                    {label}
                  </Text>
                </View>
              );
            })}
          </View>
        </GlassCard>

        {success ? (
          <GlassCard style={styles.successCard}>
            <View style={[styles.successMark, { backgroundColor: tokens.okSoft }]}>
              <AppIcon name="check" color={tokens.ok} size={34} />
            </View>
            <Text style={[styles.successTitle, { color: tokens.text }]}>配对成功</Text>
            <Text style={[styles.successText, { color: tokens.textSoft }]}>
              「{success.serverName}」已配对。
            </Text>
            <View style={[styles.metaRow, { alignItems: "flex-start" }]}>
              <Text style={[styles.metaLabel, { color: tokens.muted }]}>TLS 指纹</Text>
              <Text
                selectable
                style={[styles.metaValue, styles.mono, { color: tokens.text, flex: 1 }]}
              >
                {formatSpki(success.tlsFingerprint)}
              </Text>
            </View>
            {success.tofu ? (
              <Text style={[styles.successWarn, { color: tokens.warn }]}>
                首次连接已固定指纹，请核对一致；不一致请解除配对并改用扫码。
              </Text>
            ) : null}
            <PressableScale
              onPress={nav.back}
              accessibilityLabel="完成配对"
              style={styles.successAction}
              contentStyle={[styles.primary, { backgroundColor: tokens.accentFill }]}
            >
              <Text style={[styles.primaryText, { color: tokens.onAccent }]}>完成</Text>
            </PressableScale>
          </GlassCard>
        ) : target ? (
          <GlassCard style={styles.confirmCard}>
            <Text style={[styles.confirmTitle, { color: tokens.text }]}>确认桌面端</Text>
            <View style={styles.metaRow}>
              <Text style={[styles.metaLabel, { color: tokens.muted }]}>设备</Text>
              <Text numberOfLines={1} style={[styles.metaValue, { color: tokens.text }]}>
                {target.serverName || "未命名桌面端"}
              </Text>
            </View>
            <View style={styles.metaRow}>
              <Text style={[styles.metaLabel, { color: tokens.muted }]}>地址</Text>
              <Text numberOfLines={1} style={[styles.metaValue, { color: tokens.text }]}>
                {target.host}:{target.port}
              </Text>
            </View>
            <View style={styles.metaRow}>
              <Text style={[styles.metaLabel, { color: tokens.muted }]}>配对码</Text>
              <Text style={[styles.metaValue, styles.mono, { color: tokens.text }]}>
                {target.code}
              </Text>
            </View>
            {target.tlsFingerprint ? (
              <View style={styles.metaRow}>
                <Text style={[styles.metaLabel, { color: tokens.muted }]}>TLS 指纹</Text>
                <Text style={[styles.metaValue, styles.mono, { color: tokens.text }]}>
                  {formatFingerprint(target.tlsFingerprint)}
                </Text>
              </View>
            ) : null}
            {target.fingerprint ? (
              <View style={styles.metaRow}>
                <Text style={[styles.metaLabel, { color: tokens.muted }]}>设备指纹</Text>
                <Text style={[styles.metaValue, styles.mono, { color: tokens.text }]}>
                  {formatFingerprint(target.fingerprint)}
                </Text>
              </View>
            ) : null}
            <Text style={[styles.confirmHint, { color: tokens.muted }]}>
              {target.tlsFingerprint
                ? "端到端加密；请核对设备指纹。"
                : "端到端加密；手动输入无法核对指纹，建议扫码。"}
            </Text>
            {error ? (
              <Text accessibilityRole="alert" style={[styles.errorText, { color: tokens.danger }]}>
                {error}
              </Text>
            ) : null}
            <PressableScale
              onPress={() => void runPair(target)}
              disabled={busy}
              accessibilityLabel="确认配对"
              accessibilityState={{ disabled: busy }}
              contentStyle={[
                styles.primary,
                { backgroundColor: busy ? tokens.track : tokens.accentFill },
              ]}
            >
              {busy ? (
                <ActivityIndicator color={tokens.onAccent} />
              ) : (
                <Text style={[styles.primaryText, { color: tokens.onAccent }]}>确认配对</Text>
              )}
            </PressableScale>
            <PressableScale
              onPress={gotoScan}
              disabled={busy}
              accessibilityLabel="重新扫描"
              contentStyle={styles.secondary}
            >
              <Text style={[styles.secondaryText, { color: tokens.accentText }]}>重新扫描</Text>
            </PressableScale>
          </GlassCard>
        ) : (
          <>
            {segmentControl}

            {manual ? (
              <GlassCard style={styles.formCard}>
                <Text style={[styles.formLabel, { color: tokens.text }]}>桌面端地址</Text>
                <TextInput
                  accessibilityLabel="桌面端地址"
                  value={address}
                  onChangeText={setAddress}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="numbers-and-punctuation"
                  placeholder="例如 192.168.1.10:47822"
                  placeholderTextColor={tokens.faint}
                  underlineColorAndroid="transparent"
                  selectTextOnFocus
                  editable={!busy}
                  style={[
                    styles.input,
                    {
                      backgroundColor: tokens.bgAccent,
                      borderColor: tokens.cardBorder,
                      color: tokens.text,
                    },
                  ]}
                />
                <Text style={[styles.formLabel, { color: tokens.text }]}>6 位配对码</Text>
                <TextInput
                  accessibilityLabel="6 位配对码"
                  value={code}
                  onChangeText={(text) => setCode(normalizePairingCode(text))}
                  keyboardType="number-pad"
                  maxLength={6}
                  placeholder="桌面端显示的 6 位码"
                  placeholderTextColor={tokens.faint}
                  underlineColorAndroid="transparent"
                  editable={!busy}
                  style={[
                    styles.input,
                    styles.codeInput,
                    {
                      backgroundColor: tokens.bgAccent,
                      borderColor: tokens.cardBorder,
                      color: tokens.text,
                    },
                  ]}
                />
                {error ? (
                  <Text accessibilityRole="alert" style={[styles.errorText, { color: tokens.danger }]}>
                    {error}
                  </Text>
                ) : null}
                <PressableScale
                  onPress={submitManual}
                  disabled={busy}
                  accessibilityLabel="连接并配对"
                  accessibilityState={{ disabled: busy }}
                  contentStyle={[
                    styles.primary,
                    { backgroundColor: busy ? tokens.track : tokens.accentFill },
                  ]}
                >
                  {busy ? (
                    <ActivityIndicator color={tokens.onAccent} />
                  ) : (
                    <Text style={[styles.primaryText, { color: tokens.onAccent }]}>
                      连接并配对
                    </Text>
                  )}
                </PressableScale>
              </GlassCard>
            ) : null}
          </>
        )}

        {/* 与主操作卡片下方依次放：本机配对状态、Personal Hub 入口、安全说明与桌面端路径 */}
        {link.loaded && link.authorization !== "unpaired" ? (
          <View style={[styles.linkBar, { borderColor: tokens.separator }]}>
            <Text style={[styles.linkText, { color: tokens.textSoft }]}>
              本机当前：授权「{AUTHORIZATION_LABEL[link.authorization]}」· 连接「
              {CONNECTION_LABEL[link.connection]}」
            </Text>
            {link.lastError ? (
              <Text style={[styles.linkText, { color: tokens.warn }]} numberOfLines={3}>
                上次失败：{link.lastError}
              </Text>
            ) : null}
            <Text style={[styles.linkText, { color: tokens.muted }]}>
              电脑离线时无需重新配对。
            </Text>
          </View>
        ) : null}

        {/* Personal Hub 是独立链路（基线 §6.2）：扫码只提交申请，必须由电脑本机批准。
            与上面的局域网同步配对互不影响，不合并状态机。 */}
        <GlassCard style={styles.hubCard} level="primary">
          <Text style={[styles.hubTitle, { color: tokens.text }]}>Personal Hub</Text>
          <Text style={[styles.hubText, { color: tokens.textSoft }]}>
            扫描二维码加入电脑，需在电脑确认。
          </Text>
          <PressableScale
            onPress={() => nav.push("hub_pairing")}
            accessibilityLabel="打开 Personal Hub 配对"
            contentStyle={[styles.hubAction, { backgroundColor: tokens.accentFill }]}
          >
            <Text style={[styles.hubActionText, { color: tokens.onAccent }]}>
              打开 Personal Hub 配对
            </Text>
          </PressableScale>
        </GlassCard>

        <GlassCard style={styles.noteCard}>
          <View style={styles.noteRow}>
            <View style={styles.shield}>
              <View style={[styles.shieldBody, { borderColor: tokens.ok }]} />
              <View style={[styles.shieldTip, { backgroundColor: tokens.ok }]} />
            </View>
            <Text style={[styles.noteText, { color: tokens.textSoft }]}>
              仅限局域网；令牌存于本机，不同步剪贴板与文件路径。
            </Text>
          </View>
        </GlassCard>

        <Text style={[styles.footer, { color: tokens.faint }]}>
          桌面端入口：「手机互传」
        </Text>
      </ScrollView>
      )}

      <PermissionSheet
        visible={cameraHelpOpen}
        title="相机权限已关闭"
        message="系统不再弹出相机授权询问。"
        primaryLabel="手动输入配对码"
        onPrimary={goManualInput}
        fallbackLabel="去系统设置开启相机"
        onFallback={fallbackToSettings}
        onRequestClose={() => setCameraHelpOpen(false)}
        accessibilityLabel="相机权限兜底选项"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  intro: {
    fontSize: font.body,
    lineHeight: 19,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
  },
  linkBar: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    paddingTop: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  linkText: {
    fontSize: font.label,
    lineHeight: 17,
  },
  hubCard: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    padding: space.md,
    gap: space.xs,
  },
  hubTitle: {
    fontSize: font.title,
    fontWeight: "700",
  },
  hubText: {
    fontSize: font.body,
    lineHeight: 19,
  },
  hubAction: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.control,
    marginTop: space.sm,
  },
  hubActionText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  steps: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  // 轨道：中间节点三等分居中，首尾节点贴住轨道两端，文字与圆圈更靠近卡片边缘。
  stepsBody: {
    position: "relative",
    flexDirection: "row",
    alignItems: "flex-start",
    width: "100%",
  },
  stepCol: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    gap: space.xs,
    zIndex: 1,
  },
  stepColStart: {
    alignItems: "flex-start",
  },
  stepColEnd: {
    alignItems: "flex-end",
  },
  stepDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  stepDotCurrent: {
    borderWidth: 2,
  },
  stepIndex: {
    fontSize: font.label,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  stepLabel: {
    fontSize: font.label,
    lineHeight: 16,
    textAlign: "center",
    flexShrink: 1,
  },
  stepLine: {
    position: "absolute",
    top: 11,
    height: 2,
    borderRadius: 1,
    zIndex: 0,
  },
  // 首尾节点圆心距轨道两端 12dp（圆点半径），中间节点圆心在 50%；
  // 连线只画在节点之间，端点各让出 12dp，避免完成态的透明底色把连线透出来。
  stepLineFirst: {
    left: 24,
    right: "50%",
    marginRight: 12,
  },
  stepLineSecond: {
    left: "50%",
    marginLeft: 12,
    right: 24,
  },
  segment: {
    flexDirection: "row",
    marginHorizontal: space.lg,
    marginTop: space.md,
    padding: space.xs,
    borderRadius: radius.control,
    gap: space.xs,
  },
  segmentItem: {
    flex: 1,
  },
  segmentItemInner: {
    minHeight: 44,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  // ── 扫码态：取景占满 AppBar 以下整块区域（从屏幕底部往上约 90% 高度），取景窗居中 ──
  scanStage: { flex: 1, overflow: "hidden" },
  scanOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  },
  scanTop: { alignItems: "stretch" },
  scanCenter: { flex: 1, alignItems: "center", justifyContent: "center" },
  scanWindow: {
    borderRadius: radius.control,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  scanLine: {
    height: 2,
    borderRadius: 1,
  },
  scanPanel: {
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    gap: space.xs,
  },
  scanPrompt: { alignItems: "center", gap: space.sm, paddingBottom: space.xs },
  scanMeta: { minHeight: 54, justifyContent: "center", gap: space.xs },
  scanHint: { fontSize: font.meta, lineHeight: 18, textAlign: "center" },
  scanNote: { fontSize: font.label, lineHeight: 16, textAlign: "center" },
  scanHubLink: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  scanHubLinkText: { fontSize: font.body, fontWeight: "600" },
  bracket: {
    position: "absolute",
    width: 22,
    height: 22,
  },
  topLeft: { left: 0, top: 0 },
  topRight: { right: 0, top: 0, transform: [{ scaleX: -1 }] },
  bottomLeft: { left: 0, bottom: 0, transform: [{ scaleY: -1 }] },
  bottomRight: { right: 0, bottom: 0, transform: [{ scaleX: -1 }, { scaleY: -1 }] },
  bracketH: {
    position: "absolute",
    left: 0,
    top: 0,
    width: 22,
    height: 2.5,
    borderRadius: 2,
  },
  bracketV: {
    position: "absolute",
    left: 0,
    top: 0,
    width: 2.5,
    height: 22,
    borderRadius: 2,
  },
  cameraPromptText: {
    fontSize: font.meta,
    lineHeight: 18,
    textAlign: "center",
  },
  cameraButton: {
    minHeight: 44,
    paddingHorizontal: space.lg,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  cameraButtonText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  cameraSettingsLink: {
    minHeight: 44,
    paddingHorizontal: space.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  cameraSettingsText: {
    fontSize: font.meta,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  formCard: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    padding: space.md,
    gap: space.sm,
  },
  formLabel: {
    fontSize: font.body,
    fontWeight: "600",
    marginTop: space.xs,
  },
  input: {
    minHeight: 44,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    fontSize: font.body,
  },
  codeInput: {
    fontSize: font.title + 4,
    letterSpacing: 6,
    fontVariant: ["tabular-nums"],
  },
  errorText: {
    fontSize: font.meta,
    lineHeight: 18,
    paddingTop: space.xs,
  },
  confirmCard: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    padding: space.md,
    gap: space.sm,
  },
  confirmTitle: {
    fontSize: font.title,
    fontWeight: "700",
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    minHeight: 26,
  },
  metaLabel: {
    fontSize: font.body,
  },
  metaValue: {
    flexShrink: 1,
    textAlign: "right",
    fontSize: font.body,
    fontWeight: "600",
  },
  mono: {
    fontVariant: ["tabular-nums"],
    letterSpacing: 1,
  },
  confirmHint: {
    fontSize: font.meta,
    lineHeight: 18,
    paddingTop: space.xs,
  },
  primary: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.control,
    marginTop: space.sm,
  },
  primaryText: {
    fontSize: font.title,
    fontWeight: "600",
  },
  secondary: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryText: {
    fontSize: font.body,
    fontWeight: "600",
  },
  successCard: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    padding: space.lg,
    alignItems: "center",
    gap: space.sm,
  },
  successMark: {
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: "center",
    justifyContent: "center",
  },
  successTitle: {
    fontSize: font.title + 2,
    fontWeight: "700",
    marginTop: space.xs,
  },
  successText: {
    fontSize: font.body,
    lineHeight: 19,
    textAlign: "center",
    paddingHorizontal: space.sm,
  },
  /** 首用信任提示：需要用户带外核对指纹，不能当成普通说明文字 */
  successWarn: {
    fontSize: font.meta,
    lineHeight: 17,
    textAlign: "left",
    paddingHorizontal: space.sm,
  },
  /** 成功卡是居中列布局，按钮必须显式拉满，否则两个汉字会被挤成竖排 */
  successAction: {
    alignSelf: "stretch",
    marginTop: space.xs,
  },
  noteCard: {
    marginHorizontal: space.lg,
    marginTop: space.md,
    padding: space.md,
  },
  noteRow: {
    flexDirection: "row",
    gap: space.sm,
  },
  shield: {
    width: 18,
    height: 20,
    alignItems: "center",
    marginTop: 2,
  },
  shieldBody: {
    width: 14,
    height: 15,
    borderWidth: 1.5,
    borderBottomWidth: 0,
    borderTopLeftRadius: 4,
    borderTopRightRadius: 4,
  },
  shieldTip: {
    width: 14,
    height: 3,
    borderBottomLeftRadius: 6,
    borderBottomRightRadius: 6,
  },
  noteText: {
    flex: 1,
    fontSize: font.body,
    lineHeight: 19,
  },
  footer: {
    fontSize: font.label,
    textAlign: "center",
    paddingHorizontal: space.lg,
    paddingTop: space.lg,
  },
});
