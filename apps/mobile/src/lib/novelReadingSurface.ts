// 正文阅读态与编辑态共用一张画布；不含任何稿件或翻页状态。
import { StyleSheet } from "react-native";
import { radius, space } from "../theme/tokens";
import { novelReaderFontFamily, novelReaderLineHeight, novelReaderTitleFontSize, type NovelReaderSettings } from "./novelReaderSettings";

export const novelReadingSurface = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 14, paddingBottom: space.lg },
  readerCard: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 20, paddingVertical: 22 },
});

export function novelReadingTypography(settings: NovelReaderSettings) {
  const titleFontSize = novelReaderTitleFontSize(settings.fontSize);
  return {
    title: {
      fontFamily: novelReaderFontFamily(settings.fontFamily),
      fontSize: titleFontSize,
      lineHeight: Math.round(titleFontSize * 1.35),
      // 内嵌字体只有 Regular，避免因不存在的 bold 而回退到其他字体。
      fontWeight: "normal" as const,
    },
    paragraph: {
      fontFamily: novelReaderFontFamily(settings.fontFamily),
      fontSize: settings.fontSize,
      lineHeight: novelReaderLineHeight(settings.fontSize, settings.lineHeight),
    },
  };
}

/** 原生 contentSize 是全文排版后的 DIP 高度，向上取整避免多层滚动。 */
export function novelEditorBodyHeight(measured: number, previous: number): number {
  return Number.isFinite(measured) && measured > 0 ? Math.max(240, Math.ceil(measured)) : previous;
}
