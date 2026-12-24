// 小说搜索 / 阅读命中高亮文本：把纯函数切好的命中片段渲染成嵌套 Text。
// 只用 tokens.* 语义色；搜索结果页 activeIndex 传 -1（全部浅黄），阅读页传当前命中序号（蓝底白字）。
import { useMemo } from "react";
import {
  StyleSheet,
  Text,
  type LayoutChangeEvent,
  type StyleProp,
  type TextProps,
  type TextStyle,
} from "react-native";

import { splitNovelText } from "../lib/novelSearch";
import { useTheme } from "../theme/ThemeProvider";

export function NovelHighlightText({
  text,
  query,
  startIndex = 0,
  activeIndex = -1,
  prefix,
  emphasize = true,
  style,
  numberOfLines,
  onLayout,
  accessibilityRole,
}: {
  text: string;
  query: string;
  /** 命中序号起点（阅读页段落按标题 + 前文累计） */
  startIndex?: number;
  /** 当前命中序号（-1 表示没有当前处，所有命中用普通高亮色） */
  activeIndex?: number;
  /** 正文首行缩进等前缀，不参与高亮 */
  prefix?: string;
  emphasize?: boolean;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  onLayout?: (event: LayoutChangeEvent) => void;
  accessibilityRole?: TextProps["accessibilityRole"];
}) {
  const { tokens } = useTheme();
  const segments = useMemo(
    () => splitNovelText(text, query, startIndex),
    [text, query, startIndex],
  );
  const active = activeIndex >= 0 ? activeIndex : -1;

  return (
    <Text
      style={style}
      numberOfLines={numberOfLines}
      onLayout={onLayout}
      accessibilityRole={accessibilityRole}
    >
      {prefix ?? null}
      {segments.map((segment, index) => {
        if (!segment.hit) {
          return <Text key={`plain-${index}`}>{segment.text}</Text>;
        }
        const isActive = active >= 0 && segment.hitIndex === active;
        return (
          <Text
            key={`hit-${index}`}
            style={[
              emphasize ? styles.emphasize : null,
              {
                backgroundColor: isActive ? tokens.findMatchActive : tokens.findMatch,
                color: isActive ? tokens.onFindMatchActive : undefined,
              },
            ]}
          >
            {segment.text}
          </Text>
        );
      })}
    </Text>
  );
}

const styles = StyleSheet.create({
  emphasize: { fontWeight: "600" },
});