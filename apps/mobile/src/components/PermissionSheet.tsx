// 权限兜底弹层：只在系统已经标记「不再询问」时才会出现。
//
// 为什么不用 Alert.alert：RN Alert 在 Android 上落到系统原生 AlertDialog，字体和形状都不跟随
// 应用设计；同时「去设置」和主操作同权，像在逼用户去系统设置。统一改用应用自己的 BottomSheet：
// 主操作永远是不依赖该权限的替代路径（手动输入配对码 / 从相册选图 / 先用键盘输入），
// 「去系统设置开启」降级为底部次要文字链接——Android 一旦记录「不再询问」，应用无法再次呼叫
// 系统授权弹窗，所以设置只能做兜底，不能做第一选择。
import { StyleSheet, Text } from "react-native";

import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

import { BottomSheet } from "./BottomSheet";
import { PressableScale } from "./PressableScale";

export function PermissionSheet({
  visible,
  title,
  message,
  primaryLabel,
  onPrimary,
  fallbackLabel,
  onFallback,
  onRequestClose,
  accessibilityLabel,
}: {
  visible: boolean;
  title: string;
  message: string;
  /** 不依赖该权限的替代路径（最方便、最易理解的那个），放在主按钮 */
  primaryLabel: string;
  onPrimary: () => void;
  /** 去系统设置开启权限：仅作兜底，弱化成次要文字链接 */
  fallbackLabel: string;
  onFallback: () => void;
  onRequestClose: () => void;
  accessibilityLabel: string;
}) {
  const { tokens } = useTheme();

  return (
    <BottomSheet
      visible={visible}
      onRequestClose={onRequestClose}
      accessibilityLabel={accessibilityLabel}
    >
      <Text style={[styles.title, { color: tokens.text }]}>{title}</Text>
      <Text style={[styles.body, { color: tokens.muted }]}>{message}</Text>
      <PressableScale
        onPress={onPrimary}
        accessibilityRole="button"
        accessibilityLabel={primaryLabel}
        style={styles.primaryPress}
        contentStyle={[styles.primary, { backgroundColor: tokens.accentFill }]}
      >
        <Text style={[styles.primaryText, { color: tokens.onAccent }]}>{primaryLabel}</Text>
      </PressableScale>
      <PressableScale
        onPress={onFallback}
        accessibilityRole="button"
        accessibilityLabel={fallbackLabel}
        style={styles.fallbackPress}
        contentStyle={styles.fallback}
      >
        <Text style={[styles.fallbackText, { color: tokens.muted }]}>{fallbackLabel}</Text>
      </PressableScale>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: font.title, fontWeight: "700", paddingBottom: space.xs },
  body: { fontSize: font.meta, lineHeight: 20, paddingBottom: space.md },
  primaryPress: { width: "100%" },
  primary: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.row,
    paddingHorizontal: space.md,
  },
  primaryText: { fontSize: font.body, fontWeight: "700" },
  fallbackPress: { width: "100%", marginTop: space.xs },
  fallback: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  fallbackText: { fontSize: font.meta, fontWeight: "600", textDecorationLine: "underline" },
});