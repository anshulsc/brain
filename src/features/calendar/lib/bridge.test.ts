import { describe, expect, it } from 'vitest';
import { readCalendarStatus } from '@/core/desktop/calendarBridge';
import type { CalendarConnection, CalendarStatus } from '@/core/desktop/calendarBridge';

const apple: CalendarConnection = { state: 'connected', detail: 'Full access', account: 'Apple Calendar' };
const status: CalendarStatus = {
  google: { state: 'disconnected', detail: 'Not connected', account: null },
  apple,
};

describe('calendar connection status validation', () => {
  it('accepts a complete provider response', () => {
    expect(readCalendarStatus(status)).toBe(status);
  });

  it('rejects the Apple-only response that previously crashed connection settings', () => {
    expect(() => readCalendarStatus(apple)).toThrow('incomplete provider status');
  });

  it('rejects an invalid provider state or missing detail', () => {
    expect(() => readCalendarStatus({ ...status, apple: { ...apple, state: 'write-only' } })).toThrow('incomplete');
    expect(() => readCalendarStatus({ ...status, apple: { state: apple.state, account: null } })).toThrow('incomplete');
  });
});
