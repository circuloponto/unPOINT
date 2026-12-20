import type { ButtonHTMLAttributes, ReactNode } from 'react';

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

export function Panel({
  title,
  aside,
  accent,
  proposed,
  children,
}: {
  title?: string;
  aside?: ReactNode;
  accent?: boolean;
  proposed?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className={`panel ${accent ? 'accent' : ''} ${proposed ? 'proposed' : ''}`}>
      {title && (
        <div className="panel-head">
          <span className="label accent">{title}</span>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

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
