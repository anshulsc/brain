import { describe, expect, it } from 'vitest';
import { slotHours } from './slots';

const hours = (label: string): [number, number] | null => {
  const slot = slotHours(label);
  return slot && [slot.start / 60, slot.end / 60];
};

describe('the hours in a slot label', () => {
  it('reads the weekly plan’s own labels', () => {
    expect(['Morning (6-9am)', 'Focus Block 1 (9-12pm)', 'Lunch + Break (12-2pm)', 'Focus Block 2 (2-5pm)', 'Study / Research (5-7pm)', 'Evening (7-9pm)', 'Wind Down (9-11pm)'].map(hours))
      .toEqual([[6, 9], [9, 12], [12, 14], [14, 17], [17, 19], [19, 21], [21, 23]]);
  });

  it('reads minutes, both halves, the 24-hour clock and a slot past midnight', () => {
    expect(hours('Run (6:30-7:15am)')).toEqual([6.5, 7.25]);
    expect(hours('Long (10am-2pm)')).toEqual([10, 14]);
    expect(hours('Lab (14:00–16:00)')).toEqual([14, 16]);
    expect(hours('Late (10-1am)')).toEqual([22, 25]);
    expect(hours('Late (9pm-12am)')).toEqual([21, 24]);
  });

  it('says nothing when the label names no hours', () => {
    expect([hours('morning'), hours('Block (2)'), hours('Odd (30-45)')]).toEqual([null, null, null]);
  });
});
