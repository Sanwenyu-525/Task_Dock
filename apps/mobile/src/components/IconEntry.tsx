// 可点击的图标入口（四列网格单元）：图标底板 + 一行名称，热区 ≥ 44dp。
// 仅用于「真的有行为」的入口；未实现能力一律用 FeatureIconPlaceholder。
import { StyleSheet, Text, View, useWindowDimensions } from "react-native";

import { useTheme } from "../theme/ThemeProvider";
import { font, space } from "../theme/tokens";

import { IconTile } from "./IconTile";
import { type IconName } from "./icons/AppIcon";
import { PressableScale } from "./PressableScale";

export function IconEntry({
  icon,
  label,
  onPress,
  accessibilityHint,
  badge,
  variant = "default",
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  accessibilityHint?: string;
  /** 真实计数徽标（没有计数时不要传） */
  badge?: number;
  /**
   * default：四列工具网格；
   * grid：两列工作区网格，与 FeatureIconPlaceholder variant="grid" 同尺寸
   *       （46 底板 / 92 高 / 13sp 单行名称），真实入口与灰色占位混排时图标与名称对齐。
   */
  variant?: "default" | "grid";
}) {
  const { tokens } = useTheme();
  // 大字号下四列放不下「本机素材暂存」这类长标签：降为两列，避免半词截断。
  // Android 的 font_scale 是 float32（1.3 实为 1.29999995），不能用 >= 1.3。
  const { fontScale } = useWindowDimensions();
  const grid = variant === "grid";
  const wide = fontScale > 1.25;

  return (
    <PressableScale
      onPress={onPress}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      style={[styles.press, grid ? styles.pressGrid : wide ? styles.pressWide : null]}
      contentStyle={grid ? styles.contentGrid : styles.content}
      scaleTo={0.94}
    >
      <View>
        <IconTile name={icon} size={46} />
        {badge != null && badge > 0 ? (
          <View style={[styles.badge, { backgroundColor: tokens.accentFill }]}>
            <Text numberOfLines={1} style={[styles.badgeText, { color: tokens.onAccent }]}>
              {badge > 99 ? "99+" : badge}
            </Text>
          </View>
        ) : null}
      </View>
      <Text
        numberOfLines={grid ? 1 : 2}
        style={[grid ? styles.labelGrid : styles.label, { color: tokens.text }]}
      >
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  press: {
    flexBasis: "25%",
    flexGrow: 0,
    flexShrink: 1,
  },
  pressWide: {
    flexBasis: "50%",
  },
  // grid：与 FeatureIconPlaceholder variant="grid" 的两列格同宽同高（92dp）
  pressGrid: {
    flexBasis: "50%",
  },
  content: {
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: space.sm,
    minHeight: 84,
  },
  contentGrid: {
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: space.xs,
    paddingHorizontal: space.xs,
    minHeight: 92,
  },
  badge: {
    position: "absolute",
    top: -5,
    right: -8,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: font.label,
    fontWeight: "700",
  },
  label: {
    fontSize: font.label,
    fontWeight: "600",
    textAlign: "center",
    lineHeight: 16,
  },
  // 与 FeatureIconPlaceholder gridLabel 同字阶（13sp 单行），真实/占位同一基线
  labelGrid: {
    fontSize: font.meta,
    fontWeight: "600",
    textAlign: "center",
  },
});
