import type { Memory } from './memory';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isMemoryDay(day: string): boolean {
  if (!DAY.test(day)) return false;
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

export function validOn(memory: Memory, day: string): boolean {
  return (!memory.validFrom || day >= memory.validFrom) && (!memory.validUntil || day < memory.validUntil);
}
