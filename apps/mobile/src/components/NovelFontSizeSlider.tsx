// 阅读字号滑块（14–24）：无第三方依赖的离散滑块，44dp 触摸高度。
// 拖动 / 点按轨道立即回调整数；读屏可用「增大 / 减小」动作逐档调整。
import { useMemo, useRef, useState } from "react";
import { PanResponder, StyleSheet, View } from "react-native";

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

  const panResponder = useMemo(() => {
    const applyFromX = (locationX: number) => {
      const trackWidth = widthRef.current - THUMB_SIZE;
      if (!(trackWidth > 0)) return;
      const ratio = Math.max(0, Math.min(1, (locationX - THUMB_SIZE / 2) / trackWidth));
      const next = Math.round(min + ratio * (max - min));
      if (next === lastSentRef.current) return;
      lastSentRef.current = next;
      onChangeRef.current(next);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        lastSentRef.current = valueRef.current;
        applyFromX(event.nativeEvent.locationX);
      },
      onPanResponderMove: (event) => applyFromX(event.nativeEvent.locationX),
    });
  }, [min, max]);

  const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  const usableWidth = Math.max(0, width - THUMB_SIZE);

  const step = (delta: number) => {
    const next = Math.max(min, Math.min(max, Math.round(value) + delta));
    if (next !== value) onChange(next);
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