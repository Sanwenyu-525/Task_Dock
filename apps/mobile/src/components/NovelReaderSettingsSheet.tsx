// 阅读设置抽屉（只影响本机阅读偏好）：字号 / 行距 / 四款开源字体 / 恢复默认。
// 面板里的控件高度与文字行高固定，切换字体或字号时不会整块重建或把底部按钮挤跳。
import { useRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";

import {
  isDefaultNovelReaderSettings,
  DEFAULT_NOVEL_READER_SETTINGS,
  NOVEL_READER_FONT_MAX,
  NOVEL_READER_FONT_MIN,
  NOVEL_READER_FONT_OPTIONS,
  NOVEL_READER_LINE_OPTIONS,
  normalizeNovelReaderSettings,
  novelReaderFontFamily,
  novelReaderFontLabel,
  novelReaderLineForValue,
  type NovelLineId,
  type NovelReaderFontId,
  type NovelReaderSettings,
} from "../lib/novelReaderSettings";
import { normalizeNovelPageMode, NOVEL_PAGE_MODE_OPTIONS,type NovelPageMode } from "../lib/novelPageInteraction";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { BottomSheet } from "./BottomSheet";
import { NovelFontSizeSlider } from "./NovelFontSizeSlider";
import { SegmentedControl, type SegmentOption } from "./SegmentedControl";
import { AppIcon } from "./icons/AppIcon";

const LINE_OPTIONS: SegmentOption<NovelLineId>[] = NOVEL_READER_LINE_OPTIONS.map((option) => ({
  value: option.id,
  label: option.label,
}));

const FONT_OPTIONS: SegmentOption<NovelReaderFontId>[] = NOVEL_READER_FONT_OPTIONS.map(
  (option) => ({ value: option.id, label: option.label }),
);

export function NovelReaderSettingsSheet({
  visible,
  projectName,
  settings,
  onChange,
  onReset,
  pageModesAvailable=false,
  curlAvailable=false,
  saveStatus="saved",onRetrySave,
  onClose,
}: {
  visible: boolean;
  projectName: string;
  settings: NovelReaderSettings;
  onChange: (next: NovelReaderSettings) => void;
  onReset: () => void;
  pageModesAvailable?:boolean;
  curlAvailable?:boolean;
  saveStatus?:"saving"|"saved"|"failed";
  onRetrySave?:()=>void;
  onClose: () => void;
}) {
  const { tokens } = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  const bodyMaxHeight = Math.max(96, Math.round(windowHeight * 0.78) - 155);
  const normalized = normalizeNovelReaderSettings(settings);
  const liveSettings=useRef(normalized);liveSettings.current=normalized;
  const requestedMode=normalizeNovelPageMode(normalized.pageMode);
  const activeMode=pageModesAvailable && (requestedMode!=="curl"||curlAvailable)?requestedMode:"scroll";
  const pageOptions=NOVEL_PAGE_MODE_OPTIONS.filter(({value})=>value==="scroll" ||
    (pageModesAvailable && (value!=="curl" || curlAvailable))).map(option=>
      option.value==="scroll"?{...option,label:"连续滚动"}:{...option});
  const lineOption = novelReaderLineForValue(normalized.lineHeight);
  const atMin = normalized.fontSize <= NOVEL_READER_FONT_MIN;
  const atMax = normalized.fontSize >= NOVEL_READER_FONT_MAX;
  const isDefault = isDefaultNovelReaderSettings(normalized);

  const apply = (patch: Partial<NovelReaderSettings>) => {
    const next=normalizeNovelReaderSettings({...liveSettings.current,...patch});
    liveSettings.current=next;onChange(next);
  };

  return (
    <BottomSheet
      visible={visible}
      onRequestClose={onClose}
      accessibilityLabel="阅读设置"
      maxHeightRatio={0.78}
    >
      <View style={styles.head}>
        <View style={styles.headText}>
          <Text style={[styles.title, { color: tokens.text }]}>阅读设置</Text>
          <Text style={[styles.subtitle, { color: tokens.muted }]} numberOfLines={1}>
            {projectName} · 本机阅读偏好
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭阅读设置"
          onPress={onClose}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          style={({ pressed }) => [styles.closeButton, { opacity: pressed ? 0.6 : 1 }]}
        >
          <AppIcon name="close" size={20} color={tokens.muted} />
        </Pressable>
      </View>

      <ScrollView
        style={{ maxHeight: bodyMaxHeight, flexShrink: 1 }}
        contentContainerStyle={styles.body}
        showsVerticalScrollIndicator={false}
      >
        <View accessibilityLabel="翻页方式">
          <View style={styles.setHead}>
            <Text style={[styles.setLabel, { color: tokens.text }]}>翻页方式</Text>
          </View>
          <SegmentedControl<NovelPageMode>
            options={pageOptions}
            value={activeMode}
            onChange={(pageMode)=>apply({pageMode})}
            accessibilityLabel="翻页方式"
            emphasis="accent"
          />
          {!pageModesAvailable ? <Text style={[styles.noteText,{color:tokens.muted,marginTop:6}]}>当前阅读器仅支持连续滚动。</Text>:null}
          {pageModesAvailable && !curlAvailable && normalizeNovelPageMode(normalized.pageMode)==="curl" ?
            <Text style={[styles.noteText,{color:tokens.muted,marginTop:6}]}>已保存的拟真翻页在当前安装包不可用，暂用连续滚动。</Text>:null}
          {activeMode!=="scroll" ? <Text style={[styles.noteText,{color:tokens.muted,marginTop:6}]}>向左滑动下一页，向右滑动上一页。</Text>:null}
        </View>
        <View accessibilityLabel="字号">
          <View style={styles.setHead}>
            <Text style={[styles.setLabel, { color: tokens.text }]}>字号</Text>
            <Text style={[styles.setVal, { color: tokens.accentText }]}>
              {normalized.fontSize} px
            </Text>
          </View>
          <View style={styles.fontRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="减小字号"
              accessibilityState={{ disabled: atMin }}
              disabled={atMin}
              onPress={() => apply({ fontSize: liveSettings.current.fontSize - 1 })}
              style={({ pressed }) => [
                styles.stepButton,
                {
                  backgroundColor: pressed && !atMin ? tokens.accentSoft : tokens.card,
                  borderColor: tokens.cardBorderStrong,
                  opacity: atMin ? 0.32 : 1,
                },
              ]}
            >
              <Text style={[styles.stepText, { color: tokens.text }]}>A−</Text>
            </Pressable>
            <NovelFontSizeSlider
              value={normalized.fontSize}
              min={NOVEL_READER_FONT_MIN}
              max={NOVEL_READER_FONT_MAX}
              onChange={(fontSize) => apply({ fontSize })}
              accessibilityLabel="字号"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="增大字号"
              accessibilityState={{ disabled: atMax }}
              disabled={atMax}
              onPress={() => apply({ fontSize: liveSettings.current.fontSize + 1 })}
              style={({ pressed }) => [
                styles.stepButton,
                {
                  backgroundColor: pressed && !atMax ? tokens.accentSoft : tokens.card,
                  borderColor: tokens.cardBorderStrong,
                  opacity: atMax ? 0.32 : 1,
                },
              ]}
            >
              <Text style={[styles.stepText, { color: tokens.text }]}>A+</Text>
            </Pressable>
          </View>
        </View>

        <View accessibilityLabel="行距">
          <View style={styles.setHead}>
            <Text style={[styles.setLabel, { color: tokens.text }]}>行距</Text>
            <Text style={[styles.setVal, { color: tokens.accentText }]}>
              {lineOption.label} · {normalized.lineHeight}
            </Text>
          </View>
          <SegmentedControl
            options={LINE_OPTIONS}
            value={lineOption.id}
            onChange={(id) => {
              const next = NOVEL_READER_LINE_OPTIONS.find((option) => option.id === id);
              if (next) apply({ lineHeight: next.value });
            }}
            accessibilityLabel="行距"
            emphasis="accent"
          />
        </View>

        <View accessibilityLabel="字体">
          <View style={styles.setHead}>
            <Text style={[styles.setLabel, { color: tokens.text }]}>字体</Text>
            <Text style={[styles.setVal, { color: tokens.accentText }]}>
              {novelReaderFontLabel(normalized.fontFamily)}
            </Text>
          </View>
          <SegmentedControl
            options={FONT_OPTIONS}
            value={normalized.fontFamily}
            onChange={(fontFamily) => apply({ fontFamily })}
            accessibilityLabel="字体"
            emphasis="accent"
            renderSegment={(option, selected) => (
              <Text
                numberOfLines={1}
                style={[
                  styles.fontSegLabel,
                  {
                    color: selected ? tokens.onAccent : tokens.textSoft,
                    fontFamily: novelReaderFontFamily(option.value as NovelReaderFontId),
                  },
                ]}
              >
                {option.label}
              </Text>
            )}
          />
        </View>
      </ScrollView>

      <View style={[styles.foot, { borderTopColor: tokens.separator }]}>
        <View style={styles.note}>
          {saveStatus==="saving"?<Text style={[styles.noteText,{color:tokens.muted}]}>正在保存本机偏好…</Text>:null}
          {saveStatus==="failed"?<Pressable accessibilityRole="button" accessibilityLabel="重试保存阅读设置" onPress={onRetrySave}>
            <Text style={[styles.noteText,{color:tokens.danger}]}>尚未保存 · 重试</Text>
          </Pressable>:null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="恢复默认阅读设置"
          accessibilityState={{ disabled: isDefault }}
          disabled={isDefault}
          onPress={()=>{liveSettings.current=DEFAULT_NOVEL_READER_SETTINGS;onReset();}}
          style={({ pressed }) => [
            styles.resetButton,
            {
              backgroundColor: pressed && !isDefault ? tokens.accentSoft : tokens.card,
              borderColor: tokens.cardBorderStrong,
              opacity: isDefault ? 0.36 : 1,
            },
          ]}
        >
          <Text style={[styles.resetText, { color: tokens.accentText }]}>恢复默认</Text>
        </Pressable>
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingLeft: 4,
    paddingRight: 0,
    paddingBottom: space.sm,
  },
  headText: { flex: 1, minWidth: 0 },
  title: { fontSize: font.section, lineHeight: 24, fontWeight: "700" },
  subtitle: { marginTop: 2, fontSize: font.label, lineHeight: 17 },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    paddingHorizontal: 2,
    paddingTop: 2,
    paddingBottom: space.sm,
    gap: 17,
  },
  setHead: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 10,
    marginBottom: space.sm,
  },
  setLabel: { fontSize: font.meta, lineHeight: 19, fontWeight: "700" },
  setVal: { fontSize: font.label, lineHeight: 18, fontWeight: "600", fontVariant: ["tabular-nums"] },
  fontRow: { flexDirection: "row", alignItems: "center", gap: space.xs },
  stepButton: {
    width: 44,
    height: 44,
    borderRadius: 13,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  stepText: { fontSize: font.body, lineHeight: 20, fontWeight: "700" },
  fontSegLabel: {
    fontSize: font.reading,
    lineHeight: 22,
    // 内嵌字体只有 Regular：显式 normal 避免 RN 去找不存在的 _bold 字体文件而回退系统字体
    fontWeight: "normal",
  },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: space.xs,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  note: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 6 },
  noteText: { flex: 1, fontSize: font.label, lineHeight: 18 },
  resetButton: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  resetText: { fontSize: font.label, lineHeight: 18, fontWeight: "600" },
});