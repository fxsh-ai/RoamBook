import { describe, expect, it } from 'vitest';
import { groupingKey, groupPins } from '../../map/clusterPins';

describe('groupPins', () => {
  it('merges pins closer than the radius into the first pin’s group', () => {
    const groups = groupPins(
      [
        { id: 'new', x: 100, y: 100 },
        { id: 'near', x: 130, y: 110 },
        { id: 'far', x: 300, y: 100 },
      ],
      60,
    );
    expect(groups.map((g) => g.ids)).toEqual([['new', 'near'], ['far']]);
    expect(groups[0]).toMatchObject({ x: 100, y: 100 });
  });

  it('produces a stable grouping key only when membership changes', () => {
    const a = groupPins(
      [
        { id: 'kyoto', x: 100, y: 100 },
        { id: 'osaka', x: 120, y: 110 },
      ],
      60,
    );
    const b = groupPins(
      [
        { id: 'kyoto', x: 200, y: 200 },
        { id: 'osaka', x: 220, y: 210 },
      ],
      60,
    );
    expect(groupingKey(a)).toBe(groupingKey(b));
  });
});
