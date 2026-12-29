/** Compact historical receipt list inside existing manuscript/review panels.
 * It is deliberately a history of submissions, not a state for today's draft. */
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AppIcon } from "./icons/AppIcon";
import { listLegacyDraftReceiptHistory } from "../db/legacyDraftReceipts";
import { connectionSignal } from "../db/syncConnection";
import { useDraftReceiptRevision } from "../lib/useDraftReceipt";
import { draftReceiptLabel, draftReceiptDetail, draftReceiptTone, type DraftReceiptUiEvidence } from "../lib/novelDraftReceiptUi";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

const PAGE_SIZE = 5;
function dateLabel(value: number) {
  return Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime())
    ? new Date(value).toLocaleString() : "时间未核实";
}
type Props = {
  projectId: string; chapterId: string; signal: AbortSignal; destination: string;
  pairingId?: string;
};
interface HistoryPage {
  scope: string; signal: AbortSignal; revision: number; offset: number;
  entries: DraftReceiptUiEvidence[]; nextOffset: number | null; unreadableCount: number;
  unavailable: boolean;
}
export function NovelDraftReceiptHistory({ projectId, chapterId, signal, destination, pairingId }: Props) {
  const { tokens } = useTheme();
  const revision = useDraftReceiptRevision();
  const scope = JSON.stringify([projectId, chapterId, destination, pairingId ?? null]);
  const [visit, setVisit] = useState<{ scope: string; signal: AbortSignal; offset: number; detailId: string | null } | null>(null);
  const [result, setResult] = useState<HistoryPage | null>(null);
  const active = !signal.aborted && signal === connectionSignal();
  const currentVisit = active && visit?.scope === scope && visit.signal === signal ? visit : null;
  const offset = currentVisit?.offset ?? 0;
  const expanded = !!currentVisit;
  useEffect(() => {
    if (!expanded || !active) return;
    let cancelled = false;
    const stillCurrent = () => !cancelled && !signal.aborted && signal === connectionSignal();
    const fallback = { scope, signal, revision, offset, entries: [], nextOffset: null, unreadableCount: 0, unavailable: true };
    const invalidate = () => { cancelled = true; setVisit(previous => previous?.signal === signal ? null : previous); };
    signal.addEventListener("abort", invalidate, { once: true });
    void listLegacyDraftReceiptHistory(projectId, chapterId, signal, PAGE_SIZE, offset).then(page => {
      if (!stillCurrent()) return;
      if (page.status !== "available" || (page.nextOffset !== null &&
          (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset)) ||
          page.entries.some(entry => entry.projectId !== projectId || entry.chapterId !== chapterId ||
            entry.destination !== destination || (pairingId !== undefined && entry.pairingId !== pairingId))) {
        setResult(fallback); return;
      }
      setResult({ scope, signal, revision, offset, entries: page.entries,
        nextOffset: page.nextOffset, unreadableCount: page.unreadableCount, unavailable: false });
    }).catch(() => { if (stillCurrent()) setResult(fallback); });
    return () => { cancelled = true; signal.removeEventListener("abort", invalidate); };
  }, [projectId, chapterId, signal, destination, pairingId, scope, expanded, offset, active, revision]);
  if (!active) return null;
  const page = currentVisit && result?.scope === scope && result.signal === signal &&
    result.offset === offset && result.revision === revision ? result : null;
  function changePage(next: number) {
    if (page && currentVisit && !page.unavailable) setVisit(previous => previous === currentVisit
      ? { ...currentVisit, offset: next, detailId: null } : previous);
  }
  const button = (title: string, label: string, onPress: () => void, disabled = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      disabled={disabled} accessibilityState={{ disabled }} style={styles.control}>
      <Text style={[styles.action, { color: disabled ? tokens.faint : tokens.accentText }]}>{title}</Text>
    </Pressable>
  );
  return <View style={styles.block}>
    <Pressable accessibilityRole="button" accessibilityLabel="原提交回执历史" accessibilityState={{ expanded }}
      onPress={() => setVisit(previous => previous === currentVisit && currentVisit ? null : { scope, signal, offset: 0, detailId: null })}
      style={styles.header}>
      <Text style={[styles.title, { color: tokens.text }]}>原提交回执历史</Text>
      <AppIcon name={expanded ? "chevronDown" : "chevronRight"} size={16} color={tokens.muted} />
    </Pressable>
    {expanded ? <View style={styles.body}>
      <Text style={[styles.hint, { color: tokens.muted }]}>仅当前配对代次的原提交。处理稿件不等于解决审校意见，也不修改本机草稿。</Text>
      {!page ? <Text style={[styles.hint, { color: tokens.muted }]}>正在核验历史回执…</Text> : page.unavailable ?
        <Text accessibilityRole="alert" style={[styles.hint, { color: tokens.warn }]}>当前来源的历史回执暂不可核验。</Text> : <>
          {page.unreadableCount > 0 ? <Text accessibilityRole="alert" style={[styles.hint, { color: tokens.warn }]}>
            本页 {page.unreadableCount} 条历史记录无法核验，未显示为事实。
          </Text> : null}
          {page.entries.length === 0 ? <Text style={[styles.hint, { color: tokens.muted }]}>本页暂无可核验回执。</Text> : null}
          {page.entries.map(entry => {
            const detail = currentVisit?.detailId === entry.opId;
            const label = draftReceiptLabel({ state: "ready", evidence: entry });
            const tone = draftReceiptTone({ state: "ready", evidence: entry });
            return <View key={entry.opId} style={[styles.row, { borderColor: tokens.cardBorder, backgroundColor: tokens.card }]}>
              <Pressable accessibilityRole="button" accessibilityLabel={"查看原提交回执：" + entry.opId}
                accessibilityState={{ expanded: detail }} onPress={() => setVisit(previous => previous === currentVisit && currentVisit
                  ? { ...currentVisit, detailId: detail ? null : entry.opId } : previous)} style={styles.rowHead}>
                <View style={styles.grow}>
                  <Text style={[styles.title, { color: tokens[tone === "info" ? "accentText" : tone] }]}>{label}</Text>
                  <Text style={[styles.hint, { color: tokens.muted }]}>{dateLabel(entry.sentAt)} · {entry.opId.slice(0, 12)}…</Text>
                </View>
                <AppIcon name={detail ? "chevronDown" : "chevronRight"} size={16} color={tokens.faint} />
              </Pressable>
              {detail ? <View style={styles.body}>
                <Text style={[styles.hint, { color: tokens.textSoft }]}>{draftReceiptDetail({ state: "ready", evidence: entry })}</Text>
                <Text selectable style={[styles.hint, { color: tokens.muted }]}>提交 ID：{entry.opId}</Text>
                <Text selectable style={[styles.hint, { color: tokens.muted }]}>载荷指纹：{entry.payloadHash}</Text>
                <Text selectable style={[styles.hint, { color: tokens.muted }]}>原提交时间：{dateLabel(entry.sentAt)}（{entry.sentAt}）</Text>
                <Text selectable style={[styles.hint, { color: tokens.muted }]}>原草稿保存：{dateLabel(entry.draftSavedAt)}（{entry.draftSavedAt}）</Text>
                <Text selectable style={[styles.hint, { color: tokens.muted }]}>来源：{entry.destination}</Text>
                <Text selectable style={[styles.hint, { color: tokens.muted }]}>配对代次：{entry.pairingId}</Text>
                {entry.remote ? <Text style={[styles.hint, { color: tokens.muted }]}>最近核验时间：{dateLabel(entry.remote.verifiedAt)}</Text> : null}
                {entry.remote?.resolvedAt != null ?
                  <Text style={[styles.hint, { color: tokens.muted }]}>电脑处理时间：{dateLabel(entry.remote.resolvedAt)}</Text> : null}
              </View> : null}
            </View>;
          })}
          <View style={styles.pagination}>
            {button("上一页", "回执历史上一页", () => changePage(Math.max(0, offset - PAGE_SIZE)), offset === 0)}
            <Text style={[styles.hint, { color: tokens.muted }]}>第 {Math.floor(offset / PAGE_SIZE) + 1} 页</Text>
            {button("下一页", "回执历史下一页", () => { if (page.nextOffset !== null) changePage(page.nextOffset); }, page.nextOffset === null)}
          </View>
        </>}
    </View> : null}
  </View>;
}
const styles = StyleSheet.create({
  block: { gap: space.sm, flexShrink: 0 }, header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44 },
  body: { gap: space.sm }, row: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.row, padding: space.sm, gap: space.sm },
  rowHead: { flexDirection: "row", gap: space.sm, alignItems: "center", minHeight: 44 }, grow: { flex: 1, minWidth: 0 },
  title: { fontSize: font.body, fontWeight: "700" }, hint: { fontSize: font.meta, lineHeight: 18 },
  pagination: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  control: { minHeight: 44, paddingHorizontal: space.sm, justifyContent: "center" }, action: { fontSize: font.body, fontWeight: "600" },
});
