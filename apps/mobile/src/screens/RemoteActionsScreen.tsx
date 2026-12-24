// 远程动作（S4.2）：手机让已配对的电脑做事。
//
// 数据来源两层（docs/mobile/21-remote-actions.md）：
// - GET /v1/catalog：只读目录（工作流 / 场景的 id 与展示字段），决定面板里能点什么；
// - POST /v1/actions + GET /v1/actions/{id}：白名单动作，桌面端是唯一权威。
// 本页不缓存目录：进入页面与点「刷新目录」时读取。每次用户点击生成新的幂等键，
// 同一次点击内的重试才复用它，避免连点导致桌面端执行两次。
import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

import { AppBar } from "../components/AppBar";
import { GlassCard } from "../components/GlassCard";
import { PressableScale } from "../components/PressableScale";
import { SettingSection } from "../components/SettingSection";
import { StatusPill } from "../components/StatusPill";
import { useToast } from "../feedback/ToastProvider";
import { loadConnection, readToken, type PairedConnection } from "../db/syncConnection";
import {
  cancelWorkflow,
  describeActionFailure,
  fetchCatalog,
  launchScenario,
  pushClipboard,
  runWorkflow,
} from "../features/actions/service";
import type {
  ActionCatalog,
  ActionRecord,
  CatalogScenario,
  CatalogWorkflow,
} from "../features/actions/types";
import { newIdempotencyKey } from "../features/actions/validate";
import { describeError } from "../lib/errors";
import { useWindowInsets } from "../lib/insets";
import type { Nav } from "../lib/nav";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

// 与 `features/actions/validate.ts` 的 MAX_PUSH_CHARS 对齐；界面只做文案提示，校验由服务层负责。
const MAX_CLIPBOARD_LABEL = "100 000";

interface ItemNote {
  tone: "ok" | "danger";
  text: string;
}

function successSummary(record: ActionRecord): string {
  if (record.status !== "succeeded") return describeActionFailure(record);
  const runId = record.result?.run_id;
  return typeof runId === "string" && runId ? `已启动 · 运行 ${runId.slice(0, 8)}…` : "已完成";
}

export function RemoteActionsScreen({ nav }: { nav: Nav }) {
  const { tokens } = useTheme();
  const insets = useWindowInsets();
  const { showToast } = useToast();

  const [connection, setConnection] = useState<PairedConnection | null>(null);
  const [hasToken, setHasToken] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [catalog, setCatalog] = useState<ActionCatalog | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, ItemNote>>({});
  const [clipboardText, setClipboardText] = useState("");

  const mounted = useRef(true);

  const paired = Boolean(connection && hasToken);
  const target = connection?.serverName ?? "电脑";

  const putNote = useCallback((id: string, note: ItemNote) => {
    if (!mounted.current) return;
    setNotes((prev) => ({ ...prev, [id]: note }));
  }, []);

  const loadCatalog = useCallback(async () => {
    setRefreshing(true);
    try {
      const next = await fetchCatalog();
      if (!mounted.current) return;
      setCatalog(next);
      setCatalogError("");
    } catch (error) {
      if (!mounted.current) return;
      setCatalogError(describeError(error));
    } finally {
      if (mounted.current) {
        setRefreshing(false);
        setLoading(false);
      }
    }
  }, []);

  const bootstrap = useCallback(async () => {
    try {
      const [meta, token] = await Promise.all([
        loadConnection().catch(() => null),
        readToken().catch(() => null),
      ]);
      if (!mounted.current) return;
      setConnection(meta);
      setHasToken(Boolean(token));
      if (meta && token) {
        await loadCatalog();
      } else {
        setLoading(false);
      }
    } catch (error) {
      if (mounted.current) {
        setLoading(false);
        showToast(`读取配对状态失败：${describeError(error)}`, "danger");
      }
    }
  }, [loadCatalog, showToast]);

  useEffect(() => {
    mounted.current = true;
    void bootstrap();
    return () => {
      mounted.current = false;
    };
  }, [bootstrap]);

  const handleRunWorkflow = useCallback(
    async (workflow: CatalogWorkflow) => {
      if (busyKey) return;
      setBusyKey(`wf:${workflow.id}:run`);
      try {
        const record = await runWorkflow(workflow.id, newIdempotencyKey());
        if (record.status === "succeeded") {
          putNote(`wf:${workflow.id}`, { tone: "ok", text: successSummary(record) });
          showToast(`已在「${target}」上启动：${workflow.name}`, "success");
        } else {
          const message = describeActionFailure(record);
          putNote(`wf:${workflow.id}`, { tone: "danger", text: message });
          showToast(`没有执行：${message}`, "danger");
        }
      } catch (error) {
        const message = describeError(error);
        putNote(`wf:${workflow.id}`, { tone: "danger", text: message });
        showToast(`运行失败：${message}`, "danger");
      } finally {
        if (mounted.current) setBusyKey(null);
      }
    },
    [busyKey, putNote, showToast, target],
  );

  const handleCancelWorkflow = useCallback(
    async (workflow: CatalogWorkflow) => {
      if (busyKey) return;
      setBusyKey(`wf:${workflow.id}:cancel`);
      try {
        const record = await cancelWorkflow(workflow.id, newIdempotencyKey());
        if (record.status === "succeeded") {
          putNote(`wf:${workflow.id}`, { tone: "ok", text: "已请求取消运行" });
          showToast(`已请求取消：${workflow.name}`, "success");
        } else {
          const message = describeActionFailure(record);
          putNote(`wf:${workflow.id}`, { tone: "danger", text: message });
          showToast(`取消未生效：${message}`, "danger");
        }
      } catch (error) {
        const message = describeError(error);
        putNote(`wf:${workflow.id}`, { tone: "danger", text: message });
        showToast(`取消失败：${message}`, "danger");
      } finally {
        if (mounted.current) setBusyKey(null);
      }
    },
    [busyKey, putNote, showToast],
  );

  const handleLaunchScenario = useCallback(
    async (scenario: CatalogScenario) => {
      if (busyKey) return;
      setBusyKey(`sc:${scenario.id}`);
      try {
        const record = await launchScenario(scenario.id, newIdempotencyKey());
        if (record.status === "succeeded") {
          putNote(`sc:${scenario.id}`, { tone: "ok", text: "已让电脑进入该场景" });
          showToast(`已在「${target}」上进入场景：${scenario.name}`, "success");
        } else {
          const message = describeActionFailure(record);
          putNote(`sc:${scenario.id}`, { tone: "danger", text: message });
          showToast(`没有执行：${message}`, "danger");
        }
      } catch (error) {
        const message = describeError(error);
        putNote(`sc:${scenario.id}`, { tone: "danger", text: message });
        showToast(`进入场景失败：${message}`, "danger");
      } finally {
        if (mounted.current) setBusyKey(null);
      }
    },
    [busyKey, putNote, showToast, target],
  );

  const handlePushClipboard = useCallback(async () => {
    if (busyKey || clipboardText.length === 0) return;
    setBusyKey("clipboard");
    try {
      const record = await pushClipboard(clipboardText, newIdempotencyKey());
      if (record.status === "succeeded") {
        putNote("clipboard", { tone: "ok", text: "已写入电脑剪贴板" });
        showToast(`已写入「${target}」的剪贴板`, "success");
      } else {
        const message = describeActionFailure(record);
        putNote("clipboard", { tone: "danger", text: message });
        showToast(`没有写入：${message}`, "danger");
      }
    } catch (error) {
      const message = describeError(error);
      putNote("clipboard", { tone: "danger", text: message });
      showToast(`发送失败：${message}`, "danger");
    } finally {
      if (mounted.current) setBusyKey(null);
    }
  }, [busyKey, clipboardText, putNote, showToast, target]);

  const showEmpty = !loading && !refreshing && catalog !== null;

  return (
    <View style={[styles.container, { backgroundColor: tokens.bg }]}>
      <AppBar title="远程动作" onBack={nav.back} />

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xxl }]}
        showsVerticalScrollIndicator={false}
      >
        <GlassCard level="primary" style={styles.statusCard}>
          <View style={styles.statusTop}>
            <View style={styles.statusMain}>
              <Text style={[styles.statusEyebrow, { color: tokens.muted }]}>配对电脑</Text>
              <Text numberOfLines={1} style={[styles.statusTitle, { color: tokens.text }]}>
                {paired ? target : "尚未配对"}
              </Text>
            </View>
            <StatusPill label={paired ? "已连接配置" : "未配对"} tone={paired ? "ok" : "neutral"} />
          </View>

          <Text style={[styles.statusDesc, { color: tokens.textSoft }]}>
            {paired
              ? `让「${target}」运行工作流、进入场景或接收剪贴板文本。动作只走局域网 TLS 通道，桌面端会逐条记入安全审计。`
              : "远程动作需要先在局域网内完成扫码配对；工作流与场景目录来自桌面端。"}
          </Text>

          {!paired && !loading ? (
            <PressableScale
              onPress={() => nav.push("pairing")}
              accessibilityLabel="去配对"
              contentStyle={[styles.primary, { backgroundColor: tokens.accentFill }]}
            >
              <Text style={[styles.primaryText, { color: tokens.onAccent }]}>去配对</Text>
            </PressableScale>
          ) : paired ? (
            <PressableScale
              onPress={() => void loadCatalog()}
              disabled={refreshing || busyKey !== null}
              accessibilityLabel="刷新目录"
              contentStyle={[
                styles.primary,
                { backgroundColor: tokens.accentFill, opacity: refreshing || busyKey !== null ? 0.5 : 1 },
              ]}
            >
              <Text style={[styles.primaryText, { color: tokens.onAccent }]}>
                {refreshing ? "正在读取目录…" : "刷新目录"}
              </Text>
            </PressableScale>
          ) : null}
        </GlassCard>

        {loading ? (
          <Text style={[styles.hint, { color: tokens.muted }]}>正在读取桌面端目录…</Text>
        ) : null}

        {paired && catalogError ? (
          <GlassCard style={styles.errorCard}>
            <Text style={[styles.errorTitle, { color: tokens.danger }]}>读取目录失败</Text>
            <Text style={[styles.statusDesc, { color: tokens.textSoft }]}>{catalogError}</Text>
            <PressableScale
              onPress={() => void loadCatalog()}
              disabled={refreshing}
              accessibilityLabel="重新读取目录"
              contentStyle={[styles.secondaryButton, { backgroundColor: tokens.accentSoft }]}
            >
              <Text style={[styles.secondaryButtonText, { color: tokens.accentText }]}>
                {refreshing ? "正在重试…" : "重新读取"}
              </Text>
            </PressableScale>
          </GlassCard>
        ) : null}

        {paired && catalog ? (
          <>
            <SettingSection icon="workflow" title="工作流">
              {catalog.workflows.length === 0 ? (
                <Text style={[styles.hint, { color: tokens.muted }]}>
                  桌面端还没有工作流。可以先在电脑上创建并启用一个工作流，再回来刷新目录。
                </Text>
              ) : (
                catalog.workflows.map((workflow) => {
                  const runningKey = `wf:${workflow.id}:run`;
                  const cancelKey = `wf:${workflow.id}:cancel`;
                  const note = notes[`wf:${workflow.id}`];
                  const disabled = !workflow.enabled || busyKey !== null;
                  return (
                    <GlassCard key={workflow.id} style={styles.itemCard}>
                      <View style={styles.itemTop}>
                        <View style={styles.itemMain}>
                          <Text numberOfLines={1} style={[styles.itemTitle, { color: tokens.text }]}>
                            {workflow.name}
                          </Text>
                          <Text style={[styles.itemMeta, { color: tokens.muted }]}>
                            {workflow.stepCount} 个步骤{workflow.enabled ? "" : " · 已停用"}
                          </Text>
                        </View>
                        <StatusPill
                          label={workflow.enabled ? "可运行" : "已停用"}
                          tone={workflow.enabled ? "ok" : "neutral"}
                        />
                      </View>
                      {workflow.description ? (
                        <Text style={[styles.itemDesc, { color: tokens.textSoft }]}>
                          {workflow.description}
                        </Text>
                      ) : null}
                      <View style={styles.actionsRow}>
                        <PressableScale
                          onPress={() => void handleRunWorkflow(workflow)}
                          disabled={disabled}
                          accessibilityLabel={`运行工作流 ${workflow.name}`}
                          contentStyle={[
                            styles.actionButton,
                            { backgroundColor: tokens.accentFill, opacity: disabled ? 0.5 : 1 },
                          ]}
                        >
                          <Text style={[styles.actionButtonText, { color: tokens.onAccent }]}>
                            {busyKey === runningKey ? "正在运行…" : "运行"}
                          </Text>
                        </PressableScale>
                        <PressableScale
                          onPress={() => void handleCancelWorkflow(workflow)}
                          disabled={busyKey !== null}
                          accessibilityLabel={`取消运行工作流 ${workflow.name}`}
                          contentStyle={[
                            styles.secondaryButton,
                            { backgroundColor: tokens.dangerSoft, opacity: busyKey !== null ? 0.5 : 1 },
                          ]}
                        >
                          <Text style={[styles.secondaryButtonText, { color: tokens.danger }]}>
                            {busyKey === cancelKey ? "正在取消…" : "取消运行"}
                          </Text>
                        </PressableScale>
                      </View>
                      {note ? (
                        <Text
                          style={[
                            styles.noteText,
                            { color: note.tone === "ok" ? tokens.ok : tokens.danger },
                          ]}
                        >
                          {note.text}
                        </Text>
                      ) : null}
                    </GlassCard>
                  );
                })
              )}
            </SettingSection>

            <SettingSection icon="scene" title="场景">
              {catalog.scenarios.length === 0 ? (
                <Text style={[styles.hint, { color: tokens.muted }]}>
                  桌面端还没有场景。可以先在电脑上创建场景，再回来刷新目录。
                </Text>
              ) : (
                catalog.scenarios.map((scenario) => {
                  const busy = busyKey === `sc:${scenario.id}`;
                  const note = notes[`sc:${scenario.id}`];
                  return (
                    <GlassCard key={scenario.id} style={styles.itemCard}>
                      <View style={styles.itemTop}>
                        <View style={styles.itemMain}>
                          <Text numberOfLines={1} style={[styles.itemTitle, { color: tokens.text }]}>
                            {scenario.name}
                          </Text>
                          <Text style={[styles.itemMeta, { color: tokens.muted }]}>
                            {scenario.appCount} 个应用 · {scenario.urlCount} 个网址 ·{" "}
                            {scenario.folderCount} 个目录
                          </Text>
                        </View>
                        <PressableScale
                          onPress={() => void handleLaunchScenario(scenario)}
                          disabled={busyKey !== null}
                          accessibilityLabel={`进入场景 ${scenario.name}`}
                          contentStyle={[
                            styles.smallButton,
                            { backgroundColor: tokens.accentFill, opacity: busyKey !== null ? 0.5 : 1 },
                          ]}
                        >
                          <Text style={[styles.actionButtonText, { color: tokens.onAccent }]}>
                            {busy ? "正在进入…" : "进入"}
                          </Text>
                        </PressableScale>
                      </View>
                      {note ? (
                        <Text
                          style={[
                            styles.noteText,
                            { color: note.tone === "ok" ? tokens.ok : tokens.danger },
                          ]}
                        >
                          {note.text}
                        </Text>
                      ) : null}
                    </GlassCard>
                  );
                })
              )}
            </SettingSection>
          </>
        ) : null}

        {paired && catalog ? (
          <SettingSection icon="clipboard" title="剪贴板">
            <Text style={[styles.hint, { color: tokens.textSoft }]}>
              把一段文本发送到「{target}」的剪贴板（会覆盖电脑剪贴板当前内容，最多{" "}
              {MAX_CLIPBOARD_LABEL} 字符）。
            </Text>
            <View style={[styles.inputShell, { backgroundColor: tokens.bgAccent }]}>
              <TextInput
                accessibilityLabel="要发送到电脑剪贴板的文本"
                value={clipboardText}
                onChangeText={setClipboardText}
                placeholder="输入要发送到电脑剪贴板的文本…"
                placeholderTextColor={tokens.muted}
                multiline
                textAlignVertical="top"
                // EditText 的默认背景在浅色主题下是一块直角白底，必须显式去掉
                underlineColorAndroid="transparent"
                style={[styles.input, { color: tokens.text }]}
              />
            </View>
            <PressableScale
              onPress={() => void handlePushClipboard()}
              disabled={busyKey !== null || clipboardText.length === 0}
              accessibilityLabel="发送到电脑剪贴板"
              contentStyle={[
                styles.actionButton,
                {
                  backgroundColor: tokens.accentFill,
                  opacity: busyKey !== null || clipboardText.length === 0 ? 0.5 : 1,
                },
              ]}
            >
              <Text style={[styles.actionButtonText, { color: tokens.onAccent }]}>
                {busyKey === "clipboard" ? "正在发送…" : "发送到电脑剪贴板"}
              </Text>
            </PressableScale>
            {notes.clipboard ? (
              <Text
                style={[
                  styles.noteText,
                  { color: notes.clipboard.tone === "ok" ? tokens.ok : tokens.danger },
                ]}
              >
                {notes.clipboard.text}
              </Text>
            ) : null}
          </SettingSection>
        ) : null}

        {showEmpty && catalog && catalog.workflows.length === 0 && catalog.scenarios.length === 0 ? (
          <Text style={[styles.footer, { color: tokens.faint }]}>
            目录为空：先在桌面端创建工作流或场景，或确认桌面端手机接入已开启。
          </Text>
        ) : (
          <Text style={[styles.footer, { color: tokens.faint }]}>
            目录只包含工作流与场景的名称、状态和计数；步骤参数、应用路径与网址不会下发到手机。
          </Text>
        )}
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
  hint: {
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    fontSize: font.meta,
    lineHeight: 19,
  },
  errorCard: {
    padding: space.md,
    gap: space.sm,
  },
  errorTitle: {
    fontSize: font.title,
    fontWeight: "700",
  },
  itemCard: {
    padding: space.md,
    gap: space.sm,
  },
  itemTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
  },
  itemMain: {
    flex: 1,
    gap: 2,
  },
  itemTitle: {
    fontSize: font.title,
    fontWeight: "700",
  },
  itemMeta: {
    fontSize: font.label,
    fontVariant: ["tabular-nums"],
  },
  itemDesc: {
    fontSize: font.meta,
    lineHeight: 18,
  },
  actionsRow: {
    flexDirection: "row",
    gap: space.sm,
  },
  actionButton: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.md,
  },
  actionButtonText: {
    fontSize: font.meta,
    fontWeight: "700",
  },
  secondaryButton: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.md,
  },
  secondaryButtonText: {
    fontSize: font.meta,
    fontWeight: "600",
  },
  smallButton: {
    minHeight: 44,
    minWidth: 72,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.md,
  },
  noteText: {
    fontSize: font.label,
    lineHeight: 17,
    fontWeight: "600",
  },
  inputShell: {
    marginHorizontal: space.md,
    borderRadius: radius.control,
    padding: space.sm,
  },
  input: {
    minHeight: 96,
    fontSize: font.meta,
    lineHeight: 20,
    padding: 0,
  },
  footer: {
    marginTop: space.xs,
    fontSize: font.label,
    lineHeight: 17,
    textAlign: "center",
  },
});