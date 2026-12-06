/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";
import ComponentPreview from "./ComponentPreview";
import { BUSINESS_THUMBNAIL_IDS, thumbnailFingerprint } from "./preview/businessThumbnails";
import { BUSINESS_THUMBNAIL_CACHE } from "./preview/thumbnailCache.generated";
import { defaultScenario, PREVIEW_REGISTRY } from "./preview/registry";

afterEach(cleanup);

describe("真实业务场景缩略缓存", () => {
  it("目录卡片仅消费当前源码指纹的真实截图，不挂载业务宿主", () => {
    expect(BUSINESS_THUMBNAIL_IDS).toHaveLength(5);
    for (const id of BUSINESS_THUMBNAIL_IDS) {
      const component = BUILTIN_MANIFEST.assets.find((asset) => asset.id === id)!;
      const { container, unmount } = render(<ComponentPreview component={component} variant="card" theme="light" />);
      const cached = BUSINESS_THUMBNAIL_CACHE[id];
      const fingerprint = thumbnailFingerprint(BUILTIN_MANIFEST.meta.sourceHash, defaultScenario(PREVIEW_REGISTRY[id]).scenarioId);
      expect(cached?.fingerprint, id).toBe(fingerprint);
      expect(container.querySelector("img")?.getAttribute("src")).toBe(cached.light);
      expect(container.querySelector("img")?.getAttribute("loading")).toBe("lazy");
      expect(container.querySelector(".cl-preview-host, iframe, button, input, .cl-business-thumbnail")).toBeNull();
      unmount();
    }
  });
});
