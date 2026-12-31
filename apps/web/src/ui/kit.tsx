import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { X, type LucideIcon } from 'lucide-react';

const PHONE = '(max-width: 767px)';

export function useIsPhone(): boolean {
  const query = () => (typeof window.matchMedia === 'function' ? window.matchMedia(PHONE) : null);
  const [phone, setPhone] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const mq = query();
    const onChange = () => setPhone(mq?.matches ?? false);
    mq?.addEventListener?.('change', onChange);
    return () => mq?.removeEventListener?.('change', onChange);
  }, []);
  return phone;
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { readonly 'data-testid'?: string };

export interface IconButtonProps extends ButtonProps {
  readonly icon: LucideIcon;
  /** Spoken name and tooltip. The button shows the icon only unless `showLabel` is set. */
  readonly label: string;
  readonly tone?: 'plain' | 'off' | 'on' | 'danger' | 'primary';
  readonly size?: 'sm' | 'md' | 'lg';
  readonly showLabel?: boolean;
  readonly badge?: number;
  readonly buttonRef?: RefObject<HTMLButtonElement | null>;
}

export function IconButton({
  icon: Icon,
  label,
  tone = 'plain',
  size = 'md',
  showLabel = false,
  badge,
  buttonRef,
  className = '',
  ...rest
}: IconButtonProps) {
  return (
    <button
      type="button"
      ref={buttonRef}
      title={label}
      className={`ib ib-${size} ib-${tone}${showLabel ? ' ib-labelled' : ''} ${className}`}
      {...rest}
    >
      <Icon aria-hidden="true" />
      <span className={showLabel ? 'ib-text' : 'sr-only'}>{label}</span>
      {badge ? <span className="ib-badge" aria-hidden="true">{badge}</span> : null}
    </button>
  );
}

export interface RowProps extends Omit<ButtonProps, 'value'> {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly value?: ReactNode;
  /** Set for rows that switch something on or off. */
  readonly on?: boolean;
  readonly danger?: boolean;
}

export function Row({ icon: Icon, label, value, on, danger, className = '', ...rest }: RowProps) {
  return (
    <button
      type="button"
      className={`row${danger ? ' row-danger' : ''} ${className}`}
      aria-pressed={on}
      {...rest}
    >
      <Icon aria-hidden="true" />
      <span className="row-label">{label}</span>
      {value !== undefined && <span className="row-value">{value}</span>}
      {on !== undefined && <span className={`switch${on ? ' switch-on' : ''}`} aria-hidden="true" />}
    </button>
  );
}

export function SelectRow({
  icon: Icon,
  label,
  value,
  options,
  onChange,
  testId,
  disabled,
}: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (value: string) => void;
  readonly testId?: string;
  readonly disabled?: boolean;
}) {
  return (
    <label className="row row-select">
      <Icon aria-hidden="true" />
      <span className="row-label">{label}</span>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SliderRow({
  icon: Icon,
  label,
  ariaLabel = label,
  value,
  onChange,
  testId,
}: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly ariaLabel?: string;
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly testId?: string;
}) {
  return (
    <label className="row row-slider">
      <Icon aria-hidden="true" />
      <span className="row-label">{label}</span>
      <Slider label={ariaLabel} value={value} onChange={onChange} testId={testId} />
    </label>
  );
}

/** A 0 to 1 slider with a filled track. */
export function Slider({
  label,
  value,
  onChange,
  testId,
}: {
  readonly label: string;
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly testId?: string;
}) {
  const percent = Math.round(value * 100);
  return (
    <input
      type="range"
      className="slider"
      min={0}
      max={100}
      step={5}
      value={percent}
      aria-label={label}
      style={{ '--fill': `${percent}%` } as CSSProperties}
      onChange={(e) => onChange(Number(e.target.value) / 100)}
      data-testid={testId}
    />
  );
}

const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * Options surface: a bottom sheet on phones, a popover beside its button elsewhere.
 * It is rendered at the end of the page, so bars and videos never clip it.
 */
export function Sheet({
  title,
  onClose,
  anchor,
  testId,
  children,
}: {
  readonly title: string;
  readonly onClose: () => void;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  const phone = useIsPhone();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' });

  useLayoutEffect(() => {
    if (phone) {
      setPlace({});
      return;
    }
    const update = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const width = 320;
      const left = Math.max(
        12,
        Math.min(window.innerWidth - width - 12, r.left + r.width / 2 - width / 2)
      );
      const height = panel.current?.querySelector('.sheet-body')?.scrollHeight ?? 0;
      const need = height + 70;
      const under = window.innerHeight - r.bottom - 22;
      const over = r.top - 22;
      // Beside the button when there is room; otherwise use the full height of a short screen.
      if (need <= under || (under >= over && under >= 360)) {
        setPlace({ width, left, top: r.bottom + 10, maxHeight: under });
      } else if (need <= over || over >= 360) {
        setPlace({ width, left, bottom: window.innerHeight - r.top + 10, maxHeight: over });
      } else {
        const beside = r.left > window.innerWidth / 2 ? r.left - width - 10 : r.right + 10;
        const fits = beside >= 12 && beside + width <= window.innerWidth - 12;
        setPlace({ width, left: fits ? beside : left, top: 10, maxHeight: window.innerHeight - 20 });
      }
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [anchor, phone]);

  useEffect(() => {
    const opener = anchor.current;
    panel.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close.current();
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !opener?.contains(target)) close.current();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
      if (!document.activeElement || document.activeElement === document.body) {
        opener?.focus({ preventScroll: true });
      }
    };
  }, [anchor]);

  // React events bubble through portals, so keep them away from the draggable self-view.
  return createPortal(
    <div
      className={`sheet-layer${phone ? ' sheet-layer-phone' : ''}`}
      onPointerDown={stop}
      onPointerMove={stop}
      onPointerUp={stop}
      onClick={stop}
      onFocus={stop}
      onBlur={stop}
    >
      <div
        ref={panel}
        className="sheet"
        style={place}
        role="dialog"
        aria-label={title}
        tabIndex={-1}
        data-testid={testId}
      >
        <header className="sheet-head">
          <strong>{title}</strong>
          <IconButton
            icon={X}
            size="sm"
            label={`Close ${title.toLowerCase()}`}
            onClick={() => close.current()}
          />
        </header>
        <div className="sheet-body">{children}</div>
      </div>
    </div>,
    document.fullscreenElement ?? document.body
  );
}

export function RowGroup({ children, label }: { readonly children: ReactNode; readonly label?: string }) {
  return (
    <div className="row-group" role="group" aria-label={label}>
      {children}
    </div>
  );
}

export function Avatar({ name, speaking = false }: { readonly name: string; readonly speaking?: boolean }) {
  return (
    <span className={`avatar${speaking ? ' avatar-speaking' : ''}`} aria-hidden="true">
      {name.trim().slice(0, 1).toUpperCase() || '?'}
    </span>
  );
}
