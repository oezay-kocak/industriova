import { useLayoutEffect, useRef } from "react";
import glyphTable from "./card-glyphs.json";

const glyphs: Record<string, string> = glyphTable;

export function CardEngraving({ text, cell, centered = false }: { text: string; cell: number; centered?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const letters = Array.from(text.toUpperCase());
    const columns = letters.reduce((length, letter) => length + (letter === " " ? 3 : 6), 0);
    function paint() {
      if (!element || !context) return;
      const bounds = element.getBoundingClientRect();
      if (!bounds.width || !columns) return;
      const ratio = window.devicePixelRatio || 1;
      element.width = Math.round(bounds.width * ratio);
      element.height = Math.round(bounds.height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.fillStyle = getComputedStyle(element).color;
      const pitch = Math.max(.8, Math.min(cell, bounds.width / columns, bounds.height / 7));
      let x = centered ? Math.max(0, (bounds.width - columns * pitch) / 2) : 0;
      for (const letter of letters) {
        const pattern = glyphs[letter];
        if (pattern) {
          for (let dot = 0; dot < pattern.length; dot += 1) {
            if (pattern[dot] === "1") {
              context.fillRect(x + dot % 5 * pitch, Math.floor(dot / 5) * pitch, pitch * .78, pitch * .78);
            }
          }
        }
        x += (letter === " " ? 3 : 6) * pitch;
      }
    }
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, cell, centered]);
  return <span className="card-engraving">
    <span className="engraving-text">{text}</span>
    <canvas aria-hidden="true" ref={canvas} style={{ height: Math.ceil(cell * 7) + 1 }} />
  </span>;
}
