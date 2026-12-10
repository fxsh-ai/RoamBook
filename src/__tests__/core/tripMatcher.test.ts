import { describe, expect, it } from 'vitest';
import {
  buildTripShareProposal,
  findOverlappingFriendTrips,
  resolveShareSelection,
  type MatchableTrip,
  type ShareablePhoto,
} from '../../core/tripMatcher.ts';

describe('findOverlappingFriendTrips', () => {
  it('matches friend trips with overlapping dates and nearby GPS coordinates', () => {
    const mine: MatchableTrip[] = [
      {
        id: 't-me-1',
        userId: 'u-me',
        placeName: 'Tokyo',
        lat: 35.6762,
        lng: 139.6503,
        startDate: '2025-10-01',
        endDate: '2025-10-05',
      },
    ];
    const friend: MatchableTrip[] = [
      {
        id: 't-fr-1',
        userId: 'u-alex',
        placeName: 'Shibuya',
        lat: 35.658,
        lng: 139.7016,
        startDate: '2025-10-03',
        endDate: '2025-10-08',
      },
      {
        id: 't-fr-far',
        userId: 'u-alex',
        placeName: 'London',
        lat: 51.5072,
        lng: -0.1276,
        startDate: '2025-10-02',
        endDate: '2025-10-06',
      },
    ];

    const matches = findOverlappingFriendTrips(mine, friend);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      myTripId: 't-me-1',
      friendTripId: 't-fr-1',
      friendUserId: 'u-alex',
      overlapDays: 3,
      matchedBy: 'gps_and_date',
    });
  });

  it('matches Picker trips without GPS using normalized place name and date buffer', () => {
    const mine: MatchableTrip[] = [
      {
        id: 't-me-picker',
        userId: 'u-me',
        placeName: 'Banff, Canada',
        lat: null,
        lng: null,
        startDate: '2026-07-10',
        endDate: '2026-07-14',
      },
    ];
    const friend: MatchableTrip[] = [
      {
        id: 't-fr-gps',
        userId: 'u-sam',
        placeName: 'Banff',
        lat: 51.1784,
        lng: -115.5708,
        startDate: '2026-07-15', // 1 day after endDate, within default 2-day buffer
        endDate: '2026-07-18',
      },
    ];

    const matches = findOverlappingFriendTrips(mine, friend);
    expect(matches).toHaveLength(1);
    expect(matches[0]!.matchedBy).toBe('place_and_date');
  });
});

describe('consent-first trip sharing proposal', () => {
  const photos: ShareablePhoto[] = [
    { id: 'p1', tripId: 't1', takenAtMs: 1000, people: ['Jonah'] },
    { id: 'p2', tripId: 't1', takenAtMs: 2000, people: ['Alex Smith'] },
    { id: 'p3', tripId: 't1', takenAtMs: 3000, people: [] }, // scenery only
    { id: 'p4', tripId: 't1', takenAtMs: 4000, people: ['Stranger'] },
  ];

  it('pre-selects photos containing the user or friend and leaves others manual', () => {
    const proposal = buildTripShareProposal(
      't1',
      'u-alex',
      photos,
      ['Jonah Babiy', 'Jonah'],
      ['Alex Smith'],
    );

    expect(proposal.totalCount).toBe(4);
    expect(proposal.preselectedCount).toBe(2);
    expect(proposal.items.map((i) => [i.photoId, i.preselected, i.reason])).toEqual([
      ['p1', true, 'person_detected'],
      ['p2', true, 'person_detected'],
      ['p3', false, 'manual_pick'],
      ['p4', false, 'manual_pick'],
    ]);
  });

  it('supports select_all, deselect_all, use_suggested, toggling, and ignores foreign photo IDs', () => {
    const proposal = buildTripShareProposal('t1', 'u-alex', photos, ['Jonah'], ['Alex Smith']);

    expect(resolveShareSelection(proposal, { type: 'select_all' })).toEqual([
      'p1',
      'p2',
      'p3',
      'p4',
    ]);
    expect(resolveShareSelection(proposal, { type: 'deselect_all' })).toEqual([]);
    expect(resolveShareSelection(proposal, { type: 'use_suggested' })).toEqual(['p1', 'p2']);
    expect(
      resolveShareSelection(proposal, {
        type: 'toggle_photo',
        photoId: 'p3',
        currentSelectedIds: ['p1', 'p2'],
      }),
    ).toEqual(['p1', 'p2', 'p3']);

    // Security check: foreign photo IDs cannot sneak into the approved share list.
    expect(
      resolveShareSelection(proposal, {
        type: 'explicit',
        photoIds: ['p1', 'foreign-photo-999'],
      }),
    ).toEqual(['p1']);
  });
});
