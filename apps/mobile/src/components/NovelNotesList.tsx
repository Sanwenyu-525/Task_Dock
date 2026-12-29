// 目录抽屉「摘录与想法」页签的列表（纯展示）：按章节顺序展示章节、原文摘录、想法、时间；
// 空态提示「还没有摘录或想法」；原段落已变化的条目保留并标「原段落已变化」。
// 点条目由调用方定位正文段落（stale 时只提示不跳）；删除按钮独立 44dp 可点区，由调用方弹二次确认。
import { useLayoutEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import type { NovelAnnotationListEntry, NovelAnnotationKind } from "../lib/novelAnnotations";
import { classifyNovelMarker, novelMarkerTextLabel } from "../lib/novelMarkerClassification";
import { writeClipboard } from "../features/tools/shared/nativeTools";
import { useToast } from "../feedback/ToastProvider";
import { formatNovelUpdatedAt } from "../lib/novelFormat";
import { novelReaderFontFamily } from "../lib/novelReaderSettings";
import { useTheme } from "../theme/ThemeProvider";
import { novelCompanionPalette } from "../theme/novelCompanionPalette";
import { novelMarkerTone } from "../theme/novelMarkerTone";
import { font, radius, space } from "../theme/tokens";

import { AppIcon } from "./icons/AppIcon";
import { NovelMarkerKindChoice } from "./NovelMarkerKindChoice";

export interface NovelNotesDraft { entry: NovelAnnotationListEntry; note: string; chosenKind?: NovelAnnotationKind }

function sameNoteRow(a: NovelAnnotationListEntry, b: NovelAnnotationListEntry): boolean {
  return a.id===b.id && a.chapterId===b.chapterId && a.paraIndex===b.paraIndex && a.sourceBinding===b.sourceBinding;
}
function noteVersion(entry: NovelAnnotationListEntry) { return entry.id ? entry.scopedRecordVersion : entry.localRecordVersion; }
function isWritable(entry: NovelAnnotationListEntry): boolean {
  return entry.syncState !== "unverified" && !!noteVersion(entry) && classifyNovelMarker(entry).provenance !== "unknown" &&
    (!entry.conflict?.remote || classifyNovelMarker(entry.conflict.remote).provenance !== "unknown");
}

function noteRowVersion(entry: NovelAnnotationListEntry): string {
  // A retained expansion belongs to the exact displayed record, not a reused
  // paragraph/remote ID after its content was replaced.
  return JSON.stringify([entry.chapterId, entry.paraIndex, entry.id ?? null,
    entry.sourceBinding ?? null, entry.scopedRecordVersion ?? entry.localRecordVersion ?? null,
    entry.savedAt, entry.excerpt, entry.note, entry.kind, entry.kindUnverified]);
}
const needsCompactPreview = (value: string) => value.length > 64 || value.split("\n").length > 2;

export function NovelNotesList({
  entries,
  now,
  ready = true,
  sourceSignal,
  retainedDraft,
  onDraftChange,
  onCopyDraft,
  onJump,
  onAskDelete,
  onExport,
  onEditNote,
  onResolveConflict,
  onSendToComputer,
}: {
  entries: NovelAnnotationListEntry[];
  /** 时间格式化的「现在」（页面统一取一次，避免每行各自取时） */
  now: number;
  /** Cached entries remain visible on refresh but cannot authorize operations. */
  ready?: boolean;
  sourceSignal?: AbortSignal;
  /** The owning Reader retains this in memory when another sheet tab mounts. */
  retainedDraft?: NovelNotesDraft | null;
  onDraftChange?: (previous: NovelNotesDraft | null, next: NovelNotesDraft | null) => boolean;
  onCopyDraft?: (note: string) => void;
  onJump: (entry: NovelAnnotationListEntry) => void;
  onAskDelete: (entry: NovelAnnotationListEntry) => void;
  /** 打开摘录 Markdown 导出面板（v1.9） */
  onExport?: () => void;
  onEditNote?: (entry:NovelAnnotationListEntry,note:string,kind?:NovelAnnotationKind)=>Promise<boolean>;
  onResolveConflict?: (entry:NovelAnnotationListEntry,choice:"local"|"remote")=>Promise<boolean>;
  /** 显式把这条摘录 / 想法送入电脑「手机批注」收件箱（离线保存的旧记录也可补发）。 */
  onSendToComputer?: (entry: NovelAnnotationListEntry) => void;
}) {
  const { tokens: baseTokens, scheme } = useTheme();
  const { showToast } = useToast();
  const mountedRef = useRef(true);
  useLayoutEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const latestActions = useRef({ sourceSignal, onJump, onAskDelete, onExport, onEditNote, onResolveConflict, onSendToComputer });
  latestActions.current = { sourceSignal, onJump, onAskDelete, onExport, onEditNote, onResolveConflict, onSendToComputer };
  const [expandedRow, setExpandedRow] = useState<{ version: string; signal?: AbortSignal } | null>(null);
  const [copying, setCopying] = useState<NovelAnnotationListEntry | null>(null);
  const copyingRef = useRef<NovelAnnotationListEntry | null>(null);
  const tokens = novelCompanionPalette(scheme, baseTokens);
  const [editing, setEditingState] = useState<NovelNotesDraft | null>(retainedDraft ?? null);
  const [lastIncoming, setLastIncoming] = useState(retainedDraft);
  const editingRef = useRef(editing);
  // An incoming prop changes only after the owner really adopted another
  // draft/version or acknowledged a save. Local keystrokes do not rerender
  // the Reader, so do not keep resetting them to its previous prop value.
  if (retainedDraft !== lastIncoming) {
    setLastIncoming(retainedDraft);
    if (retainedDraft !== undefined && retainedDraft !== editingRef.current) {
      editingRef.current = retainedDraft;
      setEditingState(retainedDraft);
    }
  }
  const setEditing = (next: NovelNotesDraft | null, previous = editingRef.current) => {
    if (editingRef.current !== previous) return;
    if (onDraftChange && !onDraftChange(previous, next)) return;
    editingRef.current = next;
    if (mountedRef.current) setEditingState(next);
  };
  const [busy,setBusy]=useState(false); const busyRef=useRef(false);
  const readyRef = useRef(ready); readyRef.current = ready;
  const actionDisabled = !ready || busy;
  const currentScope = () => mountedRef.current && latestActions.current.sourceSignal === sourceSignal && !sourceSignal?.aborted;
  const isCurrentRow = (entry: NovelAnnotationListEntry) =>
    currentScope() && entriesRef.current.includes(entry);
  const canAct = (entry: NovelAnnotationListEntry) =>
    isCurrentRow(entry) && readyRef.current && !busyRef.current;
  const canWrite = (entry: NovelAnnotationListEntry) => canAct(entry) && isWritable(entry);
  const perform = async (entry: NovelAnnotationListEntry, work: () => Promise<boolean>, clearEditing = false) => {
    if (!canWrite(entry)) return;
    const initial = editingRef.current;
    busyRef.current = true;
    setBusy(true);
    try {
      // The owner may clear this exact successfully saved draft even when the
      // list has already closed. Never clear another, subsequently edited row.
      if (await work() && clearEditing) setEditing(null, initial);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };
  const copySaved = async (entry: NovelAnnotationListEntry, side: "local" | "remote" = "local") => {
    const record = side === "local" ? entry : entry.conflict?.remote;
    if (!record || !canAct(entry) || copyingRef.current) return;
    copyingRef.current = entry;
    setCopying(entry);
    try {
      await writeClipboard(record.note ? `${record.excerpt}\n\n${novelMarkerTextLabel(record)}：${record.note}` : record.excerpt);
      if (isCurrentRow(entry)) showToast("原文快照已复制");
    } catch {
      if (isCurrentRow(entry)) showToast("复制失败，请重试", "warn");
    } finally {
      copyingRef.current = null;
      if (mountedRef.current) setCopying(null);
    }
  };

  // Refresh may remove the row or replace it with a conflict. Keep the
  // unsaved text in this panel, never attach it to another record or hide it.
  const detached=editing && !entries.some(entry=>sameNoteRow(entry,editing.entry) && !entry.conflict && (entry.id || entry.localRecordVersion)) ? editing:null;
  if (entries.length === 0 && !detached) {
    if (!ready) return <Text style={[styles.emptyHint, { color: tokens.muted }]}>正在核对摘录记录</Text>;
    return (
      <View style={styles.empty} accessibilityLabel="还没有摘录或想法">
        <View style={[styles.emptyOrb, { backgroundColor: tokens.accentSoft }]}>
          <AppIcon name="edit" size={22} color={tokens.accentText} />
        </View>
        <Text style={[styles.emptyTitle, { color: tokens.text }]}>还没有摘录或想法</Text>
        <Text style={[styles.emptyHint, { color: tokens.muted }]}>
          回到正文，点任意段落即可摘录原文，或写下此刻的想法。
        </Text>
      </View>
    );
  }

  return (
    <View>
      {detached?<View style={[styles.recovery,{backgroundColor:tokens.card,borderColor:tokens.cardBorder}]}>
        <Text style={[styles.recoveryTitle,{color:tokens.warn}]}>原批注已变化，未保存输入仍保留</Text>
        <TextInput multiline maxLength={500} accessibilityLabel="保留未保存的批注输入" value={detached.note}
          onChangeText={note=>{ const current=editingRef.current;if(currentScope() && current?.entry === detached.entry)setEditing({...current,note},current); }} editable={!busy}
          style={[styles.noteInput,{color:tokens.text,borderColor:tokens.cardBorder}]}/>
        <View style={styles.recoveryActions}>
          {onCopyDraft && detached.note.trim() ? <Pressable accessibilityRole="button" accessibilityLabel="复制未保存的批注输入" disabled={busy}
            onPress={() => { if (currentScope() && editingRef.current === detached) onCopyDraft(detached.note); }} style={styles.recoveryButton}><Text style={{color:tokens.accentText}}>复制输入</Text></Pressable> : null}
          <Pressable accessibilityRole="button" accessibilityLabel="关闭保留的未保存输入" disabled={busy}
            onPress={()=>{ if (currentScope() && editingRef.current === detached) setEditing(null, detached); }} style={styles.recoveryButton}>
            <Text style={{color:tokens.muted}}>关闭输入</Text>
          </Pressable>
        </View>
      </View>:null}
      <View style={[styles.hintRow, { backgroundColor: tokens.infoSoft, borderColor: tokens.cardBorder }]}>
        <AppIcon name="info" size={13} color={tokens.faint} />
        <Text style={[styles.hintText, { color: tokens.muted }]}>
          {ready ? "支持同步的电脑连接后自动同步；仅本机记录不会上传。" : "显示上次已读取的记录，暂不可操作。"}
        </Text>
        {onExport ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="导出摘录与想法"
            disabled={actionDisabled}
            accessibilityState={{ disabled: actionDisabled }}
            onPress={() => { if (currentScope() && entriesRef.current === entries && readyRef.current && !busyRef.current) latestActions.current.onExport?.(); }}
            style={({ pressed }) => [
              styles.exportButton,
              {
                backgroundColor: tokens.card,
                borderColor: tokens.cardBorderStrong,
                opacity: actionDisabled ? 0.5 : pressed ? 0.7 : 1,
              },
            ]}
          >
            <AppIcon name="download" size={14} color={tokens.accentText} />
            <Text style={[styles.exportText, { color: tokens.accentText }]}>导出</Text>
          </Pressable>
        ) : null}
      </View>
      {entries.map((entry) => {
        const time = formatNovelUpdatedAt(entry.savedAt, now);
        const classification = classifyNovelMarker(entry);
        const remoteClass = entry.conflict?.remote ? classifyNovelMarker(entry.conflict.remote) : null;
        const typeUnverified = classification.provenance === "unknown" || remoteClass?.provenance === "unknown";
        const syncUnverified = entry.syncState === "unverified";
        const waitingKindCapability = entry.kindDelivery === "waiting-capability" && entry.syncState === "pending";
        const syncLabel = typeUnverified ? "类型待核对 · 原记录已保留" : syncUnverified ? "同步状态待核对 · 原记录已保留" : entry.syncState==="conflict" ? "同步冲突，已保留" : waitingKindCapability ? "已存本机 · 等待电脑支持类型同步" : entry.syncState==="pending" ? "待同步" : entry.syncState==="synced" ? "已同步" : "仅本机";
        const marker = novelMarkerTone(tokens, classification.kind);
        const remoteTone = remoteClass ? novelMarkerTone(tokens,remoteClass.kind) : null;
        const meta = `${time ? `${time} · ` : ""}${ready ? syncLabel : `上次状态：${syncLabel}`}`;
        const isEditing = Boolean(editing && sameNoteRow(entry,editing.entry));
        const changed = Boolean(isEditing && (!noteVersion(editing!.entry) || noteVersion(editing!.entry) !== noteVersion(entry)));
        const writeDisabled = actionDisabled || !isWritable(entry);
        const editKind = editing?.entry.kind ?? editing?.chosenKind;
        const emptyAnnotation = Boolean(isEditing && editKind === "annotation" && !editing?.note.trim());
        const saveDisabled = writeDisabled || changed || emptyAnnotation;
        const actionNoun = classification.provenance === "legacy" ? "历史记录" : classification.kind === "unknown" ? "记录" : classification.label;
        const unavailableLabel = entry.unverified ? "原段落暂无法核对" : entry.stale ? "原段落已变化" : "";
        const rowVersion = noteRowVersion(entry);
        const compactExcerpt = needsCompactPreview(entry.excerpt);
        const compactNote = needsCompactPreview(entry.note);
        const hasFullText = compactExcerpt || compactNote;
        const expanded = expandedRow?.version === rowVersion && expandedRow.signal === sourceSignal;
        const editDisabled = writeDisabled || editing !== null;
        return (
          <View key={entry.id ?? `${entry.chapterId}-${entry.paraIndex}`}>
          <View

            style={[
              styles.row,
              { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`定位到第 ${entry.paraIndex + 1} 段${classification.label}${
                unavailableLabel ? `，${unavailableLabel}` : ""
              }`}
              disabled={actionDisabled}
              accessibilityState={{ disabled: actionDisabled }}
              onPress={() => { if (canAct(entry)) latestActions.current.onJump(entry); }}
              style={({ pressed }) => [styles.main, { opacity: pressed ? 0.7 : 1 }]}
            >
              <View style={styles.locRow}>
                <Text style={[styles.locText, { color: tokens.muted }]} numberOfLines={1}>
                  <Text style={{ fontWeight: "600", color: tokens.textSoft }}>
                    {`第 ${entry.chapterNo} 章 · ${entry.chapterTitle} · 第 ${entry.paraIndex + 1} 段`}
                  </Text>
                </Text>
                {unavailableLabel ? (
                  <View style={[styles.staleTag, { backgroundColor: tokens.warnSoft }]}>
                    <Text style={[styles.staleText, { color: tokens.warn }]}>{unavailableLabel}</Text>
                  </View>
                ) : null}
              </View>
              <Text
                style={[styles.quote, { color: tokens.text }]}
                numberOfLines={compactExcerpt && !expanded ? 2 : undefined}
              >
                {`“${entry.excerpt}”`}
              </Text>
              {entry.note ? (
                <Text
                  style={[
                    styles.thought,
                    { color: tokens.textSoft, borderLeftColor: marker.ink },
                  ]}
                  numberOfLines={compactNote && !expanded ? 2 : undefined}
                >
                  {entry.note}
                </Text>
              ) : null}
              <View style={styles.metaRow}>
                <View style={[styles.markerTag, { backgroundColor: marker.fill }]}>
                  <AppIcon name={marker.icon} size={13} color={marker.ink} />
                  <Text style={[styles.markerLabel, { color: marker.ink }]}>{classification.label}</Text>
                </View>
                <Text style={[styles.meta, { color: syncUnverified || typeUnverified || waitingKindCapability ? tokens.warn : tokens.muted }]}>{meta}</Text>
              </View>
            </Pressable>
            {!entry.conflict ? <Pressable
              accessibilityRole="button"
              accessibilityLabel="删除这条摘录与想法"
              disabled={writeDisabled}
              accessibilityState={{ disabled: writeDisabled }}
              onPress={() => { if (canWrite(entry)) latestActions.current.onAskDelete(entry); }}
              style={({ pressed }) => [styles.deleteButton, { opacity: writeDisabled ? 0.5 : pressed ? 0.55 : 1 }]}
            >
              <AppIcon name="delete" size={16} color={tokens.muted} />
            </Pressable> : null}
          </View>
          {!entry.conflict ? <View style={styles.rowActions}>
            {hasFullText ? <Pressable accessibilityRole="button"
              accessibilityLabel={expanded ? "收起原文快照" : "展开原文快照全文"}
              accessibilityState={{ expanded }}
              onPress={() => {
                if (isCurrentRow(entry)) setExpandedRow(current => current?.version === rowVersion && current.signal === sourceSignal ? null : { version: rowVersion, signal: sourceSignal });
              }}
              style={styles.editAction}>
              <Text style={[styles.meta, { color: tokens.accentText }]}>{expanded ? "收起" : "展开全文"}</Text>
            </Pressable> : null}
            <Pressable accessibilityRole="button" accessibilityLabel="复制这条原文快照"
              disabled={actionDisabled || copying !== null}
              accessibilityState={{ disabled: actionDisabled || copying !== null }}
              onPress={() => void copySaved(entry)}
              style={[styles.editAction, { opacity: actionDisabled || copying !== null ? 0.5 : 1 }]}>
              <Text style={[styles.meta, { color: tokens.accentText }]}>{copying === entry ? "复制中…" : "复制"}</Text>
            </Pressable>
            {(entry.id || entry.localRecordVersion) && onSendToComputer && !isEditing ? <Pressable accessibilityRole="button"
              accessibilityLabel="发送这条摘录到电脑手机批注收件箱" disabled={actionDisabled}
              accessibilityState={{ disabled: actionDisabled }}
              onPress={() => { if (canWrite(entry)) latestActions.current.onSendToComputer?.(entry); }}
              style={[styles.editAction, { opacity: actionDisabled ? 0.5 : 1 }]}>
              <Text style={[styles.meta, { color: tokens.accentText }]}>发到电脑</Text>
            </Pressable> : null}
            {(entry.id || entry.localRecordVersion) && onEditNote && !isEditing ? <Pressable accessibilityRole="button"
              accessibilityLabel={`编辑这条${actionNoun}`} disabled={editDisabled}
              accessibilityState={{ disabled: editDisabled }}
              onPress={() => { if (canWrite(entry) && editingRef.current === null) setEditing({ entry, note: entry.note }); }}
              style={[styles.editAction, { opacity: editDisabled ? 0.5 : 1 }]}>
              <Text style={[styles.meta, { color: tokens.accentText }]}>{classification.provenance === "legacy" ? "编辑历史记录" : classification.kind === "annotation" ? "编辑批注" : "编辑想法"}</Text>
            </Pressable> : null}
          </View> : null}
          {entry.conflict ? (
            <View style={[styles.recovery,{backgroundColor:tokens.card,borderColor:tokens.cardBorder}]}>
              <Text style={[styles.recoveryTitle,{color:tokens.warn}]}>同步冲突 · 原有版本已保留</Text>
              <Text style={[styles.meta,{color:tokens.muted}]}>本机版本 · {classification.label}{entry.conflict.localDeleted ? " · 已请求删除" : ""}</Text>
              <Text style={[styles.quote,{color:tokens.text}]}>{entry.excerpt}</Text>
              {entry.note ? <Text style={[styles.thought,{color:tokens.textSoft,borderLeftColor:marker.ink}]}>{entry.note}</Text> : null}
              <Pressable accessibilityRole="button" accessibilityLabel="复制本机版本" disabled={actionDisabled || copying!==null} onPress={()=>void copySaved(entry)} style={styles.editAction}>
                <Text style={[styles.meta,{color:tokens.accentText}]}>复制本机版本</Text>
              </Pressable>
              {entry.conflict.remote ? <>
                <Text style={[styles.meta,{color:tokens.muted}]}>电脑版本 · {remoteClass?.label}{entry.conflict.remote.deleted ? " · 已删除" : ""}</Text>
                <Text style={[styles.quote,{color:tokens.text}]}>{entry.conflict.remote.excerpt}</Text>
                {entry.conflict.remote.note ? <Text style={[styles.thought,{color:tokens.textSoft,borderLeftColor:remoteTone?.ink ?? tokens.textSoft}]}>{entry.conflict.remote.note}</Text> : null}
                <Pressable accessibilityRole="button" accessibilityLabel="复制电脑版本" disabled={actionDisabled || copying!==null} onPress={()=>void copySaved(entry,"remote")} style={styles.editAction}>
                  <Text style={[styles.meta,{color:tokens.accentText}]}>复制电脑版本</Text>
                </Pressable>
                {onResolveConflict ? <View style={styles.recoveryActions}>
                  <Pressable accessibilityRole="button" disabled={writeDisabled} accessibilityState={{disabled:writeDisabled}} onPress={()=>void perform(entry,()=>latestActions.current.onResolveConflict?.(entry,"remote") ?? Promise.resolve(false))} style={[styles.recoveryButton,{backgroundColor:tokens.infoSoft,opacity:writeDisabled?0.5:1}]}>
                    <Text style={{color:tokens.text}}>采用电脑版本</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={writeDisabled} accessibilityState={{disabled:writeDisabled}} onPress={()=>void perform(entry,()=>latestActions.current.onResolveConflict?.(entry,"local") ?? Promise.resolve(false))} style={[styles.recoveryButton,{backgroundColor:tokens.accentSoft,opacity:writeDisabled?0.5:1}]}>
                    <Text style={{color:tokens.accentText}}>{entry.conflict.remote.deleted && !entry.conflict.localDeleted ? `保留为新${actionNoun}` : "保留本机版本"}</Text>
                  </Pressable>
                </View> : null}
              </> : <Text style={[styles.meta,{color:tokens.warn}]}>电脑版本尚未核实，当前记录不会被覆盖或自动重发。连接电脑后重新同步。</Text>}
            </View>
          ) : (entry.id || entry.localRecordVersion) && onEditNote ? (
            editing && sameNoteRow(entry,editing.entry) ? (
              <View style={[styles.recovery,{backgroundColor:tokens.card,borderColor:tokens.cardBorder}]}>
                {changed ? <Text style={[styles.recoveryTitle,{color:tokens.warn}]}>{noteVersion(editing.entry) ? "原记录已更新，当前输入仍保留" : "记录版本无法核对，当前输入仍保留"}</Text> : null}
                {classification.provenance === "legacy" && !changed ? <NovelMarkerKindChoice value={editing.chosenKind} disabled={writeDisabled}
                  onChange={kind=>{ const current=editingRef.current; if(canWrite(entry) && current===editing) setEditing({...current,chosenKind:kind},current); }}/>:null}
                <TextInput multiline maxLength={500} accessibilityLabel={editKind === "annotation" ? "编辑这条批注的内容" : classification.provenance === "legacy" && !editKind ? "编辑这条历史记录的附记" : "编辑这条摘录的想法"} value={editing.note}
                  onChangeText={note=>{ const current=editingRef.current;if(currentScope() && current?.entry === editing.entry)setEditing({...current,note},current); }} editable={!busy}
                  style={[styles.noteInput,{color:tokens.text,borderColor:tokens.cardBorder}]}/>
                {emptyAnnotation ? <Text style={[styles.meta,{color:tokens.warn}]}>批注内容不能为空</Text> : null}
                <View style={styles.recoveryActions}>
                  <Pressable accessibilityRole="button" disabled={saveDisabled} accessibilityState={{disabled:saveDisabled}} onPress={()=>{if(!saveDisabled && editingRef.current===editing)void perform(entry,()=>latestActions.current.onEditNote?.(editing.entry,editing.note,editing.chosenKind) ?? Promise.resolve(false),true)}} style={[styles.recoveryButton,{backgroundColor:saveDisabled?tokens.track:tokens.accentSoft}]}>
                    <Text style={{color:saveDisabled?tokens.muted:tokens.accentText}}>{editKind === "annotation" ? "保存批注" : classification.provenance === "legacy" && !editKind ? "保存修改" : "保存想法"}</Text>
                  </Pressable>
                  {(changed || !ready) && onCopyDraft && editing.note.trim() ? <Pressable accessibilityRole="button" accessibilityLabel="复制未保存的批注输入" disabled={busy}
                    onPress={() => { if (currentScope() && editingRef.current === editing) onCopyDraft(editing.note); }} style={styles.recoveryButton}><Text style={{color:tokens.accentText}}>复制输入</Text></Pressable> : null}
                  <Pressable accessibilityRole="button" disabled={busy} onPress={()=>{ if (currentScope() && editingRef.current === editing) setEditing(null, editing); }} style={styles.recoveryButton}>
                    <Text style={{color:tokens.muted}}>取消</Text>
                  </Pressable>
                </View>
              </View>
            ) : null
          ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  hintRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingHorizontal: space.md,
    paddingVertical: 9,
    borderRadius: radius.control,
    borderWidth: 1,
    marginBottom: 9,
  },
  hintText: { flex: 1, minWidth: 0, fontSize: font.label, lineHeight: 18 },
  exportButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    minHeight: 44,
    paddingHorizontal: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.control,
  },
  exportText: { fontSize: font.label, fontWeight: "600" },
  empty: {
    alignItems: "center",
    paddingHorizontal: 18,
    paddingTop: 40,
    paddingBottom: space.section,
  },
  emptyOrb: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: { marginTop: space.sm, fontSize: font.body, fontWeight: "700" },
  emptyHint: {
    marginTop: 5,
    maxWidth: 250,
    fontSize: font.meta,
    lineHeight: 21,
    textAlign: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: space.xs,
    marginBottom: 9,
    paddingRight: space.xs,
    borderWidth: 1,
    borderRadius: radius.row,
  },
  main: {
    flex: 1,
    minWidth: 0,
    gap: 5,
    paddingLeft: space.md,
    paddingRight: space.xs,
    paddingVertical: space.md,
  },
  locRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
  locText: { maxWidth: "100%", fontSize: font.label },
  staleTag: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.chip },
  staleText: { fontSize: font.tab, fontWeight: "600" },
  quote: { fontFamily: novelReaderFontFamily("serif"), fontSize: font.meta, lineHeight: 21 },
  thought: {
    paddingLeft: 7,
    borderLeftWidth: 2,
    fontSize: font.label,
    lineHeight: 19,
  },
  metaRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.xs },
  markerTag: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.chip },
  markerLabel: { fontSize: font.tab, fontWeight: "600" },
  meta: { fontSize: font.tab },
  recovery: {gap:8,padding:12,borderWidth:1,borderRadius:radius.row,marginBottom:9},
  recoveryTitle: {fontSize:font.meta,fontWeight:"700"},
  recoveryActions: {flexDirection:"row",flexWrap:"wrap",gap:8},
  recoveryButton: {minHeight:44,paddingHorizontal:10,justifyContent:"center",alignItems:"center",borderRadius:radius.control},
  noteInput: {minHeight:82,borderWidth:1,padding:9,borderRadius:radius.control,textAlignVertical:"top"},
  rowActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end" },
  editAction: {alignSelf:"flex-end",minHeight:44,justifyContent:"center",paddingHorizontal:12},
  deleteButton: {
    width: 44,
    minHeight: 44,
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
  },
});