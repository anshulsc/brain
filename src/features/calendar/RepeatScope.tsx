import { Field } from '@/components/ui/Field';
import type { CalendarProvider, CalendarWriteScope } from '@/core/desktop/calendarBridge';

/** Each provider is offered only what it can really do to a repeating event. */
const SCOPES: Record<CalendarProvider, readonly [CalendarWriteScope, string][]> = {
  apple: [['this', 'This occurrence'], ['future', 'This and future occurrences']],
  google: [['this', 'This occurrence'], ['series', 'Entire series']],
};

export function RepeatScope({ label, provider, value, onChange }: {
  label: string;
  provider: CalendarProvider;
  value: CalendarWriteScope;
  onChange: (scope: CalendarWriteScope) => void;
}) {
  return (
    <Field label={label}>
      {(field) => (
        <select {...field} className="h-9 w-full rounded-xs border border-hair bg-inset px-2.5 text-sm text-ink-hi" value={value} onChange={(event) => { onChange(event.target.value as CalendarWriteScope); }}>
          {SCOPES[provider].map(([scope, name]) => <option key={scope} value={scope}>{name}</option>)}
        </select>
      )}
    </Field>
  );
}
