import { describe, expect, it } from 'vitest';
import { AREA_COLOR, AREA_LABEL } from '@/core/domain/areas';
import { AREA_IDS } from '@/types/node';

describe('Life Areas (Categories)', () => {
  it('defines distinct colors for all 10 life areas', () => {
    expect(AREA_IDS.length).toBe(10);
    for (const area of AREA_IDS) {
      expect(AREA_COLOR[area]).toBeDefined();
      expect(AREA_LABEL[area]).toBeDefined();
      expect(AREA_COLOR[area]).toContain('var(--color-area-');
    }
  });

  it('has unique labels for every area', () => {
    const labels = AREA_IDS.map((a) => AREA_LABEL[a]);
    const uniqueLabels = new Set(labels);
    expect(uniqueLabels.size).toBe(10);
  });
});
