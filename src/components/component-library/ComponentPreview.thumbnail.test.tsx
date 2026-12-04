/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";
import ComponentPreview from "./ComponentPreview";
import { PREVIEW_COMPONENT_ID } from "./preview/componentIds";
import { PREVIEW_REGISTRY } from "./preview/registry";

afterEach(cleanup);

const THUMBNAILS = [
  [PREVIEW_COMPONENT_ID.ClipboardGroupCard, "clipboard-group"],
  [PREVIEW_COMPONENT_ID.ClipboardItemCard, "clipboard-item"],
  [PREVIEW_COMPONENT_ID.FileList, "file-list"],
  [PREVIEW_COMPONENT_ID.ShelfPanel, "shelf"],
  [PREVIEW_COMPONENT_ID.Toast, "toast"],
] as const;

describe("catalog business thumbnails", () => {
  it.each(THUMBNAILS)("renders %s without mounting the interactive preview host", (id, kind) => {
    const component = BUILTIN_MANIFEST.assets.find((item) => item.id === id);
    expect(component).toBeDefined();
    if (!component) throw new Error("Missing builtin asset");
    expect(PREVIEW_REGISTRY[id].interaction).toBe("interactive");
    expect(PREVIEW_REGISTRY[id].cardPreview).toBe(true);
    const { container } = render(<ComponentPreview component={component} variant="card" />);
    const thumbnail = container.querySelector(`[data-thumbnail="${kind}"]`);
    expect(thumbnail).not.toBeNull();
    expect(thumbnail?.querySelector("svg")).not.toBeNull();
    expect(container.querySelector(".cl-preview-host, iframe, button, input, a")).toBeNull();
  });
});
