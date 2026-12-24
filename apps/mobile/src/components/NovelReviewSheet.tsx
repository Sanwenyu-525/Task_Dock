// 本章审校意见面板（功能 G）：只读展示电脑端审校问题 / 连续性发现。
// 列表按严重程度排序，状态三态（待修改 / 已回传待复核 / 已解决）；
// 详情支持「在正文定位」「在草稿中修改」；已解决意见不可再修改。
// 手机端不提供关闭、删除、标记解决；seen 比较用于「有 N 条更新」提示。
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import {
  diffReviewSeen,
  filterChapterReviewIssues,
  formatCompanionTime,
  mapReviewIssueType,
  mapReviewSeverity,
  sortReviewIssues,
  deriveReviewPhoneStatus,
  REVIEW_STATUS_LABEL,
  type CompanionData,
  type CompanionReviewIssue,
  type ReviewPhoneStatus,
  type ReviewSeenMap,
} from "../lib/novelCompanion";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { AppIcon } from "./icons/AppIcon";
import { BottomSheet } from "./BottomSheet";

export interface NovelReviewSheetProps {
  visible: boolean;
  onClose: () => void;
  chapterId?: string | null;
  chapterTitle?: string;
  data: CompanionData | null;
  /** 本机 outbox 已关联的审校 issue id 集合（已回传待复核） */
  returnedIssueIds?: ReadonlySet<string>;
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

const STATUS_COLOR: Record<ReviewPhoneStatus, "danger" | "accent" | "muted" | "ok"> = {
  pending: "danger",
  returned: "accent",
  resolved: "muted",
};

export function NovelReviewSheet({
  visible,
  onClose,
  chapterId,
  chapterTitle,
  data,
  returnedIssueIds,
  seen,
  onAckSeen,
  initialIssueId,
  onLocateIssue,
  onEditIssue,
}: NovelReviewSheetProps) {
  const { tokens } = useTheme();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (visible) setSelectedId(initialIssueId ?? null);
  }, [visible, chapterId, initialIssueId]);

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

  const severityColor = (severity: string) => {
    const label = mapReviewSeverity(severity);
    if (label === "严重") return tokens.danger;
    if (label === "中等") return tokens.warn;
    return tokens.muted;
  };

  const renderIssueRow = (issue: CompanionReviewIssue) => {
    const status = statusOf(issue);
    const typeLabel = mapReviewIssueType(issue);
    const sevLabel = mapReviewSeverity(issue.severity);
    const colorKey = STATUS_COLOR[status];
    const statusColor =
      colorKey === "danger"
        ? tokens.danger
        : colorKey === "accent"
          ? tokens.accentText
          : colorKey === "ok"
            ? tokens.ok
            : tokens.muted;
    return (
      <Pressable
        key={issue.id}
        accessibilityRole="button"
        accessibilityLabel={`${typeLabel}，${sevLabel}，${issue.title}，状态${REVIEW_STATUS_LABEL[status]}`}
        onPress={() => setSelectedId(issue.id)}
        style={({ pressed }) => [
          styles.issueCard,
          {
            backgroundColor: tokens.card,
            borderColor: tokens.cardBorder,
            opacity: pressed ? 0.75 : 1,
          },
        ]}
      >
        <View style={styles.issueBadges}>
          <View style={[styles.typeTag, { backgroundColor: tokens.accentSoft }]}>
            <Text style={[styles.typeTagText, { color: tokens.accentText }]}>{typeLabel}</Text>
          </View>
          <View style={[styles.sevTag, { borderColor: severityColor(issue.severity) }]}>
            <Text style={[styles.sevTagText, { color: severityColor(issue.severity) }]}>
              {sevLabel}
            </Text>
          </View>
          <View style={styles.statusTag}>
            <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
            <Text style={[styles.statusText, { color: statusColor }]}>
              {REVIEW_STATUS_LABEL[status]}
            </Text>
          </View>
        </View>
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
    const typeLabel = mapReviewIssueType(issue);
    const sevLabel = mapReviewSeverity(issue.severity);
    const sourceTime = formatCompanionTime(issue.updatedAt);
    return (
      <View style={styles.detailWrap}>
        <View style={styles.issueBadges}>
          <View style={[styles.typeTag, { backgroundColor: tokens.accentSoft }]}>
            <Text style={[styles.typeTagText, { color: tokens.accentText }]}>{typeLabel}</Text>
          </View>
          <View style={[styles.sevTag, { borderColor: severityColor(issue.severity) }]}>
            <Text style={[styles.sevTagText, { color: severityColor(issue.severity) }]}>
              {sevLabel}
            </Text>
          </View>
          <View style={styles.statusTag}>
            <View
              style={[
                styles.statusDot,
                {
                  backgroundColor: resolved
                    ? tokens.muted
                    : status === "returned"
                      ? tokens.accentText
                      : tokens.danger,
                },
              ]}
            />
            <Text
              style={{
                color: resolved
                  ? tokens.muted
                  : status === "returned"
                    ? tokens.accentText
                    : tokens.danger,
                fontSize: font.label,
                fontWeight: "700",
              }}
            >
              {REVIEW_STATUS_LABEL[status]}
            </Text>
          </View>
        </View>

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
                { backgroundColor: tokens.track, borderLeftColor: tokens.warn },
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

        <View style={styles.actionColumn}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="在正文中定位该意见"
            onPress={() => onLocateIssue?.(issue)}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: tokens.accentFill, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <AppIcon name="focus" size={16} color={tokens.onAccent} />
            <Text style={[styles.primaryButtonText, { color: tokens.onAccent }]}>在正文定位</Text>
          </Pressable>
          {!resolved ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="在草稿中修改该意见"
              onPress={() => onEditIssue?.(issue)}
              style={({ pressed }) => [
                styles.secondaryButton,
                {
                  borderColor: tokens.cardBorderStrong,
                  backgroundColor: tokens.card,
                  opacity: pressed ? 0.75 : 1,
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
      </View>
    );
  };

  return (
    <BottomSheet
      visible={visible}
      onRequestClose={onClose}
      accessibilityLabel="本章审校意见"
      maxHeightRatio={0.9}
    >
      <View style={styles.sheetHead}>
        <View style={styles.sheetHeadText}>
          <Text style={[styles.sheetTitle, { color: tokens.text }]}>
            {selected ? "审校意见详情" : "本章审校意见"}
          </Text>
          {!selected && chapterTitle ? (
            <Text style={[styles.sheetSub, { color: tokens.muted }]} numberOfLines={1}>
              {chapterTitle} · {chapterIssues.length} 条
            </Text>
          ) : null}
        </View>
        {selected ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回意见列表"
            onPress={() => setSelectedId(null)}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={({ pressed }) => [styles.backButton, { opacity: pressed ? 0.6 : 1 }]}
          >
            <AppIcon name="back" size={20} color={tokens.accentText} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭审校意见"
            onPress={onClose}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={({ pressed }) => [styles.closeButton, { opacity: pressed ? 0.6 : 1 }]}
          >
            <AppIcon name="close" size={20} color={tokens.muted} />
          </Pressable>
        )}
      </View>

      {selected ? (
        <ScrollView
          style={styles.detailScroll}
          contentContainerStyle={styles.detailContent}
          showsVerticalScrollIndicator={false}
        >
          {renderDetail(selected)}
        </ScrollView>
      ) : (
        <>
          {updateDiff.count > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`电脑端审校有 ${updateDiff.count} 条更新，点击更新已读状态`}
              onPress={() => onAckSeen?.()}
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
            style={styles.listScroll}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
          >
            {chapterIssues.length === 0 ? (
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
    minHeight: 32,
    paddingHorizontal: space.md,
    borderRadius: radius.chip,
    alignItems: "center",
    justifyContent: "center",
  },
  updateButtonText: { fontSize: font.label, fontWeight: "700" },

  listScroll: { maxHeight: 560 },
  listContent: { gap: 8, paddingBottom: space.xl },
  issueCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.row,
    padding: space.md,
    gap: 7,
  },
  issueBadges: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  typeTag: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.chip },
  typeTagText: { fontSize: font.tab, fontWeight: "700" },
  sevTag: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
  },
  sevTagText: { fontSize: font.tab, fontWeight: "700" },
  statusTag: { flexDirection: "row", alignItems: "center", gap: 4, marginLeft: 2 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: font.tab, fontWeight: "700" },
  issueTitle: { fontSize: font.body, fontWeight: "700", lineHeight: 21 },
  issueEvidence: { fontSize: font.label, lineHeight: 18 },

  emptyWrap: { alignItems: "center", paddingVertical: space.xxl, gap: 8, paddingHorizontal: space.xl },
  emptyTitle: { fontSize: font.title, fontWeight: "700" },
  emptyHint: { fontSize: font.meta, lineHeight: 20, textAlign: "center" },

  detailScroll: { maxHeight: 600 },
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
  evidenceText: { fontSize: font.meta, lineHeight: 21 },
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
  actionColumn: { gap: 8, marginTop: 2 },
  primaryButton: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: radius.control,
  },
  primaryButtonText: { fontSize: font.body, fontWeight: "700" },
  secondaryButton: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  secondaryButtonText: { fontSize: font.body, fontWeight: "700" },
});
