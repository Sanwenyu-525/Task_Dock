// 本章审校意见面板（功能 G）：只读展示电脑端审校问题 / 连续性发现。
// 列表按严重程度排序，状态三态（待修改 / 已回传待复核 / 已解决）；
// 详情支持「在正文定位」「在草稿中修改」；已解决意见不可再修改。
// 手机端不提供关闭、删除、标记解决；seen 比较用于「有 N 条更新」提示。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import {
  diffReviewSeen,
  filterChapterReviewIssues,
  formatCompanionTime,
  mapReviewIssueType,
  mapReviewSeverity,
  normalizeEvidenceKey,
  sortReviewIssues,
  deriveReviewPhoneStatus,
  REVIEW_STATUS_LABEL,
  type CompanionData,
  type CompanionReviewIssue,
  type ReviewPhoneStatus,
  type ReviewSeenMap,
} from "../lib/novelCompanion";
import { novelCompanionPalette } from "../theme/novelCompanionPalette";
import { readerSheetScrollTarget } from "../lib/useReaderSheetScroll";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { AppIcon } from "./icons/AppIcon";
import { BottomSheet } from "./BottomSheet";

export interface NovelReviewSheetProps {
  visible: boolean;
  /** The Reader owns this exact source generation. */
  sourceSignal?: AbortSignal;
  onClose: () => void;
  chapterId?: string | null;
  chapterTitle?: string;
  data: CompanionData | null;
  /** 本机 outbox 已关联的审校 issue id 集合（已回传待复核） */
  returnedIssueIds?: ReadonlySet<string>;
  /** Original submission receipts, not authoritative resolution of individual issues. */
  receiptHistory?: import("react").ReactNode;
  returnedStatusVerified?:boolean;
  readStatus?:"loading"|"ready"|"error";
  onRetryRead?:()=>void;
  /** 本机已见指纹；null=尚未初始化，不弹更新横幅 */
  seen?: ReviewSeenMap | null;
  /** 点「更新」：父组件把当前全部意见写入 seen */
  onAckSeen?: () => void;
  /** 从段落边注打开时直接定位到该意见 */
  initialIssueId?: string | null;
  /** 在正文定位（父组件关面板、滚动、高亮） */
  onLocateIssue?: (issue: CompanionReviewIssue) => void;
  /** 进入编辑器并携带审校上下文 */
  onEditIssue?: (issue: CompanionReviewIssue) => void;
}

export function NovelReviewSheet({
  visible,
  sourceSignal,
  onClose,
  chapterId,
  chapterTitle,
  data,
  returnedIssueIds,
  receiptHistory,
  returnedStatusVerified=true,
  readStatus="ready",
  onRetryRead,
  seen,
  onAckSeen,
  initialIssueId,
  onLocateIssue,
  onEditIssue,
}: NovelReviewSheetProps) {
  const { tokens: theme, scheme } = useTheme();
  const tokens = novelCompanionPalette(scheme, theme);
  type ListOwner = {
    projectId: string | null; chapterId: string | null; signal?: AbortSignal; offset: number;
  };
  const listOwner = useRef<ListOwner>({ projectId: data?.projectId ?? null, chapterId: chapterId ?? null, signal: sourceSignal, offset: 0 });
  const ownerProject = data?.projectId ?? (readStatus !== "ready" && listOwner.current.chapterId === (chapterId ?? null) &&
    listOwner.current.signal === sourceSignal ? listOwner.current.projectId : null);
  if (listOwner.current.projectId !== ownerProject || listOwner.current.chapterId !== (chapterId ?? null) ||
      listOwner.current.signal !== sourceSignal) {
    listOwner.current = { projectId: ownerProject, chapterId: chapterId ?? null, signal: sourceSignal, offset: 0 };
  }
  const owner = listOwner.current;
  const [selection, setSelection] = useState<{ owner: ListOwner; id: string | null }>(() => ({ owner, id: initialIssueId ?? null }));
  const selectedId = selection.owner === owner ? selection.id : null;

  const entranceRef = useRef({ owner, visible, initialIssueId });
  useEffect(() => {
    const previous = entranceRef.current;
    entranceRef.current = { owner, visible, initialIssueId };
    if (!visible) return;
    const changedSource = previous.owner.signal !== owner.signal ||
      previous.owner.chapterId !== owner.chapterId ||
      (previous.owner.projectId !== null && previous.owner.projectId !== owner.projectId);
    // A visible sheet may be refreshed/replaced at the source boundary.
    // An unchanged initial ID from the old visible entrance is not a new
    // choice in the newly paired book, even if its ID happens to exist.
    const reuseOldEntrance = changedSource && previous.visible && previous.initialIssueId === initialIssueId;
    setSelection({ owner, id: reuseOldEntrance ? null : initialIssueId ?? null });
  }, [visible, owner, initialIssueId]);

  const chapterIssues = useMemo(() => {
    if (!data) return [];
    return sortReviewIssues(filterChapterReviewIssues(data.reviewIssues, chapterId ?? null));
  }, [data, chapterId]);

  const updateDiff = useMemo(() => {
    if (!data || !seen) return { updates: [] as CompanionReviewIssue[], count: 0 };
    const diff = diffReviewSeen(data.reviewIssues, seen);
    return { updates: diff.updates, count: diff.updates.length };
  }, [data, seen]);

  const selected = useMemo(
    () => chapterIssues.find((issue) => issue.id === selectedId) ?? null,
    [chapterIssues, selectedId],
  );

  const statusOf = (issue: CompanionReviewIssue): ReviewPhoneStatus =>
    deriveReviewPhoneStatus(issue, returnedIssueIds);
  const statusLabel=(status:ReviewPhoneStatus)=>
    !returnedStatusVerified && status!=="resolved"?"提交状态待核实":REVIEW_STATUS_LABEL[status];
  const refreshing=readStatus!=="ready";
  const returnedUnknown=!returnedStatusVerified && chapterIssues.some(issue=>statusOf(issue)!=="resolved");

  // A detail replaces the list's native ScrollView. Remember its actual
  // scroll position within this exact book/chapter/source, then restore only
  // once the returned list has measured its real viewport and content.
  const listRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const mounted = useRef(true);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const listActive = visible && !selected;
  const contentReady = chapterIssues.length > 0 || !refreshing;
  type ListVisit = {
    key: number; owner: ListOwner; active: boolean; contentReady: boolean; pending: boolean;
    viewport: number; content: number; restoring: number | null;
  };
  const visitRef = useRef<ListVisit | null>(null);
  const nextVisitKey = useRef(0);
  const previousVisit = visitRef.current;
  if (!previousVisit || previousVisit.owner !== owner || previousVisit.active !== listActive ||
      previousVisit.contentReady !== contentReady) {
    visitRef.current = { key: ++nextVisitKey.current, owner, active: listActive, contentReady, pending: owner.offset > 0,
      viewport: 0, content: 0, restoring: null };
  }
  const visit = visitRef.current!;
  const live = useRef({ owner, visible, selected, refreshing, chapterIssues, data,
    onLocateIssue, onEditIssue, onAckSeen, onRetryRead, onClose, returnedIssueIds, readStatus });
  live.current = { owner, visible, selected, refreshing, chapterIssues, data,
    onLocateIssue, onEditIssue, onAckSeen, onRetryRead, onClose, returnedIssueIds, readStatus };
  const validOwner = () => mounted.current && live.current.visible && listOwner.current === owner && !owner.signal?.aborted;
  const currentDetail = (issue: CompanionReviewIssue) => validOwner() && live.current.selected === issue;
  const listCurrent = () => validOwner() && visitRef.current === visit && visit.active &&
    visit.contentReady && live.current.selected === null;
  const restoreList = () => {
    if (!listCurrent() || !visit.pending || !listRef.current || !(visit.viewport > 0 && visit.content > 0)) return;
    const target = readerSheetScrollTarget(owner.offset, visit.content, visit.viewport);
    visit.pending = false;
    visit.restoring = target;
    owner.offset = target;
    listRef.current.scrollTo({ y: target, animated: false });
  };
  const onListScroll = ({ nativeEvent }: { nativeEvent: { contentOffset: { y: number } } }) => {
    if (!listCurrent() || visit.pending || !Number.isFinite(nativeEvent.contentOffset.y)) return;
    const y = Math.max(0, nativeEvent.contentOffset.y);
    if (visit.restoring !== null && Math.abs(y - visit.restoring) > 1) return;
    visit.restoring = null;
    owner.offset = y;
  };
  const onListDrag = (event: { nativeEvent: { contentOffset: { y: number } } }) => {
    if (!listCurrent()) return;
    visit.pending = false;
    visit.restoring = null;
    onListScroll(event);
  };

  // The prototype uses separate signals for the type, urgency and workflow state.
  // Keeping the same strip in list and detail avoids reinterpreting “resolved”.
  const renderBadges = (issue: CompanionReviewIssue, status: ReviewPhoneStatus) => {
    const typeLabel = mapReviewIssueType(issue);
    const severity = mapReviewSeverity(issue.severity);
    const continuity = typeLabel === "连续性发现";
    const tone = !returnedStatusVerified && status!=="resolved" ? [tokens.textSoft,tokens.track] : status === "pending" ? [tokens.warn, tokens.warnSoft]
      : status === "returned" ? [tokens.info, tokens.infoSoft] : [tokens.ok, tokens.okSoft];
    const urgency = severity === "严重" ? [tokens.danger, tokens.dangerSoft]
      : severity === "中等" ? [tokens.warn, tokens.warnSoft] : [tokens.textSoft, tokens.track];
    return (
      <View style={styles.issueBadges}>
        <View style={[styles.badge, { backgroundColor: continuity ? tokens.infoSoft : tokens.dangerSoft }]}>
          <Text style={[styles.badgeText, { color: continuity ? tokens.info : tokens.danger }]}>{typeLabel}</Text>
        </View>
        <View style={[styles.badge, { backgroundColor: urgency[1], borderWidth: 1,
          borderColor: severity === "严重" ? tokens.dangerBorder : severity === "中等" ? tokens.warnBorder : "transparent" }]}>
          <Text style={[styles.badgeText, { color: urgency[0] }]}>{severity}</Text>
        </View>
        <View style={[styles.badge, { backgroundColor: tone[1] }]}>
          <View style={[styles.statusDot, { backgroundColor: tone[0] }]} />
          <Text style={[styles.badgeText, { color: tone[0] }]}>{statusLabel(status)}</Text>
        </View>
      </View>
    );
  };

  const renderIssueRow = (issue: CompanionReviewIssue) => {
    const status = statusOf(issue);
    const typeLabel = mapReviewIssueType(issue);
    const sevLabel = mapReviewSeverity(issue.severity);
    return (
      <Pressable
        key={issue.id}
        accessibilityRole="button"
        accessibilityLabel={`${typeLabel}，${sevLabel}，${issue.title}，状态${statusLabel(status)}`}
        onPress={() => {
          if (listCurrent() && live.current.chapterIssues.includes(issue)) setSelection({ owner, id: issue.id });
        }}
        style={({ pressed }) => [
          styles.issueCard,
          {
            backgroundColor: tokens.card,
            borderColor: tokens.cardBorder,
            opacity: pressed ? 0.75 : 1,
          },
        ]}
      >
        {renderBadges(issue, status)}
        <Text style={[styles.issueTitle, { color: tokens.text }]} numberOfLines={2}>
          {issue.title || "未命名意见"}
        </Text>
        {issue.evidence ? (
          <Text style={[styles.issueEvidence, { color: tokens.muted }]} numberOfLines={1}>
            “{issue.evidence.replace(/\s+/g, " ")}”
          </Text>
        ) : null}
      </Pressable>
    );
  };

  const renderDetail = (issue: CompanionReviewIssue) => {
    const status = statusOf(issue);
    const resolved = status === "resolved";
    const sourceTime = formatCompanionTime(issue.updatedAt);
    return (
      <View style={styles.detailWrap}>
        {renderBadges(issue, status)}
        <Text style={[styles.detailTitle, { color: tokens.text }]}>
          {issue.title || "未命名意见"}
        </Text>

        {issue.description ? (
          <View style={styles.block}>
            <Text style={[styles.blockLabel, { color: tokens.textSoft }]}>问题说明</Text>
            <Text style={[styles.detailBody, { color: tokens.text }]}>{issue.description}</Text>
          </View>
        ) : null}

        {issue.evidence ? (
          <View style={styles.block}>
            <Text style={[styles.blockLabel, { color: tokens.textSoft }]}>原文证据</Text>
            <View
              style={[
                styles.evidenceBox,
                { backgroundColor: tokens.track, borderLeftColor: tokens.accentText },
              ]}
            >
              <Text style={[styles.evidenceText, { color: tokens.textSoft }]}>
                {issue.evidence}
              </Text>
            </View>
          </View>
        ) : null}

        {issue.suggestedAction ? (
          <View style={styles.block}>
            <Text style={[styles.blockLabel, { color: tokens.textSoft }]}>修改建议</Text>
            <Text style={[styles.detailBody, { color: tokens.text }]}>
              {issue.suggestedAction}
            </Text>
          </View>
        ) : null}

        <View style={styles.metaLine}>
          <Text style={[styles.metaText, { color: tokens.muted }]}>
            来自电脑端审校{sourceTime ? ` · ${sourceTime}` : ""}
          </Text>
        </View>
        {issue.chapterTitle ? (
          <View style={styles.metaLine}>
            <Text style={[styles.metaText, { color: tokens.muted }]}>
              关联章节：{issue.chapterTitle}
            </Text>
          </View>
        ) : null}

        {resolved ? (
          <View style={[styles.resolvedBox, { backgroundColor: tokens.track }]}>
            <AppIcon name="lock" size={14} color={tokens.muted} />
            <Text style={[styles.resolvedText, { color: tokens.muted }]}>
              该意见已在电脑端解决，手机端仅可查看，不能修改或关闭。
            </Text>
          </View>
        ) : null}

      </View>
    );
  };

  const renderDetailActions = (issue: CompanionReviewIssue) => {
    const canLocate = Boolean(onLocateIssue && (normalizeEvidenceKey(issue.evidence).trim() ||
      (Number.isInteger(issue.paragraphIndex) && issue.paragraphIndex !== null && issue.paragraphIndex >= 0)));
    const canEdit = Boolean(onEditIssue && statusOf(issue) !== "resolved");
    if (!canLocate && !canEdit) return null;
    return (
        <View style={[styles.detailFooter, { borderTopColor: tokens.separator }]}>
          {canLocate ? <Pressable
            accessibilityRole="button"
            accessibilityLabel="在正文中定位该意见"
            onPress={() => { if (currentDetail(issue)) live.current.onLocateIssue?.(issue); }}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <AppIcon name="focus" size={16} color={tokens.onAccent} />
            <Text style={[styles.primaryButtonText, { color: tokens.onAccent }]}>在正文定位</Text>
          </Pressable> : null}
          {canEdit ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="在草稿中修改该意见"
              accessibilityState={{disabled:refreshing}}
              disabled={refreshing}
              onPress={() => { if (currentDetail(issue) && !live.current.refreshing && deriveReviewPhoneStatus(issue, live.current.returnedIssueIds) !== "resolved") live.current.onEditIssue?.(issue); }}
              style={({ pressed }) => [
                styles.secondaryButton,
                {
                  borderColor: tokens.cardBorderStrong,
                  backgroundColor: tokens.card,
                  opacity: refreshing?0.5:pressed ? 0.75 : 1,
                },
              ]}
            >
              <AppIcon name="edit" size={16} color={tokens.accentText} />
              <Text style={[styles.secondaryButtonText, { color: tokens.accentText }]}>
                在草稿中修改
              </Text>
            </Pressable>
          ) : null}
        </View>
    );
  };

  return (
    <BottomSheet
      visible={visible}
      onRequestClose={() => { if (validOwner()) live.current.onClose(); }}
      accessibilityLabel="本章审校意见"
      maxHeightRatio={0.86}
    >
      <View style={styles.sheetHead}>
        {selected ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回意见列表"
            onPress={() => { if (currentDetail(selected)) setSelection({ owner, id: null }); }}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={({ pressed }) => [styles.backButton, { opacity: pressed ? 0.6 : 1 }]}
          >
            <AppIcon name="back" size={20} color={tokens.accentText} />
          </Pressable>
        ) : null}
        <View style={styles.sheetHeadText}>
          <Text style={[styles.sheetTitle, { color: tokens.text }]}>
            {selected ? "审校意见详情" : "本章审校意见"}
          </Text>
          {!selected && chapterTitle && !refreshing ? (
            <Text style={[styles.sheetSub, { color: tokens.muted }]} numberOfLines={1}>
              {chapterTitle} · {chapterIssues.length} 条
            </Text>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭审校意见"
          onPress={() => { if (validOwner()) live.current.onClose(); }}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          style={({ pressed }) => [styles.closeButton, { opacity: pressed ? 0.6 : 1 }]}
        >
          <AppIcon name="close" size={20} color={tokens.muted} />
        </Pressable>
      </View>
      {refreshing||returnedUnknown ? (
        <View style={[styles.updateBanner,{backgroundColor:tokens.track,borderColor:tokens.cardBorder}]}>
          <Text style={[styles.updateText,{color:tokens.textSoft}]}>
            {readStatus==="loading"?"审校正在更新 · 已读快照仅供查看"
              :readStatus==="error"?"暂无法读取审校意见"
              :"回传状态尚未核实"}
          </Text>
          {readStatus!=="loading" && onRetryRead ? <Pressable accessibilityRole="button"
            accessibilityLabel="重新读取审校意见" onPress={() => { if (validOwner() && live.current.readStatus !== "loading") live.current.onRetryRead?.(); }}
            style={[styles.updateButton,{backgroundColor:tokens.accentFill}]}>
            <Text style={[styles.updateButtonText,{color:tokens.onAccent}]}>重试</Text>
          </Pressable>:null}
        </View>
      ):null}

      {selected ? (
        <>
        <ScrollView
          key={selected.id}
          accessibilityLabel="审校意见详情正文"
          style={styles.detailScroll}
          contentContainerStyle={styles.detailContent}
          showsVerticalScrollIndicator={false}
        >
          {renderDetail(selected)}
        </ScrollView>
        {renderDetailActions(selected)}
        </>
      ) : (
        <>
          {updateDiff.count > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`电脑端审校有 ${updateDiff.count} 条更新，点击更新已读状态`}
              accessibilityState={{disabled:refreshing}}
              disabled={refreshing}
              onPress={() => { if (validOwner() && live.current.selected === null && !live.current.refreshing && live.current.data === data) live.current.onAckSeen?.(); }}
              style={({ pressed }) => [
                styles.updateBanner,
                {
                  backgroundColor: tokens.accentSoft,
                  borderColor: tokens.cardBorderStrong,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <AppIcon name="refresh" size={15} color={tokens.accentText} />
              <Text style={[styles.updateText, { color: tokens.accentText }]} numberOfLines={1}>
                电脑端审校有 {updateDiff.count} 条更新
              </Text>
              <View style={[styles.updateButton, { backgroundColor: tokens.accentFill }]}>
                <Text style={[styles.updateButtonText, { color: tokens.onAccent }]}>更新</Text>
              </View>
            </Pressable>
          ) : null}

          <ScrollView
            key={visit.key}
            ref={listRef}
            accessibilityLabel="审校意见列表"
            style={styles.listScroll}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={16}
            onScroll={onListScroll}
            onScrollBeginDrag={onListDrag}
            onScrollEndDrag={onListScroll}
            onMomentumScrollEnd={onListScroll}
            onLayout={({ nativeEvent }) => {
              if (!listCurrent()) return;
              visit.viewport = nativeEvent.layout.height;
              restoreList();
            }}
            onContentSizeChange={(_width, height) => {
              if (!listCurrent()) return;
              visit.content = height;
              restoreList();
            }}
          >
            {visible && !sourceSignal?.aborted ? receiptHistory : null}
            {selectedId&&!selected&&!refreshing?<Text style={[styles.metaText,{color:tokens.muted}]}>原审校意见已不在当前快照</Text>:null}
            {chapterIssues.length === 0 && !refreshing ? (
              <View style={styles.emptyWrap}>
                <AppIcon name="check" size={32} color={tokens.faint} />
                <Text style={[styles.emptyTitle, { color: tokens.text }]}>本章暂无审校意见</Text>
                <Text style={[styles.emptyHint, { color: tokens.muted }]}>
                  电脑端审校发现的问题与连续性提示会同步到这里，离线也可查看缓存。
                </Text>
              </View>
            ) : (
              chapterIssues.map(renderIssueRow)
            )}
          </ScrollView>
        </>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheetHead: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.sm,
    paddingBottom: space.sm,
  },
  sheetHeadText: { flex: 1, minWidth: 0 },
  sheetTitle: { fontSize: font.section, fontWeight: "700" },
  sheetSub: { marginTop: 2, fontSize: font.label },
  closeButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  backButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },

  updateBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: space.sm,
  },
  updateText: { flex: 1, minWidth: 0, fontSize: font.meta, fontWeight: "700" },
  updateButton: {
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.chip,
    alignItems: "center",
    justifyContent: "center",
  },
  updateButtonText: { fontSize: font.label, fontWeight: "700" },

  listScroll: { maxHeight: 560, flexShrink: 1, minHeight: 0 },
  listContent: { gap: 9, paddingBottom: space.xl },
  issueCard: {
    borderWidth: 1,
    borderRadius: radius.row,
    padding: space.md,
    gap: 7,
  },
  issueBadges: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  badge: { minHeight: 20, paddingHorizontal: 7, borderRadius: radius.chip, flexDirection: "row", gap: 4, alignItems: "center", justifyContent: "center" },
  badgeText: { fontSize: 10.5, fontWeight: "700" },
  statusDot: { width: 5, height: 5, borderRadius: 3 },
  issueTitle: { fontSize: 13.5, fontWeight: "700", lineHeight: 20.25 },
  issueEvidence: { fontFamily: "serif", fontSize: 12, lineHeight: 19.2 },

  emptyWrap: { alignItems: "center", paddingVertical: space.xxl, gap: 8, paddingHorizontal: space.xl },
  emptyTitle: { fontSize: font.title, fontWeight: "700" },
  emptyHint: { fontSize: font.meta, lineHeight: 20, textAlign: "center" },

  detailScroll: { flexShrink: 1, minHeight: 0 },
  detailContent: { paddingBottom: space.xl, gap: space.md },
  detailWrap: { gap: space.md },
  detailTitle: { fontSize: font.section, fontWeight: "700", lineHeight: 24 },
  block: { gap: 6 },
  blockLabel: { fontSize: font.label, fontWeight: "700" },
  detailBody: { fontSize: font.meta, lineHeight: 21 },
  evidenceBox: {
    borderLeftWidth: 3,
    borderRadius: radius.control,
    padding: space.md,
  },
  evidenceText: { fontFamily: "serif", fontSize: 12.5, lineHeight: 22.5 },
  metaLine: { flexDirection: "row" },
  metaText: { fontSize: font.label, lineHeight: 18 },
  resolvedBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    padding: space.md,
    borderRadius: radius.control,
  },
  resolvedText: { flex: 1, fontSize: font.label, lineHeight: 18 },
  detailFooter: { flexShrink: 0, flexDirection: "row", gap: 9, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
  primaryButton: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    paddingHorizontal: 6,
    paddingVertical: 4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: radius.control,
  },
  primaryButtonText: { flexShrink: 1, textAlign: "center", fontSize: font.body, fontWeight: "700" },
  secondaryButton: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    paddingHorizontal: 6,
    paddingVertical: 4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  secondaryButtonText: { flexShrink: 1, textAlign: "center", fontSize: font.body, fontWeight: "700" },
});
