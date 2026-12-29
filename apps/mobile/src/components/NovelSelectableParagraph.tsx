// 小说正文可划词段落（v2.0 接入）：
// - 点按：打开摘录与想法面板；
// - 长按 480ms：选中触点所在整句并进入选区，继续拖动按字符调整范围（当前选区使用品牌色）；
// - 拖拽中只在字符边界显示一条细竖线光标，松手隐藏并弹出「复制 / 摘录」菜单；
// - 选区已有数据高亮按摘录子串范围显示，不再整段铺底色；搜索命中时由阅读页改用 NovelHighlightText。
// 说明：React Native 不暴露原生 Text 选区范围；这里用 onTextLayout 行盒 + 触点坐标换算字符偏移实现，
// 几何计算在 lib/novelSelection.ts（有纯函数单测）；本组件不读写存储，动作由阅读页回调处理。
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  Pressable,
  findNodeHandle,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type StyleProp,
  type TextStyle,
} from "react-native";

import {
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
  selectionMenuReserveHeight,
  snapParagraphOffset,
  type CaretBox,
  type TextLineBox,
} from "../lib/novelSelection";
import { useTheme } from "../theme/ThemeProvider";
import { font } from "../theme/tokens";
import { novelMarkerTone } from "../theme/novelMarkerTone";
import { buildNovelMarkerSegments, summarizeSavedNovelMarkers, type NovelMarkerChapterContext } from "../lib/novelSavedMarkerRanges";

import { AppIcon } from "./icons/AppIcon";
import { nativeNovelTextLayoutAvailable,nativeNovelCaret,nativeNovelPoint,nativeNovelLines,nativeNovelBounds,type NativeReaderLines,type NativeReaderBounds } from "../../modules/novel-text-layout";

const PREFIX_LENGTH = PARAGRAPH_INDENT.length;
const LONG_PRESS_MS = 480;
const RELEASE_POINT_TIMEOUT_MS = 600;
const MENU_WIDTH = 216;
export interface ParagraphSelectionProbe {
  bounds():Promise<{x:number;y:number;width:number;height:number}|null>;
  point(x:number,y:number):Promise<{offset:number;exact:boolean}|null>;
  pageLayout(contentTag:number):Promise<{text:NativeReaderLines;note:NativeReaderBounds|null}|null>;
}
export type SelectionHandleEdge="start"|"end";
const MENU_HEIGHT = 44;

export interface ParagraphSelectionRange {
  start: number;
  end: number;
}

export function NovelSelectableParagraph({
  paragraph,
  paragraphIndex,
  paragraphStyle,
  annotations,
  markerContext,
  activeSelection,
  onLayout,
  onPressParagraph,
  onClearSelection,
  onSelectionChange,
  onSelectionEnd,
  onSelectionDraggingChange,
  onCopySelection,
  onExtractSelection,
  onAnnotateSelection,
  onRegisterSelectionProbe,
  handleOffsets,
  selectionMenuVisible=true,
  selectionIsDragging=false,
  selectionExact=true,
  onHandleStart,onHandleMove,onHandleEnd,
  onSelectionUnavailable,retainedHandle,onHandleAdjust,
}: {
  paragraph: string;
  paragraphIndex: number;
  /** 阅读设置生成的正文排版样式（字号 / 行高 / 字体） */
  paragraphStyle: StyleProp<TextStyle>;
  annotations: readonly NovelAnnotation[];
  markerContext: NovelMarkerChapterContext;
  /** 当前选区（原文下标）；仅当选区属于本段时由阅读页传入，否则为 null */
  activeSelection: ParagraphSelectionRange | null;
  /** 段落外层布局回调（阅读页用于定位跳转到该段） */
  onLayout?: (event: LayoutChangeEvent) => void;
  onPressParagraph: () => void;
  onClearSelection: () => void;
  onSelectionChange: (range: ParagraphSelectionRange,exact?:boolean) => void;
  onSelectionEnd?: (range: ParagraphSelectionRange) => void;
  onSelectionDraggingChange?: (dragging: boolean) => void;
  onCopySelection: (start: number, end: number) => void;
  onExtractSelection: (start: number, end: number) => void;
  onAnnotateSelection?: (start:number,end:number)=>void;
  onRegisterSelectionProbe?:(index:number,probe:ParagraphSelectionProbe|null)=>void;
  handleOffsets?:{start?:number;end?:number};
  selectionMenuVisible?:boolean;selectionIsDragging?:boolean;selectionExact?:boolean;
  onHandleStart?:(edge:SelectionHandleEdge,index:number,x:number,y:number)=>void;
  onHandleMove?:(x:number,y:number)=>void;
  onHandleEnd?:()=>void;
  onSelectionUnavailable?:()=>void;
  retainedHandle?:SelectionHandleEdge;
  onHandleAdjust?:(edge:SelectionHandleEdge,delta:number)=>void;
}) {
  const { tokens } = useTheme();
  const selectionTone = novelMarkerTone(tokens, "selection");
  const excerptTone = novelMarkerTone(tokens, "excerpt");
  const annotationTone = novelMarkerTone(tokens, "annotation");
  const markerSummary = useMemo(() => summarizeSavedNovelMarkers(annotations, paragraph, markerContext),
    [annotations, paragraph, markerContext.content, markerContext.paragraphIndex, markerContext.mode]);
  const note = markerSummary.noteBarText;
  const noteTone = novelMarkerTone(tokens, markerSummary.noteKind);
  const unknownTone = novelMarkerTone(tokens,"unknown");
  const singleLocatedNote = markerSummary.single?.provenance === "explicit" && markerSummary.single.kind === "annotation" && !markerSummary.unlocatedCount;
  const displayText = useMemo(() => `${PARAGRAPH_INDENT}${paragraph}`, [paragraph]);
  const rawLength = paragraph.length;
  const [lines, setLines] = useState<TextLineBox[]>([]);
  const [layoutWidth, setLayoutWidth] = useState(0);
  const [layoutHeight, setLayoutHeight] = useState(0);
  const [noteBarHeight, setNoteBarHeight] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [caretOffsetDisplay, setCaretOffsetDisplay] = useState<number | null>(null);

  const wrapRef = useRef<ComponentRef<typeof View>>(null);
  const textRef=useRef<ComponentRef<typeof Text>>(null);
  const noteRef=useRef<ComponentRef<typeof Pressable>>(null);
  const mountedRef=useRef(true);
  const gestureSequence=useRef(0);
  const currentText=useRef(displayText);currentText.current=displayText;
  const [handleGeometry,setHandleGeometry]=useState<{start?:CaretBox;end?:CaretBox}>({});
  const lastHandleGeometry=useRef<{start?:CaretBox;end?:CaretBox}>({});
  const pendingPointRef = useRef<number | null>(null);
  const releasePendingRef = useRef(false);
  const queuedPointRef = useRef<{ x: number; y: number } | null>(null);
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      gestureSequence.current++;
      if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
    };
  }, []);

  const boxRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const linesRef = useRef<TextLineBox[]>([]);
  const draggingRef = useRef(false);
  const anchorRawRef = useRef<number | null>(null);
  const longPressFiredRef = useRef(false);
  const activeSelectionRef = useRef<ParagraphSelectionRange | null>(activeSelection);
  activeSelectionRef.current = activeSelection;

  const measuredTextRef = useRef(displayText);
  // Standalone component instances can also receive a different paragraph in
  // place. At that boundary no pending gesture may become active on new text.
  useEffect(() => {
    if (measuredTextRef.current === displayText) return;
    measuredTextRef.current = displayText;
    gestureSequence.current++;
    pendingPointRef.current = null;
    releasePendingRef.current = false;
    queuedPointRef.current = null;
    if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = null;
    if (draggingRef.current) {
      draggingRef.current = false;
      anchorRawRef.current = null;
      setDragging(false);
      setCaretOffsetDisplay(null);
      onSelectionDraggingChange?.(false);
    }
  }, [displayText,onSelectionDraggingChange]);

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

  const probe=useMemo<ParagraphSelectionProbe>(()=>({
    async pageLayout(contentTag){
      if(!mountedRef.current || currentText.current!==displayText)return null;
      const text=await nativeNovelLines(findNodeHandle(textRef.current)??null,displayText,contentTag);
      if(!text || !mountedRef.current || currentText.current!==displayText)return null;
      const noteBounds=note ? await nativeNovelBounds(findNodeHandle(noteRef.current)??null,contentTag) : null;
      if((note && !noteBounds) || !mountedRef.current || currentText.current!==displayText)return null;
      return {text,note:noteBounds};
    },
    async bounds(){
      if(!mountedRef.current || currentText.current!==displayText)return null;
      if(nativeNovelTextLayoutAvailable){
        const geometry=await nativeNovelCaret(findNodeHandle(textRef.current) ?? null,displayText,PREFIX_LENGTH);
        return geometry && mountedRef.current && currentText.current===displayText ?
          {x:geometry.rootLeft,y:geometry.rootTop,width:geometry.width,height:geometry.textHeight}:null;
      }
      return new Promise(resolve=>measureBox(box=>resolve(mountedRef.current && currentText.current===displayText && box.width>0 ? box:null)));
    },
    async point(x,y){
      if(!mountedRef.current || currentText.current!==displayText)return null;
      if(nativeNovelTextLayoutAvailable){
        const result=await nativeNovelPoint(findNodeHandle(textRef.current) ?? null,displayText,x,y);
        if(!result || !mountedRef.current || currentText.current!==displayText)return null;
        return {offset:snapParagraphOffset(paragraph,displayOffsetToRaw(result.offset,rawLength,PREFIX_LENGTH)),exact:true};
      }
      const box=await new Promise<{x:number;y:number;width:number;height:number}>(resolve=>measureBox(resolve));
      if(!mountedRef.current || currentText.current!==displayText || box.width<=0 || linesRef.current.length===0)return null;
      return {offset:snapParagraphOffset(paragraph,pointToRawOffset(x,y,box)),exact:false};
    },
  }),[displayText,measureBox,paragraph,pointToRawOffset,rawLength,note]);
  useEffect(()=>{
    onRegisterSelectionProbe?.(paragraphIndex,probe);
    return()=>onRegisterSelectionProbe?.(paragraphIndex,null);
  },[paragraphIndex,probe,onRegisterSelectionProbe]);

  const emitRange = useCallback(
    (range: ParagraphSelectionRange,exact:boolean) => {
      const start = snapParagraphOffset(paragraph,range.start);
      const end = snapParagraphOffset(paragraph,range.end);
      if (end <= start) return;
      const next = { start, end };
      const prev = activeSelectionRef.current;
      if (!prev || prev.start !== start || prev.end !== end) {
        activeSelectionRef.current=next;
        onSelectionChange(next,exact);
      }
    },
    [onSelectionChange, paragraph],
  );

  const finishDragging = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    // Invalidate outstanding native geometry after finishing or timing out.
    gestureSequence.current++;
    pendingPointRef.current = null;
    releasePendingRef.current = false;
    queuedPointRef.current = null;
    if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = null;
    anchorRawRef.current = null;
    setDragging(false);
    setCaretOffsetDisplay(null);
    onSelectionDraggingChange?.(false);
    const current = activeSelectionRef.current;
    if (current) onSelectionEnd?.({ start: current.start, end: current.end });
  }, [onSelectionDraggingChange, onSelectionEnd]);

  const resolveMove = useCallback((pageX:number,pageY:number) => {
    const anchor = anchorRawRef.current;
    if (!draggingRef.current || anchor === null) return;
    const sequence = ++gestureSequence.current;
    pendingPointRef.current = sequence;
    void probe.point(pageX,pageY).then(result => {
      if (!result || !draggingRef.current || sequence !== gestureSequence.current ||
          !mountedRef.current || currentText.current !== displayText) return;
      const focusRaw = result.offset;
      const range = clampDragRange(anchor,focusRaw,rawLength);
      setCaretOffsetDisplay(focusRaw + PREFIX_LENGTH);
      emitRange(range,result.exact);
    }).catch(() => undefined).finally(() => {
      if (!mountedRef.current || pendingPointRef.current !== sequence) return;
      pendingPointRef.current = null;
      if (releasePendingRef.current) finishDragging();
    });
  }, [displayText, emitRange, finishDragging, probe, rawLength]);

  const handleLongPress = useCallback(
    (event: GestureResponderEvent) => {
      const { pageX, pageY } = event.nativeEvent;
      longPressFiredRef.current = true;
      draggingRef.current=true;
      releasePendingRef.current=false;
      queuedPointRef.current=null;
      setDragging(true);
      onSelectionDraggingChange?.(true);
      const sequence=++gestureSequence.current;
      pendingPointRef.current=sequence;
      void probe.point(pageX,pageY).then(result=>{
        if(!mountedRef.current || currentText.current!==displayText || sequence!==gestureSequence.current)return;
        if(!result){finishDragging();onSelectionUnavailable?.();return;}
        const rawOffset=result.offset;
        const sentence = findSentenceRangeAtOffset(paragraph, rawOffset);
        const range = sentence
          ? { start: sentence.start, end: sentence.end }
          : { start: 0, end: rawLength };
        if (range.end <= range.start){finishDragging();return;}
        anchorRawRef.current=rawOffset;
        setCaretOffsetDisplay(rawOffset+PREFIX_LENGTH);
        emitRange(range,result.exact);
        // The finger may already have moved while the bridge resolves the
        // initial long press. Keep the latest actual endpoint, including release.
        const pending = queuedPointRef.current;
        queuedPointRef.current = null;
        if (pending) resolveMove(pending.x,pending.y);
      }).catch(() => {
        if(mountedRef.current && sequence===gestureSequence.current){
          finishDragging();onSelectionUnavailable?.();
        }
      }).finally(() => {
        if (!mountedRef.current || pendingPointRef.current !== sequence) return;
        pendingPointRef.current=null;
        if(releasePendingRef.current)finishDragging();
      });
    },
    [emitRange,finishDragging,onSelectionDraggingChange,onSelectionUnavailable,paragraph,probe,displayText,rawLength,resolveMove],
  );

  const handleTouchMove = useCallback(
    (event: GestureResponderEvent) => {
      if (!draggingRef.current || releasePendingRef.current) return;
      const {pageX,pageY}=event.nativeEvent;
      if (anchorRawRef.current===null) {
        queuedPointRef.current={x:pageX,y:pageY};
        return;
      }
      resolveMove(pageX,pageY);
    },
    [resolveMove],
  );

  const handlePressOut = useCallback(() => {
    if (!draggingRef.current || pendingPointRef.current===null) {finishDragging();return;}
    // Don't reveal a copy/annotation menu for a superseded endpoint. Allow
    // the last native point to finish, but never leave scrolling locked.
    releasePendingRef.current=true;
    if (!releaseTimerRef.current) releaseTimerRef.current=setTimeout(finishDragging,RELEASE_POINT_TIMEOUT_MS);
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
      setLayoutHeight(event.nativeEvent.layout.height);
      measureBox();
    },
    [measureBox],
  );

  const segments = useMemo(() => {
    const annotationRanges = markerSummary.ranges.map((range) => ({
      ...range,
      start: range.start + PREFIX_LENGTH,
      end: range.end + PREFIX_LENGTH,
    }));
    const selectionDisplay = activeSelection
      ? rawRangeToDisplay(activeSelection, rawLength, PREFIX_LENGTH)
      : null;
    return buildNovelMarkerSegments(displayText, annotationRanges, selectionDisplay);
  }, [activeSelection, markerSummary.ranges, displayText, rawLength]);
  const startOffset=handleOffsets?.start,endOffset=handleOffsets?.end;
  useEffect(()=>{
    let valid=true;
    const geometry=async(offset:number|undefined,affinityEnd:boolean)=>{
      if(offset===undefined)return undefined;
      if(nativeNovelTextLayoutAvailable){
        const result=await nativeNovelCaret(findNodeHandle(textRef.current) ?? null,displayText,offset+PREFIX_LENGTH,affinityEnd);
        return result && result.offset===offset+PREFIX_LENGTH ? {left:result.left,top:result.top,height:result.height}:undefined;
      }
      return caretBoxAtOffset(lines,offset+PREFIX_LENGTH)??undefined;
    };
    void Promise.all([geometry(startOffset,false),geometry(endOffset,true)]).then(([start,end])=>{
      if(valid && mountedRef.current && currentText.current===displayText){
        if(start)lastHandleGeometry.current.start=start;if(end)lastHandleGeometry.current.end=end;
        setHandleGeometry({start,end});
      }
    });
    return()=>{valid=false};
  },[displayText,lines,startOffset,endOffset]);
  const showMenu = Boolean((activeSelection || startOffset!==undefined || endOffset!==undefined) && selectionMenuVisible && !dragging && !selectionIsDragging && lines.length > 0);
  const menuBox = useMemo(() => {
    if (!showMenu) return null;
    const displayRange = rawRangeToDisplay(activeSelection,rawLength,PREFIX_LENGTH) ?? {start:(startOffset??endOffset??0)+PREFIX_LENGTH,end:(endOffset??startOffset??0)+PREFIX_LENGTH};
    return selectionMenuBox(
      lines,
      displayRange.start,
      displayRange.end,
      layoutWidth > 0 ? layoutWidth : 320,
      MENU_WIDTH,
      MENU_HEIGHT,
    );
  }, [activeSelection, layoutWidth, lines, rawLength, showMenu,startOffset,endOffset]);
  const menuReserveHeight = useMemo(() => {
    if (!showMenu || !menuBox) return 0;
    // 段落基础高度 = 正文 Pressable 高度 + 摘录/批注条（marginTop 8 + 自身高度）。
    const baseHeight = layoutHeight + (note ? 8 + noteBarHeight : 0);
    // 非精确模式还有一行「近似选字」提示，紧贴菜单下方，给它的可见高度留余量。
    const trailingHeight = selectionExact ? 0 : 22;
    return selectionMenuReserveHeight(menuBox, baseHeight, MENU_HEIGHT, trailingHeight);
  }, [layoutHeight, menuBox, note, noteBarHeight, selectionExact, showMenu]);
  const caretBox = useMemo(
    () => (dragging && caretOffsetDisplay !== null ? caretBoxAtOffset(lines, caretOffsetDisplay) : null),
    [caretOffsetDisplay, dragging, lines],
  );

  const paragraphLabel = activeSelection
    ? `第 ${paragraphIndex + 1} 段，已选中 ${Math.max(0, activeSelection.end - activeSelection.start)} 字，点按清除选区`
    : `第 ${paragraphIndex + 1} 段${markerSummary.label ? `，已有${markerSummary.label}` : ""}，点击摘录或写想法`;

  return (
    <View style={{ marginBottom: note ? 15 : 12, zIndex: activeSelection || startOffset!==undefined || endOffset!==undefined ? 20 : 0 }} onLayout={onLayout}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={paragraphLabel}
        accessibilityHint="点按打开摘录与想法面板；长按选中文字后可拖动调整范围"
        delayLongPress={LONG_PRESS_MS}
        onPress={handlePress}
        onPressIn={() => {finishDragging();longPressFiredRef.current=false;gestureSequence.current++;measureBox();}}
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
        {/* Keep text children out of hit testing: splitting <Text> spans during an active
            selection must not replace the native touch target and drop pressOut/touchEnd. */}
        <View ref={wrapRef} collapsable={false} pointerEvents="none">
          <Text
            ref={textRef}
            suppressHighlighting
            onTextLayout={handleTextLayout}
            style={[
              paragraphStyle,
              { color: tokens.text },
              activeSelection ? styles.selectingText : null,
            ]}
          >
            {segments.map((segment, index) => {
              if (!segment.kind) return segment.text;
              return (
                <Text
                  key={`${index}-${segment.text.length}`}
                  style={{
                    backgroundColor: segment.kind === "selection" ? selectionTone.fill
                      : segment.kind === "annotation" ? annotationTone.fill : segment.kind === "excerpt" ? excerptTone.fill : unknownTone.fill,
                  }}
                >
                  {segment.text}
                </Text>
              );
            })}
          </Text>
        </View>
      </Pressable>

      {showMenu && menuBox ? (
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
            onPress={() => onCopySelection(activeSelection?.start??0,activeSelection?.end??rawLength)}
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
            onPress={() => onExtractSelection(activeSelection?.start??0,activeSelection?.end??rawLength)}
            style={({ pressed }) => [
              styles.menuButton,
              pressed ? { backgroundColor: tokens.track } : null,
            ]}
          >
            <Text style={[styles.menuText, styles.menuPrimary, { color: excerptTone.ink }]}>
              摘录
            </Text>
          </Pressable>
          {onAnnotateSelection ? <>
            <View style={[styles.menuDivider,{backgroundColor:tokens.separator}]}/>
            <Pressable accessibilityRole="button" accessibilityLabel="批注选中文字"
              onPress={()=>onAnnotateSelection(activeSelection?.start??0,activeSelection?.end??rawLength)}
              style={({pressed})=>[styles.menuButton,pressed?{backgroundColor:tokens.track}:null]}>
              <Text style={[styles.menuText,styles.menuPrimary,{color:annotationTone.ink}]}>批注</Text>
            </Pressable>
          </>:null}
        </View>
      ) : null}

      {showMenu && !selectionExact ? <Text accessibilityLabel="旧版近似选字模式" style={[styles.approximate,{color:tokens.muted,top:(menuBox?.top??0)+MENU_HEIGHT}]}>近似选字 · 更新完整包可用精确选择</Text>:null}
      {(["start","end"] as const).map(edge=>{
        const visibleBox=(edge==="start"?startOffset:endOffset)!==undefined?handleGeometry[edge]:undefined;
        const box=visibleBox??(retainedHandle===edge?lastHandleGeometry.current[edge]:undefined);
        if(!box || !onHandleStart || !onHandleMove || !onHandleEnd)return null;
        const upper=edge==="start";
        return <View key={edge} accessible accessibilityRole="adjustable" accessibilityLabel={upper?"拖动选择起点":"拖动选择终点"}
          onStartShouldSetResponder={()=>true} onMoveShouldSetResponder={()=>true}
          onResponderGrant={event=>onHandleStart(edge,paragraphIndex,event.nativeEvent.pageX,event.nativeEvent.pageY)}
          onResponderMove={event=>onHandleMove(event.nativeEvent.pageX,event.nativeEvent.pageY)}
          onResponderRelease={onHandleEnd} onResponderTerminate={onHandleEnd}
          onResponderTerminationRequest={()=>false}
          accessibilityActions={[{name:"increment",label:"向后移动一个字符"},{name:"decrement",label:"向前移动一个字符"}]}
          onAccessibilityAction={event=>{const name=event.nativeEvent.actionName;if(name==="increment"||name==="decrement")onHandleAdjust?.(edge,name==="increment"?1:-1);}}
          style={[styles.selectionHandle,{left:box.left-22,top:upper?box.top-34:box.top+box.height-10,opacity:visibleBox?1:0}]}>
          <View pointerEvents="none" style={[styles.handleDot,{backgroundColor:selectionTone.ink,alignSelf:"center",marginTop:upper?28:4}]}/>
        </View>;
      })}
      {dragging && !nativeNovelTextLayoutAvailable && caretBox ? (
        <View
          pointerEvents="none"
          style={[
            styles.caret,
            {
              left: caretBox.left - 1,
              top: caretBox.top - 2,
              height: caretBox.height + 4,
              backgroundColor: selectionTone.ink,
              borderColor: tokens.card,
            },
          ]}
        />
      ) : null}

      {note ? (
        <Pressable
          ref={noteRef}
          collapsable={false}
          accessibilityRole="button"
          accessibilityLabel={singleLocatedNote ? `编辑这段的批注：${note}` : `查看这段的摘录与批注：${note}`}
          onPress={onPressParagraph}
          onLayout={(event) => setNoteBarHeight(event.nativeEvent.layout.height)}
          style={({ pressed }) => [
            styles.noteBar,
            {
              backgroundColor: noteTone.fill,
              borderLeftColor: noteTone.ink,
            },
            pressed ? { opacity: 0.78 } : null,
          ]}
        >
          <AppIcon name={noteTone.icon} size={13} color={noteTone.ink} />
          <Text style={[styles.noteBarText, { color: tokens.textSoft }]} numberOfLines={2}>
            {note}
          </Text>
        </Pressable>
      ) : null}

      {menuReserveHeight > 0 ? (
        // 透明占位撑开段落容器：Android 触摸分发不会命中父视图边界外的绝对定位菜单。
        <View pointerEvents="none" style={{ height: menuReserveHeight }} />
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
  selectionHandle:{position:"absolute",zIndex:45,elevation:6,width:44,height:44,alignItems:"center"},
  handleDot:{width:12,height:12,borderRadius:6},
  approximate:{position:"absolute",zIndex:31,left:4,fontSize:font.label},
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