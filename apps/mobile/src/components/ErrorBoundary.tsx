// 顶层错误边界：任何渲染期异常都必须变成可读的错误页，不能白屏。
//
// 边界：
// - 只在渲染/生命周期抛错时生效（事件回调与异步 Promise 里的异常由各调用点自己处理）；
// - 只记录异常名与组件栈摘要，不写业务数据（SafeLog 会再脱敏）；
// - 「重试」重新挂载子树；如果错误来自持久化状态，用户仍可看到同一页而不是崩溃循环。
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, useColorScheme } from "react-native";

import { safeLog } from "../lib/safeLog";
import { font, palette, space } from "../theme/tokens";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

function BoundaryFallback({ error, onRetry }: { error: Error; onRetry: () => void }) {
  // 顶层边界可能包住 ThemeProvider：只能跟随系统配色，不能依赖业务主题上下文
  const scheme = useColorScheme();
  const tokens = palette(scheme === "dark" ? "dark" : "light");

  return (
    <View style={[styles.root, { backgroundColor: tokens.bg }]}>
      <Text style={[styles.title, { color: tokens.danger }]}>界面出现异常</Text>
      <Text style={[styles.body, { color: tokens.textSoft }]}>
        已阻止继续渲染，避免覆盖你的本地数据。可以重试一次；若反复出现，请重启应用。
      </Text>
      <Text numberOfLines={4} style={[styles.detail, { color: tokens.muted }]}>
        {error.message || error.name}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={onRetry}
        style={[styles.action, { backgroundColor: tokens.accentFill }]}
      >
        <Text style={[styles.actionText, { color: tokens.onAccent }]}>重试</Text>
      </Pressable>
    </View>
  );
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 只记异常名与组件栈首行：不写 props/state，避免把业务正文带进日志。
    safeLog.error("app", "界面渲染异常", {
      error: error.name,
      where: (info.componentStack ?? "").split("\n").find((line) => line.trim())?.trim() ?? "",
    });
  }

  private retry = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    if (this.state.error) {
      return <BoundaryFallback error={this.state.error} onRetry={this.retry} />;
    }
    return this.props.children;
  }
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space.sm,
    padding: space.xl,
  },
  title: {
    fontSize: font.title,
    fontWeight: "700",
    textAlign: "center",
  },
  body: {
    fontSize: font.body,
    lineHeight: 19,
    textAlign: "center",
  },
  detail: {
    fontSize: font.label,
    lineHeight: 16,
    textAlign: "center",
    maxWidth: 300,
  },
  action: {
    marginTop: space.md,
    minHeight: 44,
    minWidth: 120,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.lg,
  },
  actionText: {
    fontSize: font.body,
    fontWeight: "600",
  },
});
