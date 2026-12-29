// 阅读字号滑块（14–24）：无第三方依赖的离散滑块，44dp 触摸高度。
// 拖动 / 点按轨道立即回调整数；读屏可用「增大 / 减小」动作逐档调整。
import { useCallback, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, StyleSheet, View } from "react-native";

import { useTheme } from "../theme/ThemeProvider";

const THUMB_SIZE = 22;
const TOUCH_HEIGHT = 44;

export function NovelFontSizeSlider({
  value,
  min,
  max,
  onChange,
  accessibilityLabel,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  accessibilityLabel: string;
}) {
  const { tokens } = useTheme();
  const [width, setWidth] = useState(0);
  const widthRef = useRef(0);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const lastSentRef = useRef(value);
  valueRef.current = value;
  onChangeRef.current = onChange;

  const applyFromX = useCallback((locationX: number) => {
    const trackWidth = widthRef.current - THUMB_SIZE;
    if (!(trackWidth > 0) || !Number.isFinite(locationX)) return;
    const ratio = Math.max(0, Math.min(1, (locationX - THUMB_SIZE / 2) / trackWidth));
    const next = Math.round(min + ratio * (max - min));
    if (next === lastSentRef.current) return;
    lastSentRef.current = next;
    valueRef.current = next;
    onChangeRef.current(next);
  }, [min, max]);

  const panResponder = useMemo(() => {
    const horizontal = (dx: number, dy: number, touches: number) => touches === 1 &&
      Number.isFinite(dx) && Number.isFinite(dy) && Math.abs(dx) >= 7 && Math.abs(dx) > Math.abs(dy) * 1.4;
    return PanResponder.create({
      // A finger starting over the slider may actually be scrolling the
      // settings sheet. Claim only intentional horizontal motion.
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponderCapture: (_event, gesture) => horizontal(gesture.dx, gesture.dy, gesture.numberActiveTouches),
      onMoveShouldSetPanResponder: (_event, gesture) => horizontal(gesture.dx, gesture.dy, gesture.numberActiveTouches),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        lastSentRef.current = valueRef.current;
        applyFromX(event.nativeEvent.locationX);
      },
      onPanResponderMove: (event, gesture) => {
        if (gesture.numberActiveTouches === 1) applyFromX(event.nativeEvent.locationX);
      },
    });
  }, [applyFromX]);

  const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  const usableWidth = Math.max(0, width - THUMB_SIZE);

  const step = (delta: number) => {
    const next = Math.max(min, Math.min(max, Math.round(valueRef.current) + delta));
    if (next !== valueRef.current) {
      valueRef.current = next;
      lastSentRef.current = next;
      onChangeRef.current(next);
    }
  };

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min, max, now: value }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "increment") step(1);
        else if (event.nativeEvent.actionName === "decrement") step(-1);
      }}
      onLayout={(event) => {
        const nextWidth = event.nativeEvent.layout.width;
        widthRef.current = nextWidth;
        setWidth(nextWidth);
      }}
      style={styles.touch}
      {...panResponder.panHandlers}
    >
      {/* Tap-to-adjust uses normal Pressable cancellation when the surrounding
          ScrollView claims a vertical drag. It is not a second accessible control. */}
      <Pressable
        accessible={false}
        importantForAccessibility="no"
        onPress={(event) => {
          lastSentRef.current = valueRef.current;
          applyFromX(event.nativeEvent.locationX);
        }}
        style={StyleSheet.absoluteFill}
      />
      <View
        pointerEvents="none"
        style={[
          styles.track,
          {
            left: THUMB_SIZE / 2,
            right: THUMB_SIZE / 2,
            backgroundColor: tokens.track,
          },
        ]}
      />
      <View
        pointerEvents="none"
        style={[
          styles.fill,
          {
            left: THUMB_SIZE / 2,
            width: usableWidth * ratio,
            backgroundColor: tokens.accentFill,
          },
        ]}
      />
      {width > 0 ? (
        <View
          pointerEvents="none"
          style={[
            styles.thumb,
            {
              left: usableWidth * ratio,
              backgroundColor: tokens.card,
              borderColor: tokens.accentFill,
            },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  touch: {
    flex: 1,
    minWidth: 0,
    height: TOUCH_HEIGHT,
    justifyContent: "center",
  },
  track: {
    position: "absolute",
    height: 4,
    borderRadius: 999,
  },
  fill: {
    position: "absolute",
    height: 4,
    borderRadius: 999,
  },
  thumb: {
    position: "absolute",
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    borderWidth: 2,
  },
});