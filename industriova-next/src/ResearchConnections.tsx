import { useLayoutEffect, useState, type RefObject } from "react";
import type { ResearchNode, Specialization } from "./types";

interface Point { x: number; y: number }
interface Bounds { x: number; y: number; width: number; height: number }
interface Segment { start: Point; end: Point; required: string[] }

function connections(nodes: ResearchNode[], slots: Specialization[], bounds: Map<string, Bounds>) {
  const segments: Segment[] = [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const split = new Map<string, Point[]>();
  function add(start: Point, end: Point, required: string[]) {
    if (start.x !== end.x || start.y !== end.y) segments.push({ start, end, required });
  }
  function anchor(id: string, bottom: boolean) {
    const box = bounds.get(id);
    return box && { x: box.x + box.width / 2, y: box.y + (bottom ? box.height - 5 : 2) };
  }
  for (const node of nodes) {
    const end = anchor(node.id, false);
    const parents = node.prerequisites.map((id) => byId.get(id)).filter((parent) => parent !== undefined);
    if (!end || !parents.length) continue;
    if (parents.length === 1) {
      const parent = parents[0]!;
      if (parent.node_type === "major") {
        const ends = split.get(parent.id) ?? [];
        ends.push(end);
        split.set(parent.id, ends);
      } else {
        const start = anchor(parent.id, true);
        if (start) add(start, end, [parent.id]);
      }
      continue;
    }
    const starts = parents.sort((a, b) => a.position - b.position).flatMap((parent) => {
      const point = anchor(parent.id, true);
      return point ? [{ point, parent: parent.id }] : [];
    });
    const first = starts[0]?.point, last = starts.at(-1)?.point;
    if (!first || !last) continue;
    const y = (first.y + end.y) / 2;
    for (const { point, parent } of starts) add(point, { x: point.x, y }, [parent]);
    add({ x: first.x, y }, { x: last.x, y }, node.prerequisites);
    add({ x: end.x, y }, end, node.prerequisites);
  }
  for (const [id, ends] of split) {
    ends.sort((a, b) => a.x - b.x || a.y - b.y);
    const start = anchor(id, true), first = ends[0], last = ends.at(-1);
    if (!start || !first || !last) continue;
    const y = (start.y + first.y) / 2;
    add(start, { x: start.x, y }, [id]);
    add({ x: first.x, y }, { x: last.x, y }, [id]);
    for (const end of ends) add({ x: end.x, y }, end, [id]);
  }
  for (const slot of slots) {
    const major = bounds.get(slot.major_node_id), side = bounds.get(slot.id);
    if (!major || !side) continue;
    const y = major.y + major.height / 2;
    add({ x: major.x + major.width - 2, y }, { x: side.x + 2, y }, [slot.major_node_id]);
  }
  return segments;
}

export function ResearchConnections({ plot, nodes, slots, owned }: {
  plot: RefObject<HTMLDivElement | null>; nodes: ResearchNode[]; slots: Specialization[]; owned: Set<string>;
}) {
  const [geometry, setGeometry] = useState<{ width: number; height: number; segments: Segment[] }>({ width: 0, height: 0, segments: [] });
  useLayoutEffect(() => {
    let observer: ResizeObserver | undefined;
    const frame = requestAnimationFrame(() => {
      const host = plot.current;
      if (!host) return;
      const elements = Array.from(host.querySelectorAll<HTMLElement>("[data-graph-node]"));
      function measure() {
        if (!host) return;
        const rect = host.getBoundingClientRect();
        const bounds = new Map(elements.map((element) => {
          const box = element.getBoundingClientRect();
          return [element.dataset.graphNode!, { x: box.x - rect.x, y: box.y - rect.y, width: box.width, height: box.height }];
        }));
        setGeometry({ width: rect.width, height: rect.height, segments: connections(nodes, slots, bounds) });
      }
      measure();
      const resize = new ResizeObserver(measure);
      observer = resize;
      resize.observe(host);
      elements.forEach((element) => resize.observe(element));
    });
    return () => { cancelAnimationFrame(frame); observer?.disconnect(); };
  }, [nodes, slots, plot]);
  return <svg className="research-connections" width={geometry.width} height={geometry.height} aria-hidden="true">
    {geometry.segments.map(({ start, end, required }, index) =>
      <line key={index} data-prerequisites={required.join(" ")} x1={start.x} y1={start.y} x2={end.x} y2={end.y}
        stroke={required.every((id) => owned.has(id)) ? "#4094b0" : "#646a70"} strokeWidth={2} />)}
  </svg>;
}
