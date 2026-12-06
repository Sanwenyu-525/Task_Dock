import type { MdBlock, MdInline } from "../../files/preview/markdownParse";

export const compact = (text: string) => text.replace(/\s+/g, " ").trim();

export function inlineText(nodes: MdInline[]): string {
  return nodes.map(node => {
    if (node.type === "text" || node.type === "code") return node.value;
    if (node.type === "break") return "\n";
    if ("children" in node) return inlineText(node.children);
    return "";
  }).join("");
}

export function blockText(block: MdBlock): string {
  switch (block.type) {
    case "heading":
    case "paragraph": return inlineText(block.children);
    case "quote": return block.blocks.map(blockText).join("\n");
    case "list": return block.items.map(item => item.blocks.map(blockText).join("\n")).join("\n");
    case "table": return block.rows.map(row => row.map(inlineText).join("：")).join("\n");
    default: return "";
  }
}

export function firstParagraph(block: MdBlock): string {
  if (block.type === "paragraph") {
    const text = compact(inlineText(block.children));
    return /[\p{L}\p{N}]/u.test(text) ? text : "";
  }
  const children = block.type === "quote" ? block.blocks : block.type === "list" ? block.items.flatMap(item => item.blocks) : [];
  return children.map(firstParagraph).find(text => /[\p{L}\p{N}]/u.test(text)) ?? "";
}
