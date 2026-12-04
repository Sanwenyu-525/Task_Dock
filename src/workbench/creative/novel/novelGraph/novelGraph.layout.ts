import type { GraphEdge, GraphNode } from "./novelGraph.project";
export const CARD_W = 150;
export const CARD_H = 58;
const STEP_X = 235;
const STEP_Y = 115;
const PAD = 44;

export function layoutNovelGraph(nodes: GraphNode[], edges: GraphEdge[]) {
  const neighbors = new Map(nodes.map(n => [n.id, new Set<string>()]));
  for (const edge of edges) {
    neighbors.get(edge.from)?.add(edge.to);
    neighbors.get(edge.to)?.add(edge.from);
  }
  const sorted = nodes.map(n => n.id).sort((a, b) =>
    (neighbors.get(b)?.size ?? 0) - (neighbors.get(a)?.size ?? 0) || a.localeCompare(b));
  const positions = new Map<string, {x:number;y:number}>();
  const columns = Math.max(1, Math.ceil(Math.sqrt(nodes.length * 1.45)));
  const visited = new Set<string>();
  for (const start of sorted) {
    if (visited.has(start)) continue;
    const queue = [start];
    visited.add(start);
    for (let ix = 0; ix < queue.length; ix++) {
      const id = queue[ix];
      const i = positions.size;
      positions.set(id, { x: PAD + (i % columns) * STEP_X, y: PAD + Math.floor(i / columns) * STEP_Y });
      for (const n of [...(neighbors.get(id) ?? [])].sort()) if (!visited.has(n) && neighbors.has(n)) {
        visited.add(n); queue.push(n);
      }
    }
  }
  const width = PAD * 2 + CARD_W + STEP_X * Math.max(0, Math.min(columns, nodes.length) - 1);
  const height = PAD * 2 + CARD_H + STEP_Y * Math.max(0, Math.ceil(nodes.length / columns) - 1);
  return { positions, width, height };
}

export function edgeCurve(from: {x:number;y:number}, to: {x:number;y:number}, spread: number) {
  const a = { x: from.x + CARD_W / 2, y: from.y + CARD_H / 2 };
  const b = { x: to.x + CARD_W / 2, y: to.y + CARD_H / 2 };
  const dx = b.x - a.x, dy = b.y - a.y;
  const norm = Math.hypot(dx, dy);
  if (!norm) {
    const offset = 24 + Math.abs(spread);
    return { d: `M ${a.x} ${from.y} C ${a.x + offset} ${from.y - offset}, ${a.x - offset} ${from.y - offset}, ${a.x - 8} ${from.y}`, x: a.x, y: from.y - offset };
  }
  const clip = Math.min(dx ? CARD_W / 2 / Math.abs(dx) : Infinity, dy ? CARD_H / 2 / Math.abs(dy) : Infinity);
  const shift = 3 / norm;
  const x1 = a.x + dx * (clip + shift), y1 = a.y + dy * (clip + shift);
  const x2 = b.x - dx * (clip + shift), y2 = b.y - dy * (clip + shift);
  const mx = (x1 + x2) / 2 - dy / norm * spread, my = (y1 + y2) / 2 + dx / norm * spread;
  return { d: `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`, x: (x1 + x2 + 2 * mx) / 4, y: (y1 + y2 + 2 * my) / 4 };
}
