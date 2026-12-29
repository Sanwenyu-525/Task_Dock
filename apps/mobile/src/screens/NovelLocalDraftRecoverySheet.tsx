/** Local recovery is a read-only escape hatch, not a chapter editor or sync target. */
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { BottomSheet } from "../components/BottomSheet";
import { AppIcon } from "../components/icons/AppIcon";
import { SegmentedControl, type SegmentOption } from "../components/SegmentedControl";
import { NovelLocalPositionArchiveView } from "./NovelLocalPositionArchiveView";
import { NovelLocalHistoryArchiveView } from "./NovelLocalHistoryArchiveView";
import { NovelLocalAnnotationArchiveView } from "./NovelLocalAnnotationArchiveView";
import {
  listLocalNovelDraftRecovery, readLocalNovelDraftRecovery, prepareLocalNovelDraftRecoveryExport,
  type LocalNovelDraftRecoveryCatalog, type LocalNovelDraftRecoveryEntry, type LocalNovelDraftRecoverySelection,
} from "../db/novels";
import { connectionSignal } from "../db/syncConnection";
import { writeClipboard } from "../features/tools/shared/nativeTools";
import { novelDraftPreviewPage } from "../lib/novelDraftPreviewPage";
import { formatNovelUpdatedAt } from "../lib/novelFormat";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

type RecoveryView =
  | { kind: "idle" | "loading"; message?: string }
  | { kind: "list"; catalog: LocalNovelDraftRecoveryCatalog }
  | { kind: "detail"; entry: LocalNovelDraftRecoveryEntry; title: string; content: string; page: number }
  | { kind: "error"; message: string };
interface RecoverySession {
  signal: AbortSignal;
  busy: boolean;
  catalog?: LocalNovelDraftRecoveryCatalog;
  selection?: LocalNovelDraftRecoverySelection;
  detach: () => void;
}

type RecoveryTab = "draft" | "annotations" | "positions" | "history";
const RECOVERY_TABS: SegmentOption<RecoveryTab>[] = [{value:"draft",label:"本机草稿"},{value:"annotations",label:"历史批注"},{value:"positions",label:"阅读位置"},{value:"history",label:"历史版本"}];
const titleLabel = (title: string) => title.trim() ? title : "未命名草稿";
function savedLabel(savedAt: number | null): string {
  return savedAt !== null && savedAt > 0 && Number.isFinite(new Date(savedAt).getTime())
    ? formatNovelUpdatedAt(savedAt) : "保存时间未知";
}
function visibilityLabel(entry: LocalNovelDraftRecoveryEntry): string {
  switch (entry.mirrorVisibility) {
    case "not-visible": return "当前目录不可见";
    case "visible-id-only": return "仅目录 ID 相符，并非来源证明";
    default: return "当前目录未核对";
  }
}
function unavailableMessage(status: "missing" | "changed" | "unreadable"): string {
  switch (status) {
    case "missing": return "所选本机草稿已不存在，请重新读取列表。";
    case "changed": return "所选草稿已有变化，请重新读取并选择版本。";
    case "unreadable": return "所选草稿无法精确读取，原始数据未被修改。";
  }
}
function sameSelection(result: { projectId: string; chapterId: string; versionToken: string },
  selection: LocalNovelDraftRecoverySelection): boolean {
  return result.projectId === selection.projectId && result.chapterId === selection.chapterId &&
    result.versionToken === selection.versionToken;
}

export function NovelLocalDraftRecoverySheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { tokens } = useTheme();
  const [tab,setTab] = useState<RecoveryTab>("draft");
  const tabRef = useRef<RecoveryTab>("draft");
  const [view, setView] = useState<RecoveryView>({ kind: "idle" });
  const [copyBusy, setCopyBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const sessionRef = useRef<RecoverySession | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const dispose = useCallback(() => {
    const previous = sessionRef.current;
    sessionRef.current = null;
    previous?.detach();
  }, []);
  const reset = useCallback((next: RecoveryView) => {
    dispose();
    setView(next);
    setCopyBusy(false);
    setNotice(null);
  }, [dispose]);
  const archiveActive = useCallback(()=>visibleRef.current && tabRef.current==="annotations",[]);
  const historyArchiveActive = useCallback(()=>visibleRef.current && tabRef.current==="history",[]);
  const positionArchiveActive = useCallback(()=>visibleRef.current && tabRef.current==="positions",[]);
  const selectTab = useCallback((next:RecoveryTab)=>{
    if(next===tabRef.current)return;
    tabRef.current=next;
    reset({kind:"idle"});
    setTab(next);
  },[reset]);
  const current = useCallback((session: RecoverySession) => visibleRef.current && tabRef.current==="draft" &&
    sessionRef.current === session && !session.signal.aborted && session.signal === connectionSignal(), []);
  const fail = useCallback((session: RecoverySession, message: string) => {
    if (current(session)) reset({ kind: "error", message });
  }, [current, reset]);

  const loadCatalog = useCallback(async () => {
    if (!visibleRef.current || tabRef.current!=="draft" || sessionRef.current?.busy) return;
    reset({ kind: "loading", message: "正在读取本机草稿…" });
    const signal = connectionSignal();
    const session: RecoverySession = { signal, busy: true, detach: () => undefined };
    const invalidate = () => {
      // Aborted leases cannot resume even if the replacement has the same IDs.
      if (visibleRef.current && sessionRef.current === session) {
        reset({ kind: "error", message: "配对已变化，请重新读取并选择本机草稿。" });
      }
    };
    session.detach = () => signal.removeEventListener("abort", invalidate);
    sessionRef.current = session;
    signal.addEventListener("abort", invalidate, { once: true });
    if (signal.aborted || signal !== connectionSignal()) { invalidate(); return; }
    try {
      const catalog = await listLocalNovelDraftRecovery();
      if (!current(session)) return;
      if (catalog.sourceSignal !== signal) {
        fail(session, "当前来源已变化，请重新读取本机草稿。");
        return;
      }
      session.catalog = catalog;
      session.busy = false;
      setView({ kind: "list", catalog });
    } catch {
      fail(session, "本机草稿读取失败，原始数据仍保留。请重试。");
    }
  }, [current, fail, reset]);

  useEffect(() => {
    if (visible && tab==="draft") void loadCatalog();
    else if(!visible){tabRef.current="draft";setTab("draft");reset({kind:"idle"});}
    return dispose;
  }, [visible, tab, loadCatalog, reset, dispose]);

  function close() {
    visibleRef.current = false;
    tabRef.current="draft";setTab("draft");
    // BottomSheet stays mounted during its closing animation; clear the
    // manuscript and selection immediately instead of relying on unmount.
    reset({ kind: "idle" });
    onClose();
  }

  async function openEntry(entry: LocalNovelDraftRecoveryEntry) {
    const session = sessionRef.current;
    if (!session || !current(session) || session.busy || !session.catalog?.entries.includes(entry)) return;
    const selection: LocalNovelDraftRecoverySelection = {
      projectId: entry.projectId, chapterId: entry.chapterId, versionToken: entry.versionToken,
      sourceSignal: session.catalog.sourceSignal,
    };
    session.selection = selection;
    session.busy = true;
    setNotice(null);
    setView({ kind: "loading", message: "正在核对所选草稿…" });
    try {
      const detail = await readLocalNovelDraftRecovery(selection);
      if (!current(session) || session.selection !== selection) return;
      if (detail.status !== "ready") { fail(session, unavailableMessage(detail.status)); return; }
      if (!sameSelection(detail, selection)) { fail(session, "草稿身份不一致，请重新选择。"); return; }
      const record = JSON.parse(detail.rawJson) as { title?: unknown; content?: unknown };
      if (typeof record.title !== "string" || typeof record.content !== "string") {
        fail(session, unavailableMessage("unreadable")); return;
      }
      session.busy = false;
      setView({ kind: "detail", entry, title: record.title, content: record.content, page: 0 });
    } catch {
      fail(session, "所选草稿核对失败，原始数据仍保留。请重新读取。");
    }
  }

  async function copy(format: "text" | "json") {
    const session = sessionRef.current;
    const selection = session?.selection;
    if (!session || !selection || !current(session) || session.busy || view.kind !== "detail" ||
        (format === "text" && view.content.length === 0)) return;
    session.busy = true;
    setCopyBusy(true);
    setNotice(null);
    try {
      // Do not export a cached preview or reconstruct JSON. The API validates
      // the original opaque version and lease afresh for each explicit click.
      const result = await prepareLocalNovelDraftRecoveryExport(selection, format);
      if (!current(session) || session.selection !== selection) return;
      if (result.status !== "ready") { fail(session, unavailableMessage(result.status)); return; }
      if (result.format !== format || !sameSelection(result, selection) ||
          (format === "text" && result.text.length === 0)) {
        fail(session, "草稿导出核对失败，请重新选择。");
        return;
      }
      // This is a local OS clipboard operation, never a Task Dock send.
      try {
        await writeClipboard(result.text);
        if (current(session) && session.selection === selection) {
          setNotice({ text: format === "text" ? "正文已复制" : "完整原始记录已复制", failed: false });
        }
      } catch {
        if (current(session) && session.selection === selection) {
          setNotice({ text: "复制失败，请重试。原始草稿未被修改。", failed: true });
        }
      }
    } catch {
      fail(session, "草稿导出核对失败，原始数据仍保留。请重新读取。");
    } finally {
      if (current(session) && session.selection === selection) {
        session.busy = false;
        setCopyBusy(false);
      }
    }
  }

  const detail = view.kind === "detail" && visible ? view : null;
  const preview = detail ? novelDraftPreviewPage(detail.content, detail.page) : null;
  function turnPage(delta: -1 | 1) {
    const session = sessionRef.current;
    if (!session || !current(session) || session.busy || !detail || !preview ||
        !session.selection || !sameSelection(detail.entry, session.selection)) return;
    const page = preview.index + delta;
    if (page < 0 || page >= preview.count) return;
    // A late press on the previous detail must not navigate the newly selected snapshot.
    setView(previous => previous === detail ? { ...detail, page } : previous);
  }
  return (
    <BottomSheet visible={visible} onRequestClose={close} accessibilityLabel="本机草稿恢复" maxHeightRatio={0.86}>
      <View style={styles.header}>
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={[styles.headingText, { color: tokens.text }]}>本机资料恢复</Text>
          <Text style={[styles.hint, { color: tokens.muted }]}>{tab==="draft"?"仅本机读取 · 历史来源未知":tab==="annotations"?"仅本机读取 · 保留原始批注来源":tab==="history"?"仅本机读取 · 原始历史版本":"仅本机读取 · 原始接力位置"}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭本机草稿" onPress={close} style={styles.iconButton}>
          <AppIcon name="close" size={20} color={tokens.muted} />
        </Pressable>
      </View>
      {visible ? <SegmentedControl options={RECOVERY_TABS} value={tab} onChange={selectTab} accessibilityLabel="本机资料恢复分类" size="compact"/> : null}
      {!visible ? null : tab==="annotations" ? <NovelLocalAnnotationArchiveView isActive={archiveActive}/> :
        tab==="positions" ? <NovelLocalPositionArchiveView isActive={positionArchiveActive}/> :
        tab==="history" ? <NovelLocalHistoryArchiveView isActive={historyArchiveActive}/> : view.kind === "idle" || view.kind === "loading" ? (
        <View style={styles.empty}>
          <ActivityIndicator color={tokens.accent} />
          <Text style={[styles.hint, { color: tokens.muted }]}>{view.message ?? "正在读取本机草稿…"}</Text>
        </View>
      ) : view.kind === "error" ? (
        <View style={styles.empty}>
          <Text accessibilityRole="alert" style={[styles.hint, { color: tokens.danger }]}>{view.message}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="重新读取本机草稿" onPress={() => void loadCatalog()}
            style={[styles.action, { borderColor: tokens.cardBorder }]}>
            <Text style={[styles.actionText, { color: tokens.accentText }]}>重新读取</Text>
          </Pressable>
        </View>
      ) : view.kind === "list" ? (
        <>
          <View style={styles.listTop}>
            <Text style={[styles.hint, styles.grow, { color: tokens.muted }]}>{view.catalog.entries.length} 条可读记录</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="刷新本机草稿列表" onPress={() => void loadCatalog()} style={styles.iconButton}>
              <AppIcon name="refresh" size={18} color={tokens.textSoft} />
            </Pressable>
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
            {view.catalog.unreadableCount > 0 ? (
              <Text accessibilityRole="alert" style={[styles.hint, { color: tokens.warn }]}>
                {view.catalog.unreadableCount} 条记录无法读取，原始数据仍保留。
              </Text>
            ) : null}
            {view.catalog.entries.length === 0 ? (
              <View style={styles.empty}>
                <AppIcon name="fileDoc" size={28} color={tokens.faint} />
                <Text style={[styles.actionText, { color: tokens.text }]}>
                  {view.catalog.unreadableCount > 0 ? "暂无可读本机草稿" : "本机暂无草稿"}
                </Text>
              </View>
            ) : view.catalog.entries.map(entry => (
              <Pressable key={JSON.stringify([entry.projectId, entry.chapterId])}
                accessibilityRole="button" accessibilityLabel={"查看本机草稿：" + entry.projectId + " / " + entry.chapterId}
                onPress={() => void openEntry(entry)}
                style={({ pressed }) => [styles.row, { borderColor: tokens.cardBorder, backgroundColor: tokens.card, opacity: pressed ? 0.8 : 1 }]}
              >
                <AppIcon name="fileDoc" size={20} color={tokens.accentText} />
                <View style={styles.grow}>
                  <Text style={[styles.rowTitle, { color: tokens.text }]} numberOfLines={1}>{titleLabel(entry.title)}</Text>
                  <Text style={[styles.hint, { color: tokens.muted }]}>{savedLabel(entry.savedAt)} · {visibilityLabel(entry)}</Text>
                  <Text style={[styles.hint, { color: tokens.faint }]} numberOfLines={2}>原始 ID：{entry.projectId} / {entry.chapterId}</Text>
                </View>
                <AppIcon name="chevronRight" size={18} color={tokens.faint} />
              </Pressable>
            ))}
          </ScrollView>
        </>
      ) : detail && preview ? (
        <>
          <View style={styles.readerNav}>
            <Pressable accessibilityRole="button" accessibilityLabel="返回本机草稿列表" disabled={copyBusy}
              onPress={() => void loadCatalog()} style={styles.back}>
              <AppIcon name="back" size={18} color={tokens.accentText} />
              <Text style={[styles.actionText, { color: tokens.accentText }]}>返回列表</Text>
            </Pressable>
            {preview.count > 1 ? <View style={styles.pages}>
              <Pressable accessibilityRole="button" accessibilityLabel="草稿正文上一页"
                accessibilityState={{ disabled: copyBusy || preview.index === 0 }} disabled={copyBusy || preview.index === 0}
                style={styles.iconButton} onPress={() => turnPage(-1)}>
                <AppIcon name="back" size={18} color={copyBusy || preview.index === 0 ? tokens.faint : tokens.accentText} />
              </Pressable>
              <Text accessibilityLiveRegion="polite" style={[styles.hint, { color: tokens.textSoft }]}>第 {preview.index + 1} / {preview.count} 页</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="草稿正文下一页"
                accessibilityState={{ disabled: copyBusy || preview.index + 1 === preview.count }} disabled={copyBusy || preview.index + 1 === preview.count}
                style={styles.iconButton} onPress={() => turnPage(1)}>
                <AppIcon name="chevronRight" size={18} color={copyBusy || preview.index + 1 === preview.count ? tokens.faint : tokens.accentText} />
              </Pressable>
            </View> : null}
          </View>
          <ScrollView key={detail.entry.versionToken + ":" + preview.index} style={styles.scroll} contentContainerStyle={styles.list}>
            <Text style={[styles.rowTitle, { color: tokens.text }]}>{titleLabel(detail.title)}</Text>
            <Text style={[styles.hint, { color: tokens.muted }]}>{savedLabel(detail.entry.savedAt)} · {visibilityLabel(detail.entry)}</Text>
            <Text style={[styles.hint, { color: tokens.faint }]}>原始作品 ID：{detail.entry.projectId}</Text>
            <Text style={[styles.hint, { color: tokens.faint }]}>原始章节 ID：{detail.entry.chapterId}</Text>
            <Text selectable style={[styles.hint, { color: tokens.faint }]}>本机快照指纹（前 16 位）：{detail.entry.versionToken.slice(0, 16)}</Text>
            <View style={[styles.preview, { backgroundColor: tokens.track }]}>
              <Text accessibilityLabel="本机草稿正文预览" style={[styles.body, { color: tokens.textSoft }]}>
                {detail.content.length === 0 ? "原始正文为空" : preview.body}
              </Text>
            </View>
            <Text style={[styles.hint, { color: tokens.muted }]}>不改原稿、不关联、不发送。完整 JSON 含存留的基线和原始字段，复制到系统剪贴板后请自行保管。</Text>
          </ScrollView>
          {notice ? <Text accessibilityRole="alert" style={[styles.hint, { color: notice.failed ? tokens.danger : tokens.ok }]}>{notice.text}</Text> : null}
          {copyBusy ? <Text style={[styles.hint, { color: tokens.muted }]}>正在核验并复制…</Text> : null}
          <View style={styles.footer}>
            <Pressable accessibilityRole="button" accessibilityLabel="复制本机草稿正文"
              accessibilityState={{ disabled: copyBusy || detail.content.length === 0 }} disabled={copyBusy || detail.content.length === 0}
              onPress={() => void copy("text")}
              style={[styles.action, styles.grow, { borderColor: tokens.cardBorder, opacity: copyBusy || detail.content.length === 0 ? 0.55 : 1 }]}>
              <Text style={[styles.actionText, { color: tokens.textSoft }]}>复制正文</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="复制完整本机草稿 JSON" disabled={copyBusy}
              accessibilityState={{ disabled: copyBusy }} onPress={() => void copy("json")}
              style={[styles.action, styles.grow, { borderColor: tokens.accentFill, backgroundColor: tokens.accentFill, opacity: copyBusy ? 0.55 : 1 }]}>
              <Text style={[styles.actionText, { color: tokens.onAccent }]}>复制完整 JSON</Text>
            </Pressable>
          </View>
        </>
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingBottom: space.sm, flexShrink: 0 },
  heading: { flex: 1, minWidth: 0, gap: 3 },
  headingText: { fontSize: font.section, fontWeight: "700" },
  hint: { fontSize: font.meta, lineHeight: 18 },
  grow: { flex: 1, minWidth: 0 },
  iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  empty: { alignItems: "center", gap: space.md, paddingVertical: space.md },
  listTop: { flexDirection: "row", alignItems: "center" },
  scroll: { flexShrink: 1, minHeight: 0, maxHeight: 440 },
  list: { gap: space.sm, paddingBottom: space.md },
  row: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 44,
    borderRadius: radius.row, borderWidth: StyleSheet.hairlineWidth, padding: space.md },
  rowTitle: { fontSize: font.body, fontWeight: "700" },
  readerNav: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "space-between", flexShrink: 0 },
  pages: { flexDirection: "row", alignItems: "center" },
  back: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 44 },
  preview: { borderRadius: radius.control, padding: space.md, gap: space.sm },
  body: { fontSize: font.reading, lineHeight: font.reading + 9 },
  footer: { flexDirection: "row", gap: space.sm, paddingTop: space.sm, flexShrink: 0 },
  action: { minHeight: 44, justifyContent: "center", alignItems: "center", borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.md },
  actionText: { fontSize: font.body, fontWeight: "700" },
});
