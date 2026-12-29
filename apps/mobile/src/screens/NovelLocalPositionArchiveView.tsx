/** Historical positions are local evidence: opening/reading here never resumes
 * the novel reader, reassigns ownership, or queues a position. */
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { AppIcon } from "../components/icons/AppIcon";
import { connectionSignal } from "../db/syncConnection";
import { listLocalPositionArchive, readLocalPositionArchive, type LocalPositionArchivePage,
  type LocalPositionArchiveDetail, type LocalPositionArchiveEntry, type LocalPositionArchiveSelection } from "../db/novelProgressArchive";
import { writeClipboard } from "../features/tools/shared/nativeTools";
import { formatNovelUpdatedAt } from "../lib/novelFormat";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

const PAGE_SIZE = 20;
type Detail = Extract<LocalPositionArchiveDetail, { status: "ready" }>;
type ArchiveView =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "list"; page: LocalPositionArchivePage; offset: number }
  | { kind: "detail"; detail: Detail; selection: LocalPositionArchiveSelection; offset: number };
interface Lease { signal: AbortSignal; busy: boolean; dispose: () => void }

function sourceLabel(entry: LocalPositionArchiveEntry, complete = false) {
  if (!entry.destination) return "历史来源未知";
  const [instance, device, fingerprint] = JSON.parse(entry.destination) as [string, string, string];
  return "实例 " + (instance || "（未记录）") + " · 设备 " + device + " · 指纹 " + (complete ? fingerprint : fingerprint.slice(0, 12) + "…");
}
function visibilityLabel(entry: LocalPositionArchiveEntry) {
  switch (entry.visibility) {
    case "unknown-origin": return "未核实来源，不关联当前目录";
    case "other-or-unverified": return "非当前已核实来源";
    case "not-active": return "原章节非活动目录（只读）";
    case "active-chapter": return "同源当前章节可见（不是恢复位置）";
  }
}
const slotLabel = (entry: LocalPositionArchiveEntry) => entry.slot === "recent-local" ? "本机最近" : "本机保留";
const modeLabel = (mode: LocalPositionArchiveEntry["mode"]) => mode === "read" ? "阅读" : mode === "edit" ? "编辑" : "模式未知";
const entryKey = (entry: LocalPositionArchiveEntry) => JSON.stringify([entry.slot, entry.destination, entry.projectId, entry.versionToken]);
const matches = (actual: Detail, selection: LocalPositionArchiveSelection) => actual.entry.slot === selection.slot &&
  actual.entry.destination === selection.destination && actual.entry.projectId === selection.projectId &&
  actual.entry.versionToken === selection.versionToken;

export function NovelLocalPositionArchiveView({ isActive }: { isActive: () => boolean }) {
  const { tokens } = useTheme();
  const [view, setView] = useState<ArchiveView>({ kind: "loading" });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [copying, setCopying] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const leaseRef = useRef<Lease | null>(null);
  const dispose = useCallback(() => {
    const old = leaseRef.current;
    leaseRef.current = null;
    old?.dispose();
  }, []);
  const current = useCallback((lease: Lease) => isActive() && leaseRef.current === lease &&
    lease.signal === connectionSignal() && !lease.signal.aborted, [isActive]);
  const fail = useCallback((lease: Lease, message: string) => {
    if (!current(lease)) return;
    dispose(); setView({ kind: "error", message }); setNotice(null); setCopying(false);
  }, [current, dispose]);
  const begin = useCallback((signal: AbortSignal) => {
    if (!isActive() || signal !== connectionSignal() || signal.aborted) return null;
    dispose();
    const lease: Lease = { signal, busy: true, dispose: () => undefined };
    const abort = () => {
      if (!isActive() || leaseRef.current !== lease) return;
      dispose(); setView({ kind: "error", message: "配对已变化，请重新读取历史位置。" });
      setNotice(null); setCopying(false);
    };
    lease.dispose = () => signal.removeEventListener("abort", abort);
    leaseRef.current = lease;
    signal.addEventListener("abort", abort, { once: true });
    if (signal !== connectionSignal() || signal.aborted) { abort(); return null; }
    setView({ kind: "loading" }); setNotice(null); setCopying(false);
    return lease;
  }, [dispose, isActive]);
  const loadPage = useCallback(async (offset = 0) => {
    if (leaseRef.current?.busy) return;
    const signal = connectionSignal(), lease = begin(signal);
    if (!lease) return;
    try {
      const page = await listLocalPositionArchive(PAGE_SIZE, offset);
      if (!current(lease)) return;
      if (page.sourceSignal !== signal) { fail(lease, "历史位置来源已变化，请重新读取。"); return; }
      lease.busy = false; setView({ kind: "list", page, offset });
    } catch { fail(lease, "历史位置读取失败，原记录仍保留。"); }
  }, [begin, current, fail]);
  useEffect(() => { void loadPage(); return dispose; }, [loadPage, dispose]);

  async function openEntry(entry: LocalPositionArchiveEntry) {
    const old = leaseRef.current;
    if (view.kind !== "list" || viewRef.current !== view || !view.page.entries.includes(entry) ||
        !old || !current(old) || old.busy || old.signal !== view.page.sourceSignal) return;
    const { offset } = view;
    const selection: LocalPositionArchiveSelection = { slot: entry.slot, destination: entry.destination,
      projectId: entry.projectId, versionToken: entry.versionToken, sourceSignal: old.signal };
    const lease = begin(old.signal);
    if (!lease) return;
    try {
      const detail = await readLocalPositionArchive(selection);
      if (!current(lease)) return;
      if (detail.status !== "ready" || !matches(detail, selection) || detail.entry.chapterId !== entry.chapterId) {
        fail(lease, "所选位置已变化、不可读或不存在，请重新读取。"); return;
      }
      lease.busy = false; setView({ kind: "detail", detail, selection, offset });
    } catch { fail(lease, "所选位置核对失败，原记录仍保留。"); }
  }

  async function copy() {
    const lease = leaseRef.current;
    if (view.kind !== "detail" || viewRef.current !== view || !lease || !current(lease) ||
        lease.busy || lease.signal !== view.selection.sourceSignal) return;
    const { detail, selection } = view;
    lease.busy = true; setCopying(true); setNotice(null);
    try {
      const actual = await readLocalPositionArchive(selection);
      if (!current(lease)) return;
      if (actual.status !== "ready" || !matches(actual, selection) || actual.exportText !== detail.exportText ||
          actual.entry.chapterId !== detail.entry.chapterId) {
        fail(lease, "所选位置已有变化，不能复制旧快照，请重新读取。"); return;
      }
      try {
        await writeClipboard(actual.exportText);
        if (current(lease)) setNotice({ text: "原始位置已复制", failed: false });
      } catch {
        if (current(lease)) setNotice({ text: "复制失败，原记录仍保留。", failed: true });
      }
    } catch { fail(lease, "历史位置核对失败，请重新读取。"); }
    finally { if (current(lease)) { lease.busy = false; setCopying(false); } }
  }

  if (!isActive()) return null;
  const action = (title: string, label: string, onPress: () => void, disabled = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
      accessibilityState={{ disabled }} onPress={onPress}
      style={[styles.action, { borderColor: tokens.cardBorder, opacity: disabled ? 0.55 : 1 }]}>
      <Text style={[styles.actionText, { color: tokens.accentText }]}>{title}</Text>
    </Pressable>
  );
  if (view.kind === "loading") return <View style={styles.empty}><ActivityIndicator color={tokens.accent} />
    <Text style={[styles.hint, { color: tokens.muted }]}>正在读取本机历史位置…</Text></View>;
  if (view.kind === "error") return <View style={styles.empty}>
    <Text accessibilityRole="alert" style={[styles.hint, { color: tokens.danger }]}>{view.message}</Text>
    {action("重新读取", "重新读取本机历史位置", () => void loadPage())}</View>;
  if (view.kind === "list") return <>
    <View style={styles.toolbar}>
      <Text style={[styles.hint, styles.grow, { color: tokens.muted }]}>原始位置记录 · 只读</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="刷新历史位置" onPress={() => void loadPage()} style={styles.iconButton}>
        <AppIcon name="refresh" size={18} color={tokens.textSoft} />
      </Pressable>
    </View>
    <ScrollView key={"position-page:" + view.offset} style={styles.scroll} contentContainerStyle={styles.list}>
      {view.page.unreadableCount > 0 ? <Text accessibilityRole="alert" style={[styles.hint, { color: tokens.warn }]}>
        本页 {view.page.unreadableCount} 条记录无法核验或过大，原数据仍保留。
      </Text> : null}
      {view.page.entries.length === 0 ? <Text style={[styles.hint, { color: tokens.muted }]}>本页暂无可读位置。</Text> : null}
      {view.page.entries.map(entry => <Pressable key={entryKey(entry)} accessibilityRole="button"
        accessibilityLabel={"查看历史位置：" + entryKey(entry)} onPress={() => void openEntry(entry)}
        style={[styles.row, { borderColor: tokens.cardBorder, backgroundColor: tokens.card }]}>
        <View style={styles.grow}>
          <Text style={[styles.title, { color: tokens.text }]}>{entry.chapterTitle || "未记录章名"}</Text>
          <Text style={[styles.hint, { color: tokens.muted }]}>{slotLabel(entry)} · {modeLabel(entry.mode)} · {entry.percent}% · {formatNovelUpdatedAt(entry.updatedAt)}</Text>
          <Text numberOfLines={2} style={[styles.hint, { color: tokens.muted }]}>{sourceLabel(entry)} · 作品 {entry.projectId}</Text>
          <Text style={[styles.hint, { color: tokens.textSoft }]}>{visibilityLabel(entry)}</Text>
        </View><AppIcon name="chevronRight" size={16} color={tokens.faint} />
      </Pressable>)}
    </ScrollView>
    <View style={styles.pagination}>
      {action("上一页", "历史位置上一页", () => void loadPage(Math.max(0, view.offset - PAGE_SIZE)), view.offset === 0)}
      <Text style={[styles.hint, { color: tokens.muted }]}>第 {Math.floor(view.offset / PAGE_SIZE) + 1} 页</Text>
      {action("下一页", "历史位置下一页", () => { if (view.page.nextOffset !== null) void loadPage(view.page.nextOffset); }, view.page.nextOffset === null)}
    </View>
  </>;
  const entry = view.detail.entry;
  return <>
    {action("返回列表", "返回历史位置列表", () => void loadPage(view.offset), copying)}
    <ScrollView key={entry.versionToken} style={styles.scroll} contentContainerStyle={styles.list}>
      <Text style={[styles.title, { color: tokens.text }]}>{entry.chapterTitle || "未记录章名"}</Text>
      <Text style={[styles.metric, { color: tokens.accentText }]}>{entry.percent}%</Text>
      <Text style={[styles.hint, { color: tokens.textSoft }]}>{slotLabel(entry)} · {modeLabel(entry.mode)}</Text>
      <Text selectable style={[styles.hint, { color: tokens.textSoft }]}>记录时间：{new Date(entry.updatedAt).toLocaleString()}（{entry.updatedAt}）</Text>
      <Text selectable style={[styles.hint, { color: tokens.textSoft }]}>{sourceLabel(entry, true)}</Text>
      <Text selectable style={[styles.hint, { color: tokens.muted }]}>原始作品 ID：{entry.projectId}</Text>
      <Text selectable style={[styles.hint, { color: tokens.muted }]}>原始章节 ID：{entry.chapterId}</Text>
      <Text style={[styles.hint, { color: tokens.muted }]}>原始段落索引：{entry.paragraphIndex}</Text>
      <Text selectable style={[styles.hint, { color: tokens.muted }]}>本机快照指纹：{entry.versionToken}</Text>
      <Text style={[styles.hint, { color: tokens.textSoft }]}>{visibilityLabel(entry)}。此记录不证明电脑已收到，也不自动恢复。</Text>
    </ScrollView>
    {notice ? <Text accessibilityRole="alert" style={[styles.hint, { color: notice.failed ? tokens.danger : tokens.ok }]}>{notice.text}</Text> : null}
    {action(copying ? "正在核验…" : "复制原始位置", "复制本机历史位置完整备份", () => void copy(), copying)}
  </>;
}
const styles = StyleSheet.create({
  empty: { alignItems: "center", gap: space.md, paddingVertical: space.md },
  grow: { flex: 1, minWidth: 0 }, toolbar: { flexDirection: "row", alignItems: "center" },
  iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  scroll: { flexShrink: 1, minHeight: 0, maxHeight: 420 }, list: { gap: space.sm, paddingBottom: space.md },
  row: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 44, borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth, padding: space.md },
  title: { fontSize: font.body, fontWeight: "700" }, hint: { fontSize: font.meta, lineHeight: 18 },
  metric: { fontSize: font.section, fontWeight: "700" },
  pagination: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  action: { minHeight: 44, justifyContent: "center", alignItems: "center", borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.md }, actionText: { fontSize: font.body, fontWeight: "700" },
});
