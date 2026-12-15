// 文档扫描的四角校正框：四个可拖动角点 + 四条边线 + 实时提示。
//
// 坐标约定：quad 使用归一化坐标（0..1），与原生 `warpQuadAsync` 完全一致，
// 所以「预览里画在哪里」就是「原生裁哪里」，不需要再按显示尺寸换算一遍。
//
// 不用 react-native-svg：四条边用「绝对定位 + 旋转的细长 View」画，
// 与 ImageCropOverlay 的裁剪框保持同一套零依赖做法。
import { useMemo, useRef } from "react";
import { PanResponder, StyleSheet, Text, View } from "react-native";

import { space } from "../../../theme/tokens";
import type { Quad } from "../../../domain/scan/corners";

const CORNERS = ["tl", "tr", "br", "bl"] as const;
type CornerKey = (typeof CORNERS)[number];

/** 触控圆直径：比视觉圆点大一圈，手指按到附近就能选中。 */
const HANDLE_HIT = 44;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function placeOf(
  quad: Quad,
  display: { x: number; y: number; width: number; height: number },
): Record<CornerKey, { x: number; y: number }> {
  return {
    tl: { x: display.x + quad.tl.x * display.width, y: display.y + quad.tl.y * display.height },
    tr: { x: display.x + quad.tr.x * display.width, y: display.y + quad.tr.y * display.height },
    br: { x: display.x + quad.br.x * display.width, y: display.y + quad.br.y * display.height },
    bl: { x: display.x + quad.bl.x * display.width, y: display.y + quad.bl.y * display.height },
  };
}

export function QuadCropOverlay({
  quad,
  onChange,
  display,
  hint,
  invalidMessage,
}: {
  quad: Quad;
  onChange: (next: Quad) => void;
  display: { x: number; y: number; width: number; height: number };
  hint?: string;
  invalidMessage?: string | null;
}) {
  const active = useRef<CornerKey | null>(null);
  const origin = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (event) => {
          const { locationX, locationY } = event.nativeEvent;
          const places = placeOf(quad, display);
          let best: CornerKey = "tl";
          let bestScore = Number.POSITIVE_INFINITY;
          for (const key of CORNERS) {
            const score = Math.hypot(places[key].x - locationX, places[key].y - locationY);
            if (score < bestScore) {
              bestScore = score;
              best = key;
            }
          }
          // 按在画面空白处时也选中最近的角：手指离角点很远时一次性拖到纸角更快。
          active.current = best;
          origin.current = quad[best];
        },
        onPanResponderMove: (_event, gesture) => {
          const key = active.current;
          if (!key || display.width <= 0 || display.height <= 0) return;
          onChange({
            ...quad,
            [key]: {
              x: clamp01(origin.current.x + gesture.dx / display.width),
              y: clamp01(origin.current.y + gesture.dy / display.height),
            },
          });
        },
        onPanResponderRelease: () => {
          active.current = null;
        },
        onPanResponderTerminate: () => {
          active.current = null;
        },
      }),
    [display, onChange, quad],
  );

  const places = placeOf(quad, display);
  const edgeColor = invalidMessage ? "#FF6B6B" : "#FFFFFF";

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {CORNERS.map((key, index) => {
        const from = places[key];
        const to = places[CORNERS[(index + 1) % CORNERS.length]];
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        const angle = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
        return (
          <View
            key={`edge-${key}`}
            pointerEvents="none"
            style={[
              styles.edge,
              {
                left: (from.x + to.x) / 2 - length / 2,
                top: (from.y + to.y) / 2 - 1,
                width: length,
                backgroundColor: edgeColor,
                transform: [{ rotate: `${angle}deg` }],
              },
            ]}
          />
        );
      })}

      {CORNERS.map((key) => (
        <View
          key={`handle-${key}`}
          pointerEvents="none"
          style={[
            styles.handle,
            {
              left: places[key].x - HANDLE_HIT / 2,
              top: places[key].y - HANDLE_HIT / 2,
              borderColor: edgeColor,
            },
          ]}
        >
          <View style={[styles.handleDot, { backgroundColor: invalidMessage ? "#FF6B6B" : "#1677FF" }]} />
        </View>
      ))}

      <View style={StyleSheet.absoluteFill} {...responder.panHandlers} />

      <Text style={[styles.hint, invalidMessage ? styles.hintInvalid : null]}>
        {invalidMessage ?? hint ?? "拖动四个角到纸张的四个角上"}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  edge: { position: "absolute", height: 2, borderRadius: 1 },
  handle: {
    position: "absolute",
    width: HANDLE_HIT,
    height: HANDLE_HIT,
    borderRadius: HANDLE_HIT / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  handleDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: "#FFFFFF",
  },
  hint: {
    position: "absolute",
    left: space.md,
    right: space.md,
    bottom: space.md,
    color: "#FFFFFF",
    fontSize: 11,
    lineHeight: 15,
    textAlign: "center",
    backgroundColor: "rgba(0,0,0,0.45)",
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: 6,
    overflow: "hidden",
  },
  hintInvalid: { backgroundColor: "rgba(120,10,10,0.65)" },
});