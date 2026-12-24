import { useId, type ComponentPropsWithRef, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { cx } from '@/core/utils/cx';

const CONTROL = cx(
  'w-full bg-inset border border-hair rounded-xs text-ink-hi',
  'placeholder:text-ink-faint',
  'transition-colors duration-(--duration-micro) ease-(--ease-out)',
  'hover:border-soft focus:border-accent focus:outline-none',
  'disabled:opacity-40 disabled:cursor-not-allowed',
);

interface FieldProps {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  /** Receives the props the control must spread: the id the label points at,
   *  and — when there is a hint or an error — the id that describes it. */
  children: (props: FieldControlProps) => ReactNode;
}

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string | undefined;
  'aria-invalid'?: true | undefined;
}

/** Label + control + one line of hint or error. The error replaces the hint
 *  rather than stacking, so the field never changes height.
 *
 *  The hint is wired to the control with `aria-describedby`: an error message
 *  only sighted users receive is not a designed error state, and this is the
 *  one place it can be got right for every form at once. */
export function Field({ label, hint, error, children }: FieldProps) {
  const id = useId();
  const noteId = `${id}-note`;
  const note = error ?? hint;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-2xs uppercase tracking-[0.14em] text-ink-lo">
        {label}
      </label>
      {children({
        id,
        ...(note !== undefined ? { 'aria-describedby': noteId } : {}),
        ...(error !== undefined ? { 'aria-invalid': true as const } : {}),
      })}
      {note !== undefined && (
        <p
          id={noteId}
          // Errors are announced when they appear; a static hint is not, or the
          // form would talk over itself as you move between fields.
          {...(error !== undefined ? { role: 'alert' as const } : {})}
          className={cx('text-2xs', error ? 'text-negative' : 'text-ink-faint')}
        >
          {note}
        </p>
      )}
    </div>
  );
}

export function Input({ className, ...rest }: ComponentPropsWithRef<'input'>) {
  return <input className={cx(CONTROL, 'h-9 px-2.5 text-sm', className)} {...rest} />;
}

interface TextareaProps extends ComponentPropsWithRef<'textarea'> {
  /** Grow with the content instead of showing a scrollbar in a small box. */
  autoGrow?: boolean;
}

export function Textarea({ className, autoGrow = true, onInput, ...rest }: TextareaProps) {
  return (
    <textarea
      className={cx(CONTROL, 'px-2.5 py-2 text-sm resize-none min-h-[72px]', className)}
      onInput={(e) => {
        if (autoGrow) {
          const el = e.currentTarget;
          el.style.height = 'auto';
          el.style.height = `${String(el.scrollHeight)}px`;
        }
        onInput?.(e);
      }}
      {...rest}
    />
  );
}

interface SelectProps extends ComponentPropsWithRef<'select'> {
  /** Raw values; the label is the value with underscores turned into spaces,
   *  which is exactly how StatusPill renders them elsewhere. */
  options: readonly string[];
  /** Shown as the first, empty option — an optional enum must be clearable. */
  placeholder?: string;
}

export function Select({ options, placeholder, className, ...rest }: SelectProps) {
  return (
    <div className="relative">
      <select
        className={cx(
          CONTROL,
          'h-9 pl-2.5 pr-8 text-sm appearance-none cursor-pointer',
          className,
        )}
        {...rest}
      >
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o} value={o}>
            {o.replace(/_/g, ' ')}
          </option>
        ))}
      </select>
      <ChevronDown
        size={13}
        strokeWidth={1.5}
        aria-hidden
        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-faint pointer-events-none"
      />
    </div>
  );
}

/** A real checkbox behind a drawn box — the native control keeps the keyboard
 *  and screen-reader behaviour that a div would have to reimplement badly. */
export function Checkbox({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={cx(
        // py-0.5 pads the click target over the 24px floor (2.5.8); the label
        // has no background or border, so the padding reads as nothing.
        'inline-flex items-center gap-2 py-0.5 text-sm select-none',
        disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer',
      )}
    >
      <input
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.checked);
        }}
      />
      <span
        aria-hidden
        className={cx(
          'grid place-items-center size-4 rounded-xs border transition-colors duration-(--duration-micro)',
          'peer-focus-visible:border-accent',
          checked ? 'bg-accent border-accent text-void' : 'bg-inset border-hair',
        )}
      >
        {checked && <Check size={11} strokeWidth={2.5} />}
      </span>
      <span className="text-ink">{label}</span>
    </label>
  );
}
