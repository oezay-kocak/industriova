import { X, ArrowUpRight } from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { asset, pct } from "./format";

export const actionError = createContext("");

export function hasOpenSelect(root: ParentNode) {
  return CSS.supports("selector(select:open)") && !!root.querySelector("select:open");
}

export function handleSelectArrowKeys(event: KeyboardEvent) {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  const select = event.target;
  if (!(select instanceof HTMLSelectElement) || select.disabled || event.defaultPrevented ||
    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
    getComputedStyle(select).appearance !== "base-select" || select.matches(":open")) return;

  // Keep the V1 arrow-key selection when the styled popup is closed.
  event.preventDefault();
  const step = event.key === "ArrowDown" ? 1 : -1;
  for (let index = select.selectedIndex + step; index >= 0 && index < select.options.length; index += step) {
    if (select.options.item(index)?.matches(":disabled")) continue;
    select.selectedIndex = index;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
    break;
  }
}

export function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  return <div className="meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.min(max, value)}>
    <span style={{ width: pct(value / max) + "%" }} />
  </div>;
}

export function Art({ path, className = "" }: { path: string; className?: string }) {
  return <img className={"art " + className} src={asset(path)} alt="" draggable={false} decoding="async" loading="lazy" />;
}

export function Dialog({ title, detail, children, onClose, wide, industrial, right }: {
  title: string; detail?: string; children: ReactNode; onClose: () => void; wide?: boolean;
  industrial?: boolean; right?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  const error = useContext(actionError);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog className={"dialog" + (wide ? " dialog-wide" : "") + (industrial ? " industrial-dialog" : "")} ref={ref} aria-labelledby={label}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (!industrial && event.target === event.currentTarget) onClose(); }}>
    <div className="dialog-shell">
      <header className="dialog-head">
        <div><h2 id={label}>{title}</h2>{detail && !industrial && <p>{detail}</p>}</div>
        {right ?? (!industrial && <button className="icon-btn" aria-label="Close" onClick={onClose}><X size={19} /></button>)}
      </header>
      <div className="dialog-body">{industrial && detail && <p className="industrial-message">{detail}</p>}
        {error && <div className="error-strip" role="alert">{error}</div>}{children}</div>
    </div>
  </dialog>;
}

export function Empty({ title, detail, children }: { title: string; detail?: string; children?: ReactNode }) {
  return <div className="empty"><h3>{title}</h3>{detail && <p>{detail}</p>}{children}</div>;
}

export function Go({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return <button className="btn" onClick={onClick}>{children}<ArrowUpRight size={15} /></button>;
}
