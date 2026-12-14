/**
 * Friends, friend requests and trip matches. When a friend's trip overlaps yours, a card offers to
 * share the photos they appear in; nothing is shared until you tap Share.
 */
import { useState, type FormEvent } from 'react';
import { AnimatePresence } from 'motion/react';
import { CaretRight, Lock, UserPlus } from '../icons';
import { Button } from '../components/common/Button';
import { Container } from '../components/common/Container';
import { Presence } from '../components/common/Presence';
import { ListGroup, ListRow } from '../components/common/ListGroup';
import { SectionHeader } from '../components/common/SectionHeader';
import { TextField } from '../components/common/TextField';
import { Avatar } from '../components/display/Avatar';
import { Banner } from '../components/display/Banner';
import { formatTripDates, type Trip } from '../domain/trips';
import type { FriendRecord, PendingMatchRecord } from '../api/client';

export const DECISION = { accept: 'accept', decline: 'decline' } as const;
export type Decision = (typeof DECISION)[keyof typeof DECISION];

export interface FriendsPageProps {
  trips: readonly Trip[];
  friends: readonly FriendRecord[];
  matches: readonly PendingMatchRecord[];
  matchesError?: string | null;
  onRetryMatches?: () => void;
  onAddFriend: (email: string) => Promise<void>;
  onRespondFriend: (friendshipId: string, decision: Decision) => Promise<void>;
  onRespondMatch: (match: PendingMatchRecord, decision: Decision) => Promise<void>;
  onOpenFriend: (friendUserId: string) => void;
  onInvite: () => void;
}

const FRIEND_STATUS = {
  pending: 'pending',
  accepted: 'accepted',
} as const satisfies Record<string, FriendRecord['status']>;
const DIRECTION = {
  incoming: 'incoming',
  outgoing: 'outgoing',
} as const satisfies Record<string, FriendRecord['direction']>;

const firstName = (name: string) => name.split(' ')[0] ?? name;
const photoCount = (n: number) => `${n} ${n === 1 ? 'photo' : 'photos'}`;

export function FriendsPage({ trips, friends, matches, matchesError, onRetryMatches, onAddFriend, onRespondFriend, onRespondMatch, onOpenFriend, onInvite }: FriendsPageProps) {
  const accepted = friends.filter((f) => f.status === FRIEND_STATUS.accepted);
  const incoming = friends.filter((f) => f.status === FRIEND_STATUS.pending && f.direction === DIRECTION.incoming);
  const outgoing = friends.filter((f) => f.status === FRIEND_STATUS.pending && f.direction === DIRECTION.outgoing);
  const hasFriends = accepted.length > 0 || outgoing.length > 0;
  const sharedTrips = (id: string) => trips.filter((t) => t.friends.some((f) => f.id === id)).length;

  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">Friends</h1>
        <p className="page-lede">When your trips overlap, roambook spots it and offers a photo swap.</p>
      </header>

      <AnimatePresence initial={false}>
        {matchesError ? (
          <Presence key="matches-error" kind="glass" expand collapse>
            <section className="page-section">
              <Banner
                tone="danger"
                title="Could not load trip matches"
                action={
                  onRetryMatches ? (
                    <Button size="sm" variant="secondary" onClick={onRetryMatches}>
                      Try again
                    </Button>
                  ) : undefined
                }
              >
                {matchesError}
              </Banner>
            </section>
          </Presence>
        ) : null}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {matches.map((match) => (
          <Presence key={match.matchId} kind="glass" expand collapse>
            <MatchCard match={match} onRespond={onRespondMatch} />
          </Presence>
        ))}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {incoming.length > 0 ? (
          <Presence key="requests" kind="glass" expand collapse>
            <section className="page-section" aria-labelledby="requests-heading">
              <SectionHeader id="requests-heading">Friend requests</SectionHeader>
              <ListGroup>
                {incoming.map((f) => (
                  <ListRow
                    key={f.friendshipId}
                    title={f.name}
                    meta={f.email}
                    lead={<Avatar name={f.name} src={f.avatarUrl ?? undefined} size="md" />}
                    end={<RequestActions onRespond={(decision) => onRespondFriend(f.friendshipId, decision)} />}
                  />
                ))}
              </ListGroup>
            </section>
          </Presence>
        ) : null}
      </AnimatePresence>

      <section className="page-section" aria-labelledby="friends-heading">
        <SectionHeader id="friends-heading">Your friends</SectionHeader>
        {hasFriends ? null : <p className="page-lede">No friends yet. Add someone by the email they use for Google.</p>}
        <AnimatePresence initial={false}>
          {hasFriends ? (
            <Presence key="friends" kind="glass" expand collapse>
              <ListGroup>
                {accepted.map((f) => {
                  const count = sharedTrips(f.friendUserId);
                  return (
                    <ListRow
                      key={f.friendshipId}
                      title={f.name}
                      meta={count > 0 ? `${count} ${count === 1 ? 'trip' : 'trips'} together` : f.email}
                      lead={<Avatar name={f.name} src={f.avatarUrl ?? undefined} size="md" />}
                      end={count > 0 ? <CaretRight size={16} /> : undefined}
                      onClick={count > 0 ? () => onOpenFriend(f.friendUserId) : undefined}
                    />
                  );
                })}
                {outgoing.map((f) => (
                  <ListRow
                    key={f.friendshipId}
                    title={f.name}
                    meta="Request sent"
                    lead={<Avatar name={f.name} src={f.avatarUrl ?? undefined} size="md" />}
                  />
                ))}
              </ListGroup>
            </Presence>
          ) : null}
        </AnimatePresence>
        <AddFriendForm onAdd={onAddFriend} />
        <Button variant="secondary" className="invite-button" icon={<UserPlus />} onClick={onInvite}>
          Invite a friend
        </Button>
      </section>
    </div>
  );
}

function MatchCard({ match, onRespond }: { match: PendingMatchRecord; onRespond: FriendsPageProps['onRespondMatch'] }) {
  const [busy, setBusy] = useState<Decision | null>(null);
  const name = firstName(match.friendName);
  const withThem = match.shareProposal.withFriendIds.length;
  const respond = async (decision: Decision) => {
    setBusy(decision);
    try {
      await onRespond(match, decision);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="page-section" aria-label={`Trip match with ${match.friendName}`}>
      <Container variant="card" className="match-card">
        <span className="avatar-pair" aria-hidden="true">
          <Avatar name="You" size="lg" />
          <Avatar name={match.friendName} size="lg" />
        </span>
        <h2 className="match-title">
          You and {name} were both in {match.myTrip.placeName ?? match.myTrip.title}
        </h2>
        <p className="match-meta">
          {formatTripDates({
            start: match.myTrip.startDate,
            end: match.myTrip.endDate,
          })}
          . {withThem > 0 ? `${photoCount(withThem)} of yours have ${name} in them.` : `None of your photos from this trip show ${name}.`}
        </p>
        <div className="match-actions">
          <Button variant="primary" loading={busy === DECISION.accept} disabled={busy !== null} onClick={() => void respond(DECISION.accept)}>
            {withThem > 0 ? `Share ${photoCount(withThem)}` : 'Link our trips'}
          </Button>
          <Button variant="ghost" loading={busy === DECISION.decline} disabled={busy !== null} onClick={() => void respond(DECISION.decline)}>
            Not now
          </Button>
        </div>
        <p className="match-note">
          <Lock size={14} />
          {withThem > 0
            ? `Only those ${photoCount(withThem)} go to ${name}, and only after you tap Share.`
            : `Linking shares no photos. ${name} only sees photos you choose to share.`}
        </p>
      </Container>
    </section>
  );
}

function RequestActions({ onRespond }: { onRespond: (decision: Decision) => Promise<void> }) {
  const [busy, setBusy] = useState<Decision | null>(null);
  const respond = async (decision: Decision) => {
    setBusy(decision);
    try {
      await onRespond(decision);
    } finally {
      setBusy(null);
    }
  };
  return (
    <span className="request-actions">
      <Button size="sm" variant="primary" loading={busy === DECISION.accept} disabled={busy !== null} onClick={() => void respond(DECISION.accept)}>
        Accept
      </Button>
      <Button size="sm" variant="ghost" loading={busy === DECISION.decline} disabled={busy !== null} onClick={() => void respond(DECISION.decline)}>
        Decline
      </Button>
    </span>
  );
}

function AddFriendForm({ onAdd }: { onAdd: (email: string) => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = email.trim();
    if (!value) return;
    setBusy(true);
    setError(null);
    try {
      await onAdd(value);
      setEmail('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="add-friend" onSubmit={(event) => void submit(event)}>
      <TextField
        type="email"
        inputMode="email"
        autoComplete="email"
        aria-label="Friend's Google email"
        placeholder="Friend's Google email"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <Button type="submit" variant="primary" loading={busy} disabled={!email.trim()}>
        Add
      </Button>
      <AnimatePresence initial={false}>
        {error ? (
          <Presence key="error" kind="leaf">
            <p className="onboard-error" role="alert">
              {error}
            </p>
          </Presence>
        ) : null}
      </AnimatePresence>
    </form>
  );
}
