import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Art } from "./Ui";

export type InfoRow = [label: string, value: string];
export interface HoverDetails {
  title: string; icon?: string; rows: InfoRow[]; children?: ReactNode;
}

export function HoverInfo({ details, delay = 0, interactive = false, children }: {
  details: HoverDetails | (() => HoverDetails); delay?: number; interactive?: boolean;
  children: (handlers: HTMLAttributes<HTMLElement>) => ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement>();
  const timer = useRef<number>(undefined);
  const id = useId();
  const clear = useCallback(() => window.clearTimeout(timer.current), []);
  const dismiss = useCallback(() => {
    clear();
    setAnchor(undefined);
  }, [clear]);
  const scheduleClose = () => {
    clear();
    if (interactive) timer.current = window.setTimeout(dismiss, 180);
    else dismiss();
  };
  function show(element: HTMLElement, wait: number) {
    clear();
    if (wait) timer.current = window.setTimeout(() => setAnchor(element), wait);
    else setAnchor(element);
  }
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!anchor) return;
    function escape(event: globalThis.KeyboardEvent) { if (event.key === "Escape") dismiss(); }
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", dismiss);
    window.addEventListener("dragstart", dismiss);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("dragstart", dismiss);
    };
  }, [anchor, dismiss]);
  return <>
    {children({
      onPointerEnter: (event) => { if (event.pointerType === "mouse") show(event.currentTarget, delay); },
      onPointerLeave: scheduleClose,
      onPointerDown: dismiss,
      onContextMenuCapture: dismiss,
      onFocus: (event) => { if (event.target.matches(":focus-visible")) show(event.currentTarget, 0); },
      onBlur: dismiss,
      "aria-describedby": anchor ? id : undefined,
    })}
    {anchor && createPortal(<InfoBox anchor={anchor} id={id} details={typeof details === "function" ? details() : details} interactive={interactive}
      onEnter={clear} onLeave={scheduleClose} onDismiss={dismiss} />, anchor.closest("dialog[open]") ?? document.body)}
  </>;
}

function InfoBox({ anchor, id, details, interactive, onEnter, onLeave, onDismiss }: {
  anchor: HTMLElement; id: string; details: HoverDetails; interactive: boolean;
  onEnter: () => void; onLeave: () => void; onDismiss: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    function position() {
      const source = anchor.getBoundingClientRect();
      const dialog = anchor.closest("dialog[open]")?.getBoundingClientRect();
      const left = (dialog?.left ?? 0) + 8;
      const top = (dialog?.top ?? 0) + 8;
      const right = (dialog?.right ?? window.innerWidth) - 8;
      const bottom = (dialog?.bottom ?? window.innerHeight) - 8;
      if (interactive) {
        element.style.width = Math.min(720, Math.max(250, source.left - left - 10, right - source.right - 10)) + "px";
      }
      const box = element.getBoundingClientRect();
      const x = source.right + 10 + box.width <= right ? source.right + 10 : source.left - 10 - box.width;
      element.style.left = Math.max(left, Math.min(x, right - box.width)) + "px";
      element.style.top = Math.max(top, Math.min(source.top + (interactive ? 0 : source.height / 5), bottom - box.height)) + "px";
    }
    function scroll(event: Event) {
      if (event.target instanceof Node && !element.contains(event.target)) onDismiss();
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    observer.observe(anchor);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", scroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [anchor, interactive, onDismiss]);
  return <div className="hover-info" data-interactive={interactive} role="tooltip" id={id} ref={ref}
    onPointerEnter={onEnter} onPointerLeave={onLeave}>
    <header>{details.icon && <Art path={details.icon} />}<strong>{details.title}</strong></header>
    <dl>{details.rows.map(([label, value]) => <div key={label} data-field={label.toLowerCase()}
      data-rarity={label === "Rarity" ? value.toLowerCase() : undefined}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {details.children}
  </div>;
}
