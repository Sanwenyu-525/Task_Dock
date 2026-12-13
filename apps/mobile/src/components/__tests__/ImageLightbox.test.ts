/* @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ImageLightbox, type LightboxImage } from "../ImageLightbox";

// 仅替换原生宿主边界，真实组件及父子组件的 Hooks、effects 和回调原样运行。
vi.mock("react-native", async () => {
  const React = await import("react");
  const host = (tag: string) => (props: Record<string, unknown>) => React.createElement(
    tag,
    { "aria-label": props.accessibilityLabel, onClick: props.onPress },
    props.children as React.ReactNode,
  );
  return {
    View: host("div"), Text: host("span"), ScrollView: host("div"), Pressable: host("button"),
    Image: (props: { source: { uri: string }; onError?: () => void }) => React.createElement("img", {
      src: props.source.uri, alt: "票据图片", onError: props.onError,
    }),
    Modal: (props: { children: React.ReactNode }) => React.createElement("div", { role: "dialog" }, props.children),
    FlatList: (props: { data: LightboxImage[]; renderItem: (row: { item: LightboxImage }) => React.ReactNode }) =>
      React.createElement("div", null, props.data.map((item) => React.createElement(
        React.Fragment, { key: item.uri }, props.renderItem({ item }),
      ))),
    Dimensions: { get: () => ({ width: 390, height: 844 }) },
    StyleSheet: { create: (styles: unknown) => styles },
  };
});
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock("../../theme/MotionProvider", () => ({ useReduceMotion: () => false }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));
vi.mock("../icons/AppIcon", () => ({ AppIcon: () => null }));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(visible: boolean, images: LightboxImage[], onClose = vi.fn(), initialIndex = 0) {
  await act(async () => {
    root.render(React.createElement(ImageLightbox, { visible, images, initialIndex, onClose }));
  });
}

describe("ImageLightbox 显隐生命周期", () => {
  it("同一组件隐藏→打开票据→关闭→再次打开，不改变Hook顺序", async () => {
    const images = [{ uri: "file:///receipt.jpg", name: "本机小票" }];
    const onClose = vi.fn(() => root.render(React.createElement(ImageLightbox, {
      visible: false, images: [], initialIndex: 0, onClose,
    })));
    await render(false, [], onClose);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await render(true, images, onClose);
    expect(container.textContent).toContain("本机小票");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("file:///receipt.jpg");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="关闭图片"]')!.click();
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await render(true, images, onClose);
    expect(container.textContent).toContain("1 / 1");
    expect(container.querySelector("img")).not.toBeNull();
  });

  it("visible保持true时空列表→有图→空列表→多图仍可渲染", async () => {
    await render(true, []);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await render(true, [{ uri: "file:///one.jpg", name: "第一张" }]);
    expect(container.textContent).toContain("第一张");
    await render(true, []);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await render(true, [{ uri: "file:///one.jpg" }, { uri: "file:///two.jpg", name: "第二张" }], vi.fn(), 1);
    expect(container.textContent).toContain("第二张");
    expect(container.textContent).toContain("2 / 2");
  });
});
