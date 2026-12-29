// 手机本机草稿历史面板（H）：全屏列表 / 版本详情对比 / 恢复确认 / 保留设置。
// 纯本机 kv 读写（db/novelDraftHistory），不写 outbox、不进同步；恢复写编辑器草稿与
// 另存为笔记通过 props 交给接入方（NovelEditorScreen），本组件不改任何 screen。
//
// 交互与文案对齐 prototypes/novel-mobile/features/mobile-draft-history 原型；390×844 / 375×812 无横向溢出，
// 所有可点区域 ≥44dp，颜色 / 字号 / 圆角全部取自 theme tokens。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  getChapterDraftHistory,
  getNovelDraftHistorySettings,
  recordNovelDraftHistoryVersion,
  restoreNovelDraftHistoryVersion,
  saveNovelDraftHistorySettings,
  type DraftHistoryOriginProof,
} from "../db/novelDraftHistory";
import { useWindowInsets } from "../lib/insets";
import {
  CURRENT_DRAFT_HISTORY_ID,
  DEFAULT_DRAFT_HISTORY_SETTINGS,
  DRAFT_HISTORY_INTERVAL_OPTIONS,
  DRAFT_HISTORY_MAX_OPTIONS,
  DRAFT_HISTORY_TRIGGER_LABELS,
  buildDraftHistoryNoteBody,
  buildDraftHistoryNoteTitle,
  draftHistoryCapacityNote,
  draftHistoryFirstLine,
  diffDraftHistoryLines,
  formatDraftDelta,
  formatDraftHistoryTime,
  getDraftHistoryDelta,
  getOlderDraftVersion,
  normalizeDraftHistorySettings,
  summarizeDraftHistoryPolicy,
  validateDraftHistoryRestore,
  type NovelDraftHistorySettings,
  type NovelDraftHistoryTrigger,
  type NovelDraftHistoryVersion,
} from "../lib/novelDraftHistory";
import { useTheme } from "../theme/ThemeProvider";
import { novelCompanionPalette } from "../theme/novelCompanionPalette";
import { font, radius, space } from "../theme/tokens";

import { AppIcon } from "./icons/AppIcon";

export type NovelDraftHistoryToastTone = "success" | "error" | "info";

export function draftHistoryProtectionMessage(maxVersions: number): string {
  return maxVersions < 50
    ? `旧历史受保护，本次未新增留痕。请在草稿历史的保留设置提高保留上限（当前 ${maxVersions} 版）后重试。`
    : "旧历史受保护，已达每章 50 版上限，本次未新增留痕。";
}

export interface NovelDraftHistoryRestoreIntent {
  projectId: string;
  chapterId: string;
  currentTitle: string;
  currentContent: string;
  source?: DraftHistoryOriginProof;
}

export interface NovelDraftHistorySheetProps {
  visible: boolean;
  projectId: string;
  chapterId: string;
  /** 当前编辑器标题（草稿标题），用于置顶卡与笔记命名。 */
  currentTitle: string;
  /** 当前编辑器正文。 */
  currentContent: string;
  /** 当前草稿最近保存时间（epoch ms）；缺省显示「当前草稿」。 */
  currentSavedAt?: number;
  /** 编辑器加载时已核实的来源；未知 / 已换配对不得推断。 */
  source?: DraftHistoryOriginProof;
  onClose: () => void;
  /** 确认恢复：接入方把 title/content 写入编辑器草稿（并持久化编辑草稿）。 */
  onRestore: (title: string, content: string, intent: NovelDraftHistoryRestoreIntent) => void | Promise<void>;
  /** 另存为笔记：接入方调用现有 createNote 落本地笔记；本组件不改当前草稿。 */
  onSaveAsNote: (title: string, content: string) => void | Promise<void>;
  /** 可选的全局 toast；不传时仅在面板内显示状态行。 */
  onToast?: (message: string, tone?: NovelDraftHistoryToastTone) => void;
}

type ViewMode = "list" | "detail";
type CompareMode = "current" | "previous";

function triggerTagStyle(
  trigger: NovelDraftHistoryTrigger,
  tokens: ReturnType<typeof useTheme>["tokens"],
): { backgroundColor: string; color: string } {
  switch (trigger) {
    case "manual":
      return { backgroundColor: tokens.okSoft, color: tokens.ok };
    case "before_send":
      return { backgroundColor: tokens.accentWash, color: tokens.accentText };
    case "before_restore":
      return { backgroundColor: tokens.warnSoft, color: tokens.warn };
    case "auto":
    default:
      return { backgroundColor: tokens.accentSoft, color: tokens.accentText };
  }
}

export function NovelDraftHistorySheet({
  visible,
  projectId,
  chapterId,
  currentTitle,
  currentContent,
  currentSavedAt,
  source,
  onClose,
  onRestore,
  onSaveAsNote,
  onToast,
}: NovelDraftHistorySheetProps) {
  const { tokens: themeTokens, scheme } = useTheme();
  const tokens = novelCompanionPalette(scheme, themeTokens);
  const insets = useWindowInsets();

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [versions, setVersions] = useState<NovelDraftHistoryVersion[]>([]);
  const [settings, setSettings] = useState<NovelDraftHistorySettings>({
    ...DEFAULT_DRAFT_HISTORY_SETTINGS,
  });

  const [view, setView] = useState<ViewMode>("list");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compareMode, setCompareMode] = useState<CompareMode>("current");

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tempSettings, setTempSettings] = useState<NovelDraftHistorySettings>({
    ...DEFAULT_DRAFT_HISTORY_SETTINGS,
  });
  const [confirmTarget, setConfirmTarget] = useState<NovelDraftHistoryVersion | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [capacityProblem, setCapacityProblem] = useState<string | null>(null);
  const [restoreProblem, setRestoreProblem] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const session = useRef({ projectId, chapterId, visible, epoch: 0 });
  if (session.current.projectId !== projectId || session.current.chapterId !== chapterId || session.current.visible !== visible) {
    session.current = { projectId, chapterId, visible, epoch: session.current.epoch + 1 };
  }
  const currentDraftRef = useRef({ currentTitle, currentContent });
  currentDraftRef.current = { currentTitle, currentContent };
  const confirmedRestore = useRef<{
    epoch: number; target: NovelDraftHistoryVersion; intent: NovelDraftHistoryRestoreIntent; currentSavedAt?: number;
  } | null>(null);
  function startBusy() {
    if (busyRef.current) return false;
    busyRef.current = true; setBusy(true);
    return true;
  }
  function finishBusy() {
    busyRef.current = false;
    if (mountedRef.current) setBusy(false);
  }
  function stillOpen(epoch: number) {
    return mountedRef.current && session.current.visible && session.current.epoch === epoch;
  }
  function restoreIntentCurrent(confirmed: NonNullable<typeof confirmedRestore.current>) {
    return stillOpen(confirmed.epoch) && !confirmed.intent.source?.permit.signal.aborted &&
      (currentDraftRef.current.currentTitle || "未命名章节") === confirmed.intent.currentTitle &&
      currentDraftRef.current.currentContent === confirmed.intent.currentContent;
  }
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flash = useCallback(
    (message: string, tone: NovelDraftHistoryToastTone = "success") => {
      setNotice(message);
      onToast?.(message, tone);
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      noticeTimer.current = setTimeout(() => setNotice(null), 2600);
    },
    [onToast],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    };
  }, []);

  const loadHistory = useCallback(async () => {
    if (!projectId || !chapterId) {
      setLoadError("缺少章节信息，无法读取本机历史");
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const [chapterVersions, savedSettings] = await Promise.all([
        getChapterDraftHistory(projectId, chapterId),
        getNovelDraftHistorySettings(),
      ]);
      setVersions(chapterVersions);
      setSettings(savedSettings);
    } catch {
      setLoadError("历史记录读取失败，请重试");
    } finally {
      setLoading(false);
    }
  }, [projectId, chapterId]);

  // 每次打开或切换章节时回到列表并重新读取；关闭后不保留上一章的选中态。
  useEffect(() => {
    if (!visible) return;
    setView("list");
    setSelectedId(null);
    setCompareMode("current");
    setSettingsOpen(false);
    setConfirmTarget(null);
    confirmedRestore.current = null;
    setCapacityProblem(null);
    setRestoreProblem(null);
    setNotice(null);
    void loadHistory();
  }, [visible, projectId, chapterId, loadHistory]);

  // 共享 Android 返回及按钮入口：恢复在途不能退出后继续编辑，再被旧响应覆盖。
  const handleRequestClose = useCallback(() => {
    if (busyRef.current) return;
    if (confirmTarget) { setConfirmTarget(null); confirmedRestore.current = null; return; }
    if (settingsOpen) { setSettingsOpen(false); return; }
    if (view === "detail") {
      setView("list");
      setSelectedId(null);
      return;
    }
    onClose();
  }, [view, onClose, confirmTarget, settingsOpen]);
  useEffect(() => {
    if (!visible || view !== "detail") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      handleRequestClose();
      return true;
    });
    return () => subscription.remove();
  }, [visible, view, handleRequestClose]);

  const currentVersion = useMemo<NovelDraftHistoryVersion>(
    () => ({
      id: CURRENT_DRAFT_HISTORY_ID,
      projectId,
      chapterId,
      title: currentTitle || "未命名章节",
      content: currentContent,
      savedAt: currentSavedAt ?? 0,
      trigger: "auto",
      wordCount: currentContent.replace(/\s/g, "").length,
      deltaWords: null,
      sentTag: false,
    }),
    [projectId, chapterId, currentTitle, currentContent, currentSavedAt],
  );

  const policySummary = useMemo(
    () => summarizeDraftHistoryPolicy(settings, versions),
    [settings, versions],
  );
  const capacityNote = useMemo(() => draftHistoryCapacityNote(settings), [settings]);

  const selectedVersion = useMemo<NovelDraftHistoryVersion | null>(() => {
    if (!selectedId) return null;
    if (selectedId === CURRENT_DRAFT_HISTORY_ID) return currentVersion;
    return versions.find((v) => v.id === selectedId) ?? null;
  }, [selectedId, versions, currentVersion]);

  const compare = useMemo(() => {
    if (!selectedVersion) return null;
    if (compareMode === "current") {
      // 当前稿与自身对比没有意义：直接展示全文。
      if (selectedVersion.id === CURRENT_DRAFT_HISTORY_ID) return null;
      return diffDraftHistoryLines(selectedVersion.content, currentContent);
    }
    const older = getOlderDraftVersion(versions, selectedVersion.id);
    if (!older) return null;
    return diffDraftHistoryLines(older.content, selectedVersion.content);
  }, [selectedVersion, compareMode, versions, currentContent]);

  const compareOlder = useMemo(() => {
    if (!selectedVersion || compareMode !== "previous") return null;
    return getOlderDraftVersion(versions, selectedVersion.id);
  }, [selectedVersion, compareMode, versions]);

  const restoreValidation = useMemo(
    () => validateDraftHistoryRestore(selectedVersion, currentContent),
    [selectedVersion, currentContent],
  );
  const canRestore =
    !!selectedVersion &&
    selectedVersion.id !== CURRENT_DRAFT_HISTORY_ID &&
    restoreValidation.ok;

  const openDetail = (id: string) => {
    if (busyRef.current) return;
    setRestoreProblem(null);
    setSelectedId(id);
    setCompareMode("current");
    setView("detail");
  };

  const handleManualSnapshot = async () => {
    if (busyRef.current) return;
    if (!currentContent.trim()) {
      flash("正文为空，暂不生成留痕", "info");
      return;
    }
    if (!startBusy()) return;
    const epoch = session.current.epoch;
    try {
      const result = await recordNovelDraftHistoryVersion({
        projectId,
        chapterId,
        title: currentTitle || "未命名章节",
        content: currentContent,
        trigger: "manual",
        settings,
        source,
      });
      if (!stillOpen(epoch)) return;
      if (result.added) {
        setCapacityProblem(null);
        setVersions(result.versions);
        flash("已手动留痕");
      } else if (result.reason === "duplicate") {
        setCapacityProblem(null);
        flash("内容与最近版本一致，无需重复留痕", "info");
      } else if (result.reason === "protected_history") {
        const message = draftHistoryProtectionMessage(result.settings.maxVersions);
        setCapacityProblem(message);
        flash(message, "info");
      } else {
        flash("留痕失败，请稍后重试", "error");
      }
    } catch {
      if (stillOpen(epoch)) flash("留痕失败，请稍后重试", "error");
    } finally {
      finishBusy();
    }
  };

  const openRestoreConfirmation = () => {
    if (!selectedVersion || !canRestore || busyRef.current) return;
    confirmedRestore.current = { epoch: session.current.epoch, target: selectedVersion,
      intent: { projectId, chapterId, currentTitle: currentTitle || "未命名章节", currentContent, source }, currentSavedAt };
    setRestoreProblem(null);
    setConfirmTarget(selectedVersion);
  };
  const handleConfirmRestore = async () => {
    const confirmed = confirmedRestore.current;
    if (!confirmTarget || !confirmed || busyRef.current) return;
    const changed = () => {
      if (!stillOpen(confirmed.epoch)) return;
      const message = "当前草稿、来源或所选版本已变化，未恢复所选版本；请重新核对后再试。";
      setRestoreProblem(message);
      setConfirmTarget(null);
      flash(message, "error");
    };
    if (!restoreIntentCurrent(confirmed) || confirmed.target.id !== confirmTarget.id) { changed(); return; }
    if (!startBusy()) return;
    const { intent, target } = confirmed;
    try {
      const result = await restoreNovelDraftHistoryVersion({
        projectId: intent.projectId,
        chapterId: intent.chapterId,
        targetId: target.id,
        expectedTarget: target,
        currentTitle: intent.currentTitle,
        currentContent: intent.currentContent,
        currentSavedAt: confirmed.currentSavedAt,
        settings,
        source: intent.source,
      });
      if (!restoreIntentCurrent(confirmed)) { changed(); return; }
      if (!result.ok || !result.target) {
        const message = result.reason ?? "恢复失败，请稍后重试";
        setRestoreProblem(message);
        flash(message, "error");
        setConfirmTarget(null);
        return;
      }
      // The same version ID must also match the content actually previewed.
      if (result.target.id !== target.id || result.target.projectId !== intent.projectId ||
          result.target.chapterId !== intent.chapterId || result.target.title !== target.title ||
          result.target.content !== target.content || result.target.savedAt !== target.savedAt) { changed(); return; }
      await onRestore(result.target.title, result.target.content, intent);
      if (!stillOpen(confirmed.epoch)) return;
      setVersions(result.versions);
      setRestoreProblem(null);
      setConfirmTarget(null);
      setView("list");
      setSelectedId(null);
      flash(
        result.backup
          ? "已恢复所选版本，恢复前草稿已备份"
          : "已恢复所选版本",
        "success",
      );
    } catch {
      if (stillOpen(confirmed.epoch)) {
        const message = "恢复未正常完成，请重新核对当前稿与恢复前备份后重试";
        setRestoreProblem(message);
        setConfirmTarget(null);
        flash(message, "error");
      }
    } finally {
      finishBusy();
    }
  };

  const handleSaveAsNote = async () => {
    if (!selectedVersion || !startBusy()) return;
    const noteTitle = buildDraftHistoryNoteTitle(selectedVersion, currentTitle);
    const noteBody = buildDraftHistoryNoteBody(selectedVersion);
    try {
      await onSaveAsNote(noteTitle, noteBody);
      flash(`已另存为笔记：${noteTitle}`);
    } catch {
      flash("另存为笔记失败，请稍后重试", "error");
    } finally {
      finishBusy();
    }
  };

  const openSettings = () => {
    if (busyRef.current) return;
    setTempSettings({ ...settings });
    setSettingsOpen(true);
  };

  const handleSaveSettings = async () => {
    if (!startBusy()) return;
    try {
      const normalized = normalizeDraftHistorySettings(tempSettings);
      const saved = await saveNovelDraftHistorySettings(normalized);
      setSettings(saved);
      setCapacityProblem(null);
      setSettingsOpen(false);
      flash("保留设置已保存");
    } catch {
      flash("设置保存失败，请稍后重试", "error");
    } finally {
      finishBusy();
    }
  };

  if (!visible) return null;

  const renderTime = (savedAt: number) =>
    formatDraftHistoryTime(savedAt) || "时间未知";

  const renderVersionCard = (
    version: NovelDraftHistoryVersion,
    isCurrent: boolean,
  ) => {
    const delta = isCurrent
      ? getDraftHistoryDelta(versions, CURRENT_DRAFT_HISTORY_ID, currentContent)
      : getDraftHistoryDelta(versions, version.id);
    const deltaColor =
      delta != null && delta > 0
        ? tokens.ok
        : delta != null && delta < 0
          ? tokens.danger
          : tokens.faint;
    const tagStyle = triggerTagStyle(version.trigger, tokens);

    return (
      <Pressable
        key={version.id}
        accessibilityRole="button"
        accessibilityLabel={`查看版本：${renderTime(version.savedAt)}`}
        onPress={() => openDetail(version.id)}
        style={({ pressed }) => [
          styles.versionCard,
          {
            backgroundColor: tokens.card,
            borderColor: isCurrent ? tokens.accent : tokens.cardBorder,
            opacity: pressed ? 0.85 : 1,
          },
          isCurrent ? styles.versionCardCurrent : null,
        ]}
      >
        <View style={styles.versionTop}>
          <Text style={[styles.versionTime, { color: tokens.text }]}>
            {renderTime(version.savedAt)}
          </Text>
          {isCurrent ? (
            <View style={[styles.tag, { backgroundColor: tokens.accentFill }]}>
              <Text style={[styles.tagText, { color: tokens.onAccent }]}>当前</Text>
            </View>
          ) : (
            <View style={[styles.tag, { backgroundColor: tagStyle.backgroundColor }]}>
              <Text style={[styles.tagText, { color: tagStyle.color }]}>
                {DRAFT_HISTORY_TRIGGER_LABELS[version.trigger]}
              </Text>
            </View>
          )}
          {version.sentTag ? (
            <View style={[styles.tag, styles.sentTag, { backgroundColor: tokens.okSoft, borderColor: tokens.okBorder }]}>
              <AppIcon name="send" size={11} color={tokens.ok} />
              <Text style={[styles.tagText, { color: tokens.ok }]}>已提交发送</Text>
            </View>
          ) : null}
          <Text style={[styles.delta, { color: deltaColor }]}>
            {formatDraftDelta(delta)}
          </Text>
        </View>
        <Text
          numberOfLines={2}
          style={[styles.versionSummary, { color: tokens.textSoft }]}
        >
          {draftHistoryFirstLine(version.content)}
        </Text>
        <View style={styles.versionFoot}>
          <Text style={[styles.versionChars, { color: tokens.faint }]}>
            {version.wordCount} 字
          </Text>
          <View style={styles.openHint}>
            <Text style={[styles.openHintText, { color: tokens.accentText }]}>
              查看 / 对比
            </Text>
            <AppIcon name="chevronRight" size={13} color={tokens.accentText} />
          </View>
        </View>
      </Pressable>
    );
  };

  const renderList = () => (
    <>
      <View style={[styles.nav, { borderBottomColor: tokens.separator }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭本机草稿历史"
          onPress={handleRequestClose}
          disabled={busy}
          style={styles.navButton}
        >
          <AppIcon name="back" size={20} color={tokens.text} />
        </Pressable>
        <Text style={[styles.navTitle, { color: tokens.text }]} numberOfLines={1}>
          本机草稿历史
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开保留设置"
          onPress={openSettings}
          style={styles.navButton}
        >
          <AppIcon name="settings" size={20} color={tokens.textSoft} />
        </Pressable>
      </View>

      {loading ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="small" color={tokens.accent} />
          <Text style={[styles.centerText, { color: tokens.muted }]}>正在读取本机历史…</Text>
        </View>
      ) : loadError ? (
        <View style={styles.centerState}>
          <Text style={[styles.emptyTitle, { color: tokens.textSoft }]}>{loadError}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重试读取历史"
            onPress={loadHistory}
            style={[styles.retryButton, { borderColor: tokens.cardBorderStrong }]}
          >
            <Text style={[styles.retryText, { color: tokens.accentText }]}>重试</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <View
            style={[
              styles.policyCard,
              { backgroundColor: tokens.accentWash, borderColor: tokens.accentSoft },
            ]}
          >
            <View style={styles.policyTitleRow}>
              <AppIcon name="clock" size={15} color={tokens.accentText} />
              <Text style={[styles.policyTitle, { color: tokens.accentText }]}>保留策略</Text>
            </View>
            <Text style={[styles.policySummary, { color: tokens.textSoft }]}>
              {policySummary}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="保留设置"
              onPress={openSettings}
              hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
              style={styles.inlineSettings}
            >
              <Text style={[styles.inlineSettingsText, { color: tokens.accentText }]}>
                保留设置
              </Text>
              <AppIcon name="settings" size={13} color={tokens.accentText} />
            </Pressable>
            <Text style={[styles.policyCap, { color: tokens.muted }]}>{capacityNote}</Text>
            {capacityProblem ? <Text accessibilityRole="alert" style={[styles.policyCap, { color: tokens.warn }]}>{capacityProblem}</Text> : null}
          </View>

          <View style={styles.listBar}>
            <View style={styles.listBarText}>
              <Text style={[styles.listTitle, { color: tokens.text }]}>版本记录</Text>
              <Text style={[styles.listSub, { color: tokens.faint }]}>
                仅保存在本机 · 不进入同步
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="手动留痕"
              onPress={handleManualSnapshot}
              disabled={busy}
              style={({ pressed }) => [
                styles.manualButton,
                {
                  backgroundColor: tokens.card,
                  borderColor: tokens.cardBorderStrong,
                  opacity: pressed || busy ? 0.6 : 1,
                },
              ]}
            >
              <AppIcon name="clock" size={15} color={tokens.accentText} />
              <Text style={[styles.manualText, { color: tokens.accentText }]}>手动留痕</Text>
            </Pressable>
          </View>

          {versions.length === 0 ? (
            <View style={styles.emptyState}>
              <View style={[styles.emptyIcon, { backgroundColor: tokens.track }]}>
                <AppIcon name="clock" size={28} color={tokens.faint} />
              </View>
              <Text style={[styles.emptyTitle, { color: tokens.textSoft }]}>
                首次写稿，暂无历史版本
              </Text>
              <Text style={[styles.emptyBody, { color: tokens.muted }]}>
                自动保存、手动留痕、发送到电脑前与恢复前备份都会按时间记录在这里。
                {"\n"}
                历史只保存在这台手机，不会进入同步队列。
              </Text>
            </View>
          ) : (
            <View style={styles.versionList}>
              {renderVersionCard(currentVersion, true)}
              {versions.map((version) => renderVersionCard(version, false))}
            </View>
          )}
        </ScrollView>
      )}
    </>
  );

  const renderDetail = () => {
    if (!selectedVersion) {
      return (
        <>
          <View style={[styles.nav, { borderBottomColor: tokens.separator }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="返回版本列表"
              onPress={handleRequestClose} disabled={busy}
              style={styles.navButton}
            >
              <AppIcon name="back" size={20} color={tokens.text} />
            </Pressable>
            <Text style={[styles.navTitle, { color: tokens.text }]}>版本详情</Text>
            <View style={styles.navButton} />
          </View>
          <View style={styles.centerState}>
            <Text style={[styles.centerText, { color: tokens.muted }]}>版本不存在或已被清理</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="返回版本列表"
              onPress={handleRequestClose} disabled={busy}
              style={[styles.retryButton, { borderColor: tokens.cardBorderStrong }]}
            >
              <Text style={[styles.retryText, { color: tokens.accentText }]}>返回列表</Text>
            </Pressable>
          </View>
        </>
      );
    }

    const isCurrent = selectedVersion.id === CURRENT_DRAFT_HISTORY_ID;
    const tagStyle = triggerTagStyle(selectedVersion.trigger, tokens);
    const showFullDocument =
      compareMode === "current" && isCurrent;
    const showNoPrevious =
      compareMode === "previous" && !compareOlder;

    return (
      <>
        <View style={[styles.nav, { borderBottomColor: tokens.separator }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回版本列表"
            onPress={handleRequestClose} disabled={busy}
            style={styles.navButton}
          >
            <AppIcon name="back" size={20} color={tokens.text} />
          </Pressable>
          <Text style={[styles.navTitle, { color: tokens.text }]} numberOfLines={1}>
            版本详情
          </Text>
          <View style={styles.navButton} />
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {restoreProblem ? (
            <View accessibilityLabel="恢复失败说明" accessibilityRole="alert" style={[styles.explainBox, { backgroundColor: tokens.track }]}>
              <Text style={[styles.explainText, { color: tokens.danger }]}>{restoreProblem}</Text>
            </View>
          ) : null}
          <View
            style={[styles.segment, { backgroundColor: tokens.track }]}
            accessibilityRole="tablist"
          >
            {(
              [
                { key: "current", label: "与当前对比" },
                { key: "previous", label: "与上一版对比" },
              ] as const
            ).map((tab) => {
              const active = compareMode === tab.key;
              return (
                <Pressable
                  key={tab.key}
                  accessibilityRole="tab"
                  accessibilityLabel={tab.label}
                  accessibilityState={{ selected: active }}
                  onPress={() => setCompareMode(tab.key)}
                  style={[
                    styles.segmentButton,
                    active ? { backgroundColor: tokens.card } : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentText,
                      { color: active ? tokens.accentText : tokens.muted },
                    ]}
                  >
                    {tab.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View
            style={[
              styles.metaCard,
              { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
            ]}
          >
            <View style={styles.metaRow}>
              <Text style={[styles.metaTime, { color: tokens.text }]}>
                {renderTime(selectedVersion.savedAt)}
              </Text>
              {isCurrent ? (
                <View style={[styles.tag, { backgroundColor: tokens.accentFill }]}>
                  <Text style={[styles.tagText, { color: tokens.onAccent }]}>当前</Text>
                </View>
              ) : (
                <View style={[styles.tag, { backgroundColor: tagStyle.backgroundColor }]}>
                  <Text style={[styles.tagText, { color: tagStyle.color }]}>
                    {DRAFT_HISTORY_TRIGGER_LABELS[selectedVersion.trigger]}
                  </Text>
                </View>
              )}
              {selectedVersion.sentTag ? (
                <View style={[styles.tag, { backgroundColor: tokens.okSoft }]}>
                  <AppIcon name="send" size={11} color={tokens.ok} />
                  <Text style={[styles.tagText, { color: tokens.ok }]}>已提交发送</Text>
                </View>
              ) : null}
            </View>
            <Text style={[styles.compareLabel, { color: tokens.muted }]}>
              {compareMode === "current"
                ? isCurrent
                  ? "当前草稿全文"
                  : "绿色为当前草稿新增 / 改写的行，红色为该版本中被删除或替换的行"
                : compareOlder
                  ? `与上一版对比（${renderTime(compareOlder.savedAt)} → ${renderTime(
                      selectedVersion.savedAt,
                    )}）`
                  : "这是最早的一个版本，没有更早的版本可对比"}
            </Text>
          </View>

          {!showFullDocument && !showNoPrevious && compare ? (
            <>
              <View style={styles.statsRow}>
                <View
                  style={[
                    styles.statPill,
                    { backgroundColor: tokens.okSoft, borderColor: tokens.okSoft },
                  ]}
                >
                  <Text style={[styles.statNumber, { color: tokens.ok }]}>
                    {compare.addedLines}
                  </Text>
                  <Text style={[styles.statLabel, { color: tokens.ok }]}>新增行</Text>
                </View>
                <View
                  style={[
                    styles.statPill,
                    { backgroundColor: tokens.dangerSoft, borderColor: tokens.dangerSoft },
                  ]}
                >
                  <Text style={[styles.statNumber, { color: tokens.danger }]}>
                    {compare.removedLines}
                  </Text>
                  <Text style={[styles.statLabel, { color: tokens.danger }]}>删除行</Text>
                </View>
                <View
                  style={[
                    styles.statPill,
                    { backgroundColor: tokens.accentWash, borderColor: tokens.accentSoft },
                  ]}
                >
                  <Text style={[styles.statNumber, { color: tokens.accentText }]}>
                    {compare.changedLines}
                  </Text>
                  <Text style={[styles.statLabel, { color: tokens.accentText }]}>改写行</Text>
                </View>
              </View>

              <View
                style={[
                  styles.diffDoc,
                  { backgroundColor: tokens.card, borderColor: tokens.cardBorder },
                ]}
              >
                {compare.ops.map((op, index) => {
                  const mark = op.type === "added" ? "+" : op.type === "removed" ? "−" : " ";
                  const bg =
                    op.type === "added"
                      ? tokens.okSoft
                      : op.type === "removed"
                        ? tokens.dangerSoft
                        : "transparent";
                  const color =
                    op.type === "added"
                      ? tokens.ok
                      : op.type === "removed"
                        ? tokens.danger
                        : tokens.textSoft;
                  return (
                    <View key={index} style={[styles.diffLine, { backgroundColor: bg }]}>
                      <Text style={[styles.diffMark, { color }]}>{mark}</Text>
                      <Text style={[styles.diffText, { color }]}>
                        {op.text.length > 0 ? op.text : " "}
                      </Text>
                    </View>
                  );
                })}
              </View>

              <Text style={[styles.diffTip, { color: tokens.muted }]}>
                字数变化 {compare.wordDelta >= 0 ? "+" : ""}
                {compare.wordDelta} 字；行级对比按整段 / 整行计算，段内个别字改动不会逐字标红。
              </Text>
            </>
          ) : showNoPrevious ? (
            <View style={[styles.detailDoc, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]}>
              <Text style={[styles.detailText, { color: tokens.text }]}>
                {selectedVersion.content}
              </Text>
            </View>
          ) : (
            <View style={[styles.detailDoc, { backgroundColor: tokens.card, borderColor: tokens.cardBorder }]}>
              <Text style={[styles.detailText, { color: tokens.text }]}>
                {selectedVersion.content}
              </Text>
            </View>
          )}
        </ScrollView>

        <View
          style={[
            styles.footer,
            {
              backgroundColor: tokens.sheet,
              borderTopColor: tokens.separator,
              paddingBottom: insets.bottom + space.sm,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="另存为笔记"
            onPress={handleSaveAsNote}
            disabled={busy}
            style={({ pressed }) => [
              styles.footerButton,
              styles.secondaryButton,
              {
                backgroundColor: tokens.track,
                opacity: pressed || busy ? 0.6 : 1,
              },
            ]}
          >
            <AppIcon name="note" size={17} color={tokens.textSoft} />
            <Text style={[styles.secondaryText, { color: tokens.textSoft }]}>另存为笔记</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              isCurrent
                ? "当前已是最新"
                : canRestore
                  ? "恢复此版本"
                  : restoreValidation.reason ?? "无法恢复此版本"
            }
            onPress={openRestoreConfirmation}
            disabled={!canRestore || busy}
            style={({ pressed }) => [
              styles.footerButton,
              {
                backgroundColor: canRestore ? tokens.accentFill : tokens.track,
                opacity: pressed && canRestore ? 0.85 : 1,
              },
            ]}
          >
            <AppIcon
              name="refresh"
              size={17}
              color={canRestore ? tokens.onAccent : tokens.faint}
            />
            <Text
              style={[
                styles.primaryText,
                { color: canRestore ? tokens.onAccent : tokens.faint },
              ]}
            >
              {isCurrent
                ? "当前已是最新"
                : canRestore
                  ? "恢复此版本…"
                  : restoreValidation.reason ?? "无法恢复"}
            </Text>
          </Pressable>
        </View>
      </>
    );
  };

  const renderSettingsPanel = () => (
    <View style={styles.panelLayer} pointerEvents="box-none">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭保留设置"
        style={[styles.scrim, { backgroundColor: tokens.overlay }]}
        onPress={() => !busy && setSettingsOpen(false)}
      />
      <View
        style={[
          styles.bottomPanel,
          {
            backgroundColor: tokens.sheet,
            borderColor: tokens.cardBorder,
            paddingBottom: insets.bottom + space.sm,
          },
        ]}
      >
        <View style={[styles.grabber, { backgroundColor: tokens.track }]} />
        <Text style={[styles.sheetTitle, { color: tokens.text }]}>保留设置</Text>
        <ScrollView style={styles.panelScroll} showsVerticalScrollIndicator={false}>
          <Text style={[styles.setLabel, { color: tokens.text }]}>自动留痕频率</Text>
          <View style={styles.optionRowFour}>
            {DRAFT_HISTORY_INTERVAL_OPTIONS.map((value) => {
              const active = tempSettings.autoIntervalMin === value;
              return (
                <Pressable
                  key={value}
                  accessibilityRole="button"
                  accessibilityLabel={value === 0 ? "关闭自动留痕" : `每 ${value} 分钟自动留痕`}
                  accessibilityState={{ selected: active }}
                  onPress={() =>
                    setTempSettings((prev) => ({ ...prev, autoIntervalMin: value }))
                  }
                  style={[
                    styles.optionPill,
                    {
                      backgroundColor: active ? tokens.accentSoft : tokens.bg,
                      borderColor: active ? tokens.accent : tokens.cardBorderStrong,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.optionText,
                      { color: active ? tokens.accentText : tokens.textSoft },
                    ]}
                  >
                    {value === 0 ? "关闭" : `每 ${value} 分钟`}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.setLabel, styles.setLabelSecond, { color: tokens.text }]}>
            最多保留版本
          </Text>
          <View style={styles.optionRowThree}>
            {DRAFT_HISTORY_MAX_OPTIONS.map((value) => {
              const active = tempSettings.maxVersions === value;
              return (
                <Pressable
                  key={value}
                  accessibilityRole="button"
                  accessibilityLabel={`最多保留 ${value} 个版本`}
                  accessibilityState={{ selected: active }}
                  onPress={() =>
                    setTempSettings((prev) => ({ ...prev, maxVersions: value }))
                  }
                  style={[
                    styles.optionPill,
                    {
                      backgroundColor: active ? tokens.accentSoft : tokens.bg,
                      borderColor: active ? tokens.accent : tokens.cardBorderStrong,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.optionText,
                      { color: active ? tokens.accentText : tokens.textSoft },
                    ]}
                  >
                    {value} 个
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={[styles.explainBox, { backgroundColor: tokens.track }]}>
            <Text style={[styles.explainText, { color: tokens.textSoft }]}>
              <Text style={{ fontWeight: "700" }}>关闭自动留痕后：</Text>
              仍会保留手动留痕、发送到电脑前快照与恢复前备份；这些关键版本不受频率开关影响，但同样遵守保留上限，不能安全保留时不会自动删除旧历史。
            </Text>
          </View>

          <View
            style={[
              styles.previewBox,
              { backgroundColor: tokens.accentWash, borderColor: tokens.accentSoft },
            ]}
          >
            <Text style={[styles.previewText, { color: tokens.accentText }]}>
              {summarizeDraftHistoryPolicy(tempSettings)}
            </Text>
          </View>
        </ScrollView>

        <View style={styles.sheetActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="取消设置"
            onPress={() => setSettingsOpen(false)}
            disabled={busy}
            style={({ pressed }) => [
              styles.sheetButton,
              { backgroundColor: tokens.track, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Text style={[styles.sheetCancelText, { color: tokens.text }]}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="保存保留设置"
            onPress={handleSaveSettings}
            disabled={busy}
            style={({ pressed }) => [
              styles.sheetButton,
              { backgroundColor: tokens.accentFill, opacity: pressed || busy ? 0.7 : 1 },
            ]}
          >
            {busy ? (
              <ActivityIndicator size="small" color={tokens.onAccent} />
            ) : (
              <Text style={[styles.sheetConfirmText, { color: tokens.onAccent }]}>保存</Text>
            )}
          </Pressable>
        </View>
      </View>
    </View>
  );

  const renderRestorePanel = () => {
    if (!confirmTarget) return null;
    return (
      <View style={styles.panelLayer} pointerEvents="box-none">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="取消恢复"
          style={[styles.scrim, { backgroundColor: tokens.overlay }]}
          onPress={() => !busy && setConfirmTarget(null)}
        />
        <View
          style={[
            styles.bottomPanel,
            {
              backgroundColor: tokens.sheet,
              borderColor: tokens.cardBorder,
              paddingBottom: insets.bottom + space.sm,
            },
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: tokens.track }]} />
          <Text style={[styles.sheetTitle, { color: tokens.text }]}>恢复此版本？</Text>
          <Text style={[styles.restoreMessage, { color: tokens.textSoft }]}>
            将把 {renderTime(confirmTarget.savedAt)} 的版本恢复为当前草稿。
          </Text>
          <View style={[styles.warnBox, { backgroundColor: tokens.warnSoft, borderColor: tokens.warnSoft }]}>
            <AppIcon name="warning" size={16} color={tokens.warn} />
            <Text style={[styles.warnText, { color: tokens.warn }]}>
              当前草稿会先自动备份为一个「恢复前备份」历史版本，再恢复所选版本；原版本不会被删除，可随时再次找回。
            </Text>
          </View>
          <View style={styles.sheetActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="取消恢复"
              onPress={() => setConfirmTarget(null)}
              disabled={busy}
              style={({ pressed }) => [
                styles.sheetButton,
                { backgroundColor: tokens.track, opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <Text style={[styles.sheetCancelText, { color: tokens.text }]}>取消</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="确认恢复"
              onPress={handleConfirmRestore}
              disabled={busy}
              style={({ pressed }) => [
                styles.sheetButton,
                { backgroundColor: tokens.accentFill, opacity: pressed || busy ? 0.7 : 1 },
              ]}
            >
              {busy ? (
                <ActivityIndicator size="small" color={tokens.onAccent} />
              ) : (
                <Text style={[styles.sheetConfirmText, { color: tokens.onAccent }]}>
                  确认恢复
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </View>
    );
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={handleRequestClose}
    >
      <View style={[styles.root, { backgroundColor: tokens.bg }]}>
        {view === "list" ? renderList() : renderDetail()}

        {settingsOpen ? renderSettingsPanel() : null}
        {confirmTarget ? renderRestorePanel() : null}

        {notice ? (
          <View pointerEvents="none" style={styles.toastLayer}>
            <View style={[styles.toast, { backgroundColor: tokens.ink }]}>
              <Text style={[styles.toastText, { color: tokens.onInk }]}>{notice}</Text>
            </View>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  nav: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  navButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  navTitle: {
    flex: 1,
    minWidth: 0,
    textAlign: "center",
    fontSize: font.section,
    fontWeight: "700",
  },
  scroll: { flex: 1, minHeight: 0 },
  scrollContent: { padding: space.lg, paddingBottom: space.section },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.xl,
    gap: space.md,
  },
  centerText: { fontSize: font.meta, textAlign: "center" },
  retryButton: {
    minHeight: 44,
    paddingHorizontal: space.lg,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  retryText: { fontSize: font.meta, fontWeight: "700" },

  policyCard: {
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.md,
    marginBottom: space.md,
  },
  policyTitleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  policyTitle: { fontSize: font.label, fontWeight: "800" },
  policySummary: {
    marginTop: 6,
    fontSize: font.meta,
    lineHeight: 20,
    fontWeight: "600",
  },
  inlineSettings: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
    minHeight: 44,
    marginTop: 2,
    paddingHorizontal: 4,
    marginLeft: -4,
  },
  inlineSettingsText: { fontSize: font.meta, fontWeight: "800" },
  policyCap: { marginTop: 6, fontSize: font.label, lineHeight: 18 },

  listBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    marginBottom: space.sm,
    paddingHorizontal: 2,
  },
  listBarText: { flex: 1, minWidth: 0 },
  listTitle: { fontSize: font.body, fontWeight: "800" },
  listSub: { marginTop: 2, fontSize: font.label },
  manualButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  manualText: { fontSize: font.meta, fontWeight: "800" },

  versionList: { gap: 9 },
  versionCard: {
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.md,
  },
  versionCardCurrent: { borderWidth: 1.5 },
  versionTop: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  versionTime: { fontSize: font.meta, fontWeight: "800" },
  tag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  sentTag: { borderWidth: 1 },
  tagText: { fontSize: font.label, fontWeight: "800", lineHeight: 16 },
  delta: {
    marginLeft: "auto",
    fontSize: font.label,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  versionSummary: {
    marginTop: 6,
    fontSize: font.meta,
    lineHeight: 20,
  },
  versionFoot: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: space.sm,
  },
  versionChars: { fontSize: font.label, fontWeight: "700" },
  openHint: {
    marginLeft: "auto",
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    minHeight: 32,
  },
  openHintText: { fontSize: font.label, fontWeight: "800" },

  emptyState: { alignItems: "center", paddingVertical: 56, paddingHorizontal: space.xl },
  emptyIcon: {
    width: 66,
    height: 66,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space.md,
  },
  emptyTitle: { fontSize: font.body, fontWeight: "800", textAlign: "center" },
  emptyBody: {
    marginTop: space.sm,
    fontSize: font.meta,
    lineHeight: 21,
    textAlign: "center",
  },

  segment: {
    flexDirection: "row",
    padding: 3,
    borderRadius: radius.control,
    marginBottom: space.md,
  },
  segmentButton: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.control - 2,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentText: { fontSize: font.meta, fontWeight: "800" },

  metaCard: {
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.md,
    marginBottom: space.md,
  },
  metaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  metaTime: { fontSize: font.body, fontWeight: "800" },
  compareLabel: { marginTop: 6, fontSize: font.label, lineHeight: 18 },

  statsRow: { flexDirection: "row", gap: space.sm, marginBottom: space.md },
  statPill: {
    flex: 1,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 9,
    alignItems: "center",
  },
  statNumber: { fontSize: font.section, fontWeight: "800", lineHeight: 22 },
  statLabel: { fontSize: font.label, fontWeight: "700", marginTop: 1 },

  diffDoc: {
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
    overflow: "hidden",
  },
  diffLine: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: space.md,
    paddingVertical: 3,
  },
  diffMark: { width: 18, fontWeight: "800", textAlign: "center" },
  diffText: { flex: 1, minWidth: 0, fontSize: font.meta, lineHeight: 22 },
  diffTip: { marginTop: space.sm, fontSize: font.label, lineHeight: 18 },

  detailDoc: {
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.md,
  },
  detailText: { fontSize: font.reading, lineHeight: 28 },

  footer: {
    flexDirection: "row",
    gap: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
  },
  footerButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: radius.control,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: space.md,
  },
  secondaryButton: { borderWidth: StyleSheet.hairlineWidth },
  secondaryText: { fontSize: font.body, fontWeight: "800" },
  primaryText: { fontSize: font.body, fontWeight: "800" },

  panelLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: "flex-end",
  },
  scrim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  bottomPanel: {
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
    paddingHorizontal: space.lg,
    paddingTop: 0,
    maxHeight: "82%",
  },
  grabber: {
    width: 38,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginTop: 8,
    marginBottom: space.sm,
  },
  sheetTitle: {
    fontSize: font.section,
    fontWeight: "800",
    textAlign: "center",
    marginBottom: space.sm,
  },
  panelScroll: { flexGrow: 0 },
  setLabel: { fontSize: font.meta, fontWeight: "800", marginBottom: space.sm },
  setLabelSecond: { marginTop: space.md },
  optionRowFour: { flexDirection: "row", gap: 8 },
  optionRowThree: { flexDirection: "row", gap: 8 },
  optionPill: {
    flex: 1,
    minHeight: 46,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  optionText: { fontSize: font.label, fontWeight: "800", textAlign: "center" },
  explainBox: {
    borderRadius: radius.control,
    padding: space.md,
    marginTop: space.md,
  },
  explainText: { fontSize: font.label, lineHeight: 19 },
  previewBox: {
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.md,
    marginTop: space.sm,
  },
  previewText: { fontSize: font.label, lineHeight: 19, fontWeight: "700" },
  sheetActions: { flexDirection: "row", gap: space.sm, marginTop: space.md },
  sheetButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetCancelText: { fontSize: font.body, fontWeight: "800" },
  sheetConfirmText: { fontSize: font.body, fontWeight: "800" },

  restoreMessage: { fontSize: font.meta, lineHeight: 21, textAlign: "center" },
  warnBox: {
    flexDirection: "row",
    gap: 8,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.md,
    marginTop: space.md,
  },
  warnText: { flex: 1, minWidth: 0, fontSize: font.label, lineHeight: 19 },

  toastLayer: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 96,
    alignItems: "center",
    paddingHorizontal: space.xl,
  },
  toast: {
    maxWidth: 320,
    borderRadius: radius.chip,
    paddingHorizontal: space.lg,
    paddingVertical: 11,
  },
  toastText: { fontSize: font.meta, lineHeight: 19, textAlign: "center" },
});
