import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { PressableScale } from "../components/PressableScale";
import { SettingActionRow } from "../components/SettingActionRow";
import { migrateConnectionAddress, type PairedConnection } from "../db/syncConnection";
import { isAppError } from "../lib/errors";
import { isLegacyConnection } from "../lib/sync/connectionState";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

function candidateError(error: unknown): string {
  switch (isAppError(error) ? error.code : undefined) {
    case "invalid_address": return "请输入有效的 HTTPS 主机和端口。";
    case "migration_unverified_pair": return "当前配对缺少完整身份，无法安全更新地址。";
    case "candidate_unauthorized": return "新地址未通过原设备授权。";
    case "candidate_identity_mismatch": return "新地址无法核验为当前已配对电脑，请确认地址及桌面端版本。";
    case "tls_pin_mismatch": return "新地址证书与原配对不一致，已拒绝连接。";
    case "tls_handshake": return "新地址安全连接失败。";
    case "request_timeout": return "新地址连接超时。";
    case "cancelled": return "本次地址验证已取消。";
    default: return "无法验证或保存新地址，请检查网络后重试。";
  }
}

/** Explicit endpoint-change form; candidate errors remain local to this view. */
export function ConnectionAddressEditor({ connection, signal, disabled, onUpdated }: {
  connection: PairedConnection;
  signal: AbortSignal;
  disabled: boolean;
  onUpdated: (next: PairedConnection) => Promise<void>;
}) {
  const { tokens } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const missingIdentity = isLegacyConnection(connection) || !/^[A-Za-z0-9]{8,64}$/.test(connection.instanceId);
  const unavailable = disabled || missingIdentity || signal.aborted;

  const close = () => { setExpanded(false); setDraft(""); setError(null); };
  const submit = async () => {
    if (unavailable || running.current || !draft.trim()) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      const updated = await migrateConnectionAddress(connection, draft);
      if (mounted.current) {
        close();
        await onUpdated(updated);
      }
    } catch (error) {
      if (mounted.current && !signal.aborted) setError(`${candidateError(error)} 原连接保持不变。`);
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <View style={styles.form}>
      <SettingActionRow
        label="更新连接地址"
        helper={missingIdentity ? "当前配对缺少完整身份，不能直接更新地址" : "保留配对与待同步数据"}
        disabled={unavailable || busy}
        onPress={() => {
          if (unavailable || busy) return;
          if (expanded) close();
          else { setDraft(connection.baseUrl); setExpanded(true); }
        }}
        accessibilityHint="展开地址编辑，仅验证原配对电脑"
        chevron={!expanded}
      />
      {expanded && !missingIdentity ? (
        <View style={styles.form}>
          <Text style={[styles.hint, { color: tokens.muted }]}>输入新地址，验证为原配对电脑后才会更新。</Text>
          <TextInput
            accessibilityLabel="新的桌面端地址"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy && !unavailable}
            onChangeText={text => { setDraft(text); setError(null); }}
            value={draft}
            placeholder="例如 192.168.1.10:47822"
            placeholderTextColor={tokens.faint}
            underlineColorAndroid="transparent"
            selectTextOnFocus
            maxLength={300}
            style={[styles.input, { backgroundColor: tokens.bgAccent, borderColor: tokens.cardBorder, color: tokens.text }]}
          />
          {error ? <Text accessibilityRole="alert" style={[styles.hint, { color: tokens.danger }]}>{error}</Text> : null}
          <View style={styles.actions}>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel="验证并更新地址"
              accessibilityState={{ disabled: unavailable || busy || !draft.trim() }}
              disabled={unavailable || busy || !draft.trim()}
              onPress={() => void submit()}
              contentStyle={[styles.primary, { backgroundColor: unavailable || busy || !draft.trim() ? tokens.track : tokens.accentFill }]}
            >
              <Text style={[styles.label, { color: tokens.onAccent }]}>{busy ? "正在验证…" : "验证并更新"}</Text>
            </PressableScale>
            <PressableScale accessibilityLabel="取消地址编辑" disabled={busy} onPress={close} contentStyle={styles.secondary}>
              <Text style={[styles.label, { color: tokens.accentText }]}>取消</Text>
            </PressableScale>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: space.sm },
  hint: { fontSize: font.label, lineHeight: 18 },
  input: { minHeight: 44, borderRadius: radius.control, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.md, paddingVertical: space.sm, fontSize: font.body },
  actions: { flexDirection: "row", gap: space.sm, justifyContent: "flex-end" },
  primary: { minHeight: 44, borderRadius: radius.control, alignItems: "center", justifyContent: "center", paddingHorizontal: space.md },
  secondary: { minHeight: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: space.md },
  label: { fontSize: font.body, fontWeight: "600" },
});
