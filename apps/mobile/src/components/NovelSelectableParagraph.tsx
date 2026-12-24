// 小说正文可划词段落（v2.0 接入）：
// - 点按：打开摘录与想法面板；
// - 长按 480ms：选中触点所在整句并进入选区，继续拖动按字符调整范围（暖黄荧光底，无手柄）；
// - 拖拽中只在字符边界显示一条细竖线光标，松手隐藏并弹出「复制 / 摘录」菜单；
// - 选区已有数据高亮按摘录子串范围显示，不再整段铺底色；搜索命中时由阅读页改用 NovelHighlightText。
// 说明：React Native 不暴露原生 Text 选区范围；这里用 onTextLayout 行盒 + 触点坐标换算字符偏移实现，
// 几何计算在 lib/novelSelection.ts（有纯函数单测）；本组件不读写存储，动作由阅读页回调处理。
import { useCallback, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type StyleProp,
  type TextStyle,
} from "react-native";

import {
  findAnnotationRanges,
  findSentenceRangeAtOffset,
  type NovelAnnotation,
} from "../lib/novelAnnotations";
import {
  PARAGRAPH_INDENT,
  caretBoxAtOffset,
  clampDragRange,
  displayOffsetToRaw,
  offsetAtPointInLayout,
  rawRangeToDisplay,
  selectionMenuBox,
  type TextLineBox,
} from "../lib/novelSelection";
import { useTheme } from "../theme/ThemeProvider";
import { font } from "../theme/tokens";

import { AppIcon } from "./icons/AppIcon";

const PREFIX_LENGTH = PARAGRAPH_INDENT.length;
const LONG_PRESS_MS = 480;
const MENU_WIDTH = 148;
const MENU_HEIGHT = 44;

export interface ParagraphSelectionRange {
  start: number;
  end: number;
}

interface Segment {
  text: string;
  ann: boolean;
  sel: boolean;
}

function buildParagraphSegments(
  text: string,
  annotationRanges: ReadonlyArray<{ start: number; end: number }>,
  selectionRange: ParagraphSelectionRange | null,
): Segment[] {
  const length = text.length;
  if (length === 0) return [];
  const marks = new Uint8Array(length); // 1 = 已有摘录，2 = 当前选区（优先）
  const apply = (range: { start: number; end: number }, mark: number) => {
    const start = Math.max(0, Math.min(length, range.start));
    const end = Math.max(0, Math.min(length, range.end));
    for (let i = start; i < end; i += 1) {
      if (mark === 2) marks[i] = 2;
      else if (marks[i] === 0) marks[i] = 1;
    }
  };
  for (const range of annotationRanges) apply(range, 1);
  if (selectionRange) apply(selectionRange, 2);

  const segments: Segment[] = [];
  let start = 0;
  let current = marks[0];
  for (let i = 1; i <= length; i += 1) {
    const next = i < length ? marks[i] : 255;
    if (next !== current) {
      segments.push({
        text: text.slice(start, i),
        ann: current === 1,
        sel: current === 2,
      });
      start = i;
      current = next;
    }
  }
  return segments;
}

export function NovelSelectableParagraph({
  paragraph,
  paragraphIndex,
  paragraphStyle,
  annotation,
  activeSelection,
  onLayout,
  onPressParagraph,
  onClearSelection,
  onSelectionChange,
  onSelectionEnd,
  onSelectionDraggingChange,
  onCopySelection,
  onExtractSelection,
}: {
  paragraph: string;
  paragraphIndex: number;
  /** 阅读设置生成的正文排版样式（字号 / 行高 / 字体） */
  paragraphStyle: StyleProp<TextStyle>;
  annotation: NovelAnnotation | null;
  /** 当前选区（原文下标）；仅当选区属于本段时由阅读页传入，否则为 null */
  activeSelection: ParagraphSelectionRange | null;
  /** 段落外层布局回调（阅读页用于定位跳转到该段） */
  onLayout?: (event: LayoutChangeEvent) => void;
  onPressParagraph: () => void;
  onClearSelection: () => void;
  onSelectionChange: (range: ParagraphSelectionRange) => void;
  onSelectionEnd?: (range: ParagraphSelectionRange) => void;
  onSelectionDraggingChange?: (dragging: boolean) => void;
  onCopySelection: (start: number, end: number) => void;
  onExtractSelection: (start: number, end: number) => void;
}) {
  const { tokens } = useTheme();
  const displayText = useMemo(() => `${PARAGRAPH_INDENT}${paragraph}`, [paragraph]);
  const rawLength = paragraph.length;
  const [lines, setLines] = useState<TextLineBox[]>([]);
  const [layoutWidth, setLayoutWidth] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [caretOffsetDisplay, setCaretOffsetDisplay] = useState<number | null>(null);

  const wrapRef = useRef<ComponentRef<typeof View>>(null);
  const boxRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const linesRef = useRef<TextLineBox[]>([]);
  const draggingRef = useRef(false);
  const anchorRawRef = useRef<number | null>(null);
  const longPressFiredRef = useRef(false);
  const activeSelectionRef = useRef<ParagraphSelectionRange | null>(activeSelection);
  activeSelectionRef.current = activeSelection;

  const measureBox = useCallback((onMeasured?: (box: { x: number; y: number; width: number; height: number }) => void) => {
    const node = wrapRef.current;
    if (!node || typeof node.measureInWindow !== "function") {
      if (onMeasured) onMeasured({ x: 0, y: 0, width: 0, height: 0 });
      return;
    }
    node.measureInWindow((x, y, width, height) => {
      const box = { x, y, width, height };
      boxRef.current = box;
      if (onMeasured) onMeasured(box);
    });
  }, []);

  const pointToRawOffset = useCallback(
    (pageX: number, pageY: number, box: { x: number; y: number }): number => {
      const localX = pageX - box.x;
      const localY = pageY - box.y;
      const displayOffset = offsetAtPointInLayout(
        linesRef.current,
        localX,
        localY,
        displayText.length,
      );
      return displayOffsetToRaw(displayOffset, rawLength, PREFIX_LENGTH);
    },
    [displayText.length, rawLength],
  );

  const emitRange = useCallback(
    (range: ParagraphSelectionRange) => {
      const start = Math.max(0, Math.min(rawLength, range.start));
      const end = Math.max(0, Math.min(rawLength, range.end));
      if (end <= start) return;
      const next = { start, end };
      const prev = activeSelectionRef.current;
      if (!prev || prev.start !== start || prev.end !== end) {
        onSelectionChange(next);
      }
    },
    [onSelectionChange, rawLength],
  );

  const finishDragging = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    anchorRawRef.current = null;
    setDragging(false);
    setCaretOffsetDisplay(null);
    onSelectionDraggingChange?.(false);
    const current = activeSelectionRef.current;
    if (current) onSelectionEnd?.({ start: current.start, end: current.end });
  }, [onSelectionDraggingChange, onSelectionEnd]);

  const handleLongPress = useCallback(
    (event: GestureResponderEvent) => {
      const { pageX, pageY } = event.nativeEvent;
      longPressFiredRef.current = true;
      const startWithBox = (box: { x: number; y: number }) => {
        const rawOffset = pointToRawOffset(pageX, pageY, box);
        const sentence = findSentenceRangeAtOffset(paragraph, rawOffset);
        const range = sentence
          ? { start: sentence.start, end: sentence.end }
          : { start: 0, end: rawLength };
        if (range.end <= range.start) return;
        anchorRawRef.current = rawOffset;
        draggingRef.current = true;
        setDragging(true);
        setCaretOffsetDisplay(rawOffset + PREFIX_LENGTH);
        onSelectionDraggingChange?.(true);
        emitRange(range);
      };
      if (boxRef.current) startWithBox(boxRef.current);
      else measureBox(startWithBox);
    },
    [emitRange, measureBox, onSelectionDraggingChange, paragraph, pointToRawOffset, rawLength],
  );

  const handleTouchMove = useCallback(
    (event: GestureResponderEvent) => {
      if (!draggingRef.current) return;
      const box = boxRef.current;
      const anchor = anchorRawRef.current;
      if (!box || anchor === null) return;
      const { pageX, pageY } = event.nativeEvent;
      const focusRaw = pointToRawOffset(pageX, pageY, box);
      const range = clampDragRange(anchor, focusRaw, rawLength);
      setCaretOffsetDisplay(focusRaw + PREFIX_LENGTH);
      emitRange(range);
    },
    [emitRange, pointToRawOffset, rawLength],
  );

  const handlePressOut = useCallback(() => {
    finishDragging();
    // onPress 与 onPressOut 同一次事件内先后触发；异步复位保证长按后的松手不会误触「打开面板 / 清除选区」。
    setTimeout(() => {
      longPressFiredRef.current = false;
    }, 0);
  }, [finishDragging]);

  const handlePress = useCallback(() => {
    if (longPressFiredRef.current) return;
    if (activeSelection) {
      onClearSelection();
      return;
    }
    onPressParagraph();
  }, [activeSelection, onClearSelection, onPressParagraph]);

  const handleTextLayout = useCallback((event: { nativeEvent: { lines: TextLineBox[] } }) => {
    const next = (event.nativeEvent.lines ?? []).map((line) => ({
      text: line.text ?? "",
      x: line.x,
      y: line.y,
      width: line.width,
      height: line.height,
    }));
    linesRef.current = next;
    setLines(next);
  }, []);

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      setLayoutWidth(event.nativeEvent.layout.width);
      measureBox();
    },
    [measureBox],
  );

  const segments = useMemo(() => {
    const annotationRanges = annotation
      ? findAnnotationRanges(annotation, paragraph).map((range) => ({
          start: range.start + PREFIX_LENGTH,
          end: range.end + PREFIX_LENGTH,
        }))
      : [];
    const selectionDisplay = activeSelection
      ? rawRangeToDisplay(activeSelection, rawLength, PREFIX_LENGTH)
      : null;
    return buildParagraphSegments(displayText, annotationRanges, selectionDisplay);
  }, [activeSelection, annotation, displayText, paragraph, rawLength]);

  const note = annotation?.note ?? "";
  const showMenu = Boolean(activeSelection && !dragging && lines.length > 0);
  const menuBox = useMemo(() => {
    if (!showMenu || !activeSelection) return null;
    const displayRange = rawRangeToDisplay(activeSelection, rawLength, PREFIX_LENGTH);
    if (!displayRange) return null;
    return selectionMenuBox(
      lines,
      displayRange.start,
      displayRange.end,
      layoutWidth > 0 ? layoutWidth : 320,
      MENU_WIDTH,
      MENU_HEIGHT,
    );
  }, [activeSelection, layoutWidth, lines, rawLength, showMenu]);
  const caretBox = useMemo(
    () => (dragging && caretOffsetDisplay !== null ? caretBoxAtOffset(lines, caretOffsetDisplay) : null),
    [caretOffsetDisplay, dragging, lines],
  );

  const paragraphLabel = activeSelection
    ? `第 ${paragraphIndex + 1} 段，已选中 ${Math.max(0, activeSelection.end - activeSelection.start)} 字，点按清除选区`
    : `第 ${paragraphIndex + 1} 段，点击摘录或写想法`;

  return (
    <View style={{ marginBottom: note ? 15 : 12, zIndex: activeSelection ? 20 : 0 }} onLayout={onLayout}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={paragraphLabel}
        accessibilityHint="点按打开摘录与想法面板；长按选中文字后可拖动调整范围"
        delayLongPress={LONG_PRESS_MS}
        onPress={handlePress}
        onPressIn={() => measureBox()}
        onLongPress={handleLongPress}
        onPressOut={handlePressOut}
        onTouchMove={handleTouchMove}
        onLayout={handleLayout}
        style={({ pressed }) => [
          styles.hit,
          activeSelection ? { backgroundColor: tokens.track } : null,
          pressed ? { opacity: 0.82 } : null,
        ]}
      >
        <View ref={wrapRef} collapsable={false}>
          <Text
            suppressHighlighting
            onTextLayout={handleTextLayout}
            style={[
              paragraphStyle,
              { color: tokens.text },
              activeSelection ? styles.selectingText : null,
            ]}
          >
            {segments.map((segment, index) => {
              if (!segment.ann && !segment.sel) return segment.text;
              return (
                <Text
                  key={`${index}-${segment.text.length}`}
                  style={{
                    backgroundColor: segment.sel
                      ? tokens.novelSelectionFill
                      : tokens.accentSoft,
                  }}
                >
                  {segment.text}
                </Text>
              );
            })}
          </Text>
        </View>
      </Pressable>

      {showMenu && menuBox && activeSelection ? (
        <View
          accessibilityLabel="文字选区操作"
          style={[
            styles.menu,
            {
              left: menuBox.left,
              top: menuBox.top,
              width: MENU_WIDTH,
              height: MENU_HEIGHT,
              backgroundColor: tokens.card,
              borderColor: tokens.cardBorder,
              shadowColor: tokens.ink,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="复制选中文字"
            onPress={() => onCopySelection(activeSelection.start, activeSelection.end)}
            style={({ pressed }) => [
              styles.menuButton,
              pressed ? { backgroundColor: tokens.track } : null,
            ]}
          >
            <AppIcon name="copy" size={15} color={tokens.textSoft} />
            <Text style={[styles.menuText, { color: tokens.textSoft }]}>复制</Text>
          </Pressable>
          <View style={[styles.menuDivider, { backgroundColor: tokens.separator }]} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="摘录选中文字"
            onPress={() => onExtractSelection(activeSelection.start, activeSelection.end)}
            style={({ pressed }) => [
              styles.menuButton,
              pressed ? { backgroundColor: tokens.track } : null,
            ]}
          >
            <Text style={[styles.menuText, styles.menuPrimary, { color: tokens.novelCaret }]}>
              摘录
            </Text>
          </Pressable>
        </View>
      ) : null}

      {dragging && caretBox ? (
        <View
          pointerEvents="none"
          style={[
            styles.caret,
            {
              left: caretBox.left - 1,
              top: caretBox.top - 2,
              height: caretBox.height + 4,
              backgroundColor: tokens.novelCaret,
              borderColor: tokens.card,
            },
          ]}
        />
      ) : null}

      {note ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`编辑这段的想法：${note}`}
          onPress={onPressParagraph}
          style={({ pressed }) => [
            styles.noteBar,
            {
              backgroundColor: tokens.track,
              borderLeftColor: tokens.accentFill,
            },
            pressed ? { opacity: 0.78 } : null,
          ]}
        >
          <AppIcon name="edit" size={13} color={tokens.muted} />
          <Text style={[styles.noteBarText, { color: tokens.textSoft }]} numberOfLines={2}>
            {note}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hit: {
    borderRadius: 8,
    marginHorizontal: -4,
    paddingHorizontal: 4,
  },
  selectingText: {
    // 选区激活时仅作命中提示，不加系统选区底色或手柄。
    userSelect: "none",
  },
  menu: {
    position: "absolute",
    zIndex: 30,
    elevation: 5,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOpacity: 0.22,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    overflow: "hidden",
  },
  menuButton: {
    flex: 1,
    minWidth: 0,
    height: MENU_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 6,
  },
  menuDivider: { width: StyleSheet.hairlineWidth, height: 20 },
  menuText: { fontSize: font.meta, fontWeight: "600" },
  menuPrimary: { fontWeight: "700" },
  caret: {
    position: "absolute",
    zIndex: 35,
    width: 4,
    borderRadius: 2,
    borderWidth: 0.75,
  },
  noteBar: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderLeftWidth: 2,
    borderRadius: 6,
  },
  noteBarText: {
    flex: 1,
    minWidth: 0,
    fontSize: font.label,
    lineHeight: 20,
  },
});