import { describe, expect, it } from 'vitest';
import { groupPins, isFarSide } from '../../map/clusterPins';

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

  it('never merges a far-side pin, even when it projects onto a visible one', () => {
    const groups = groupPins(
      [
        { id: 'reykjavik', x: 100, y: 100 },
        { id: 'kyoto', x: 102, y: 101, farSide: true },
        { id: 'lisbon', x: 104, y: 99 },
      ],
      60,
    );
    expect(groups.map((g) => g.ids)).toEqual([['reykjavik', 'lisbon'], ['kyoto']]);
  });
});

describe('isFarSide', () => {
  const atlantic = { lng: -38, lat: 24 };

  it('keeps places within a quarter turn of the center on the near side', () => {
    expect(isFarSide(atlantic, { lng: -9.14, lat: 38.72 })).toBe(false);
  });

  it('puts the antipodal hemisphere on the far side', () => {
    expect(isFarSide(atlantic, { lng: 135.77, lat: 35.01 })).toBe(true);
  });
});
