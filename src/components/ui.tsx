import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  active?: boolean;
  primary?: boolean;
  dashed?: boolean;
  small?: boolean;
};

export function Button({ active, primary, dashed, small, className = '', ...rest }: BtnProps) {
  const cls = ['btn', active && 'active', primary && 'primary', dashed && 'dashed', small && 'small', className]
    .filter(Boolean)
    .join(' ');
  return <button className={cls} {...rest} />;
}

export function Tab({
  active,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return <button className={`tab ${active ? 'active' : ''} ${className}`} {...rest} />;
}

export function Chip({
  on,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { on?: boolean }) {
  return <button className={`chip ${on ? 'on' : ''}`} {...rest} />;
}

/** `fold` makes the panel collapsible from its title; the state is remembered per `foldKey` and title, and "unpoint-fold" events open or close every panel of a scope */
export function Panel({
  title,
  aside,
  accent,
  proposed,
  fold,
  foldKey,
  defaultShut,
  children,
}: {
  title?: string;
  aside?: ReactNode;
  accent?: boolean;
  proposed?: boolean;
  fold?: boolean;
  foldKey?: string;
  /** closed until it has been opened once */
  defaultShut?: boolean;
  children?: ReactNode;
}) {
  const key = fold && title ? `unpoint.fold.${foldKey ?? ''}.${title.replace(/\d+/g, '#')}` : '';
  const [shut, setShut] = useState(() => {
    if (!key) return false;
    try { const v = localStorage.getItem(key); return v === null ? !!defaultShut : v === '1'; } catch { return !!defaultShut; }
  });
  const set = (v: boolean) => {
    setShut(v);
    try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* not stored */ }
  };
  useEffect(() => {
    if (!key) return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ scope: string; shut: boolean }>).detail;
      if (d.scope === (foldKey ?? '')) set(d.shut);
    };
    window.addEventListener('unpoint-fold', on);
    return () => window.removeEventListener('unpoint-fold', on);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className={`panel ${accent ? 'accent' : ''} ${proposed ? 'proposed' : ''}`}>
      {title && (
        <div className="panel-head">
          {key ? (
            <button type="button" className="fold-btn label accent" aria-expanded={!shut} onClick={() => set(!shut)} title={shut ? 'open this section' : 'close this section'}>
              {shut ? '▸' : '▾'} {title}
            </button>
          ) : (
            <span className="label accent">{title}</span>
          )}
          {aside}
        </div>
      )}
      {!shut && children}
    </section>
  );
}

/** opens or closes every collapsible panel of one scope */
export const foldAll = (scope: string, shut: boolean) => window.dispatchEvent(new CustomEvent('unpoint-fold', { detail: { scope, shut } }));

export function Slider({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  format,
  onChange,
  inline,
}: {
  label?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  inline?: boolean;
}) {
  const shown = format ? format(value) : String(value);
  return (
    <div className={`slider ${inline ? 'inline' : ''}`}>
      {(label || !inline) && (
        <div className="slider-head">
          {label && <span className="label">{label}</span>}
          {!inline && <span className="value">{shown}</span>}
        </div>
      )}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {inline && <span className="value label accent">{shown}</span>}
    </div>
  );
}

export function Select({
  value,
  options,
  onChange,
}: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
