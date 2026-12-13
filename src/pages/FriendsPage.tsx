/**
 * Friends and the trips you shared. When a friend's trip overlaps yours, a card offers a photo swap;
 * nothing moves until both of you pick photos and agree.
 */
import { AnimatePresence } from 'motion/react';
import { CaretRight, Lock, UserPlus } from '../icons';
import { Button } from '../components/common/Button';
import { Container } from '../components/common/Container';
import { Presence } from '../components/common/Presence';
import { ListGroup, ListRow } from '../components/common/ListGroup';
import { SectionHeader } from '../components/common/SectionHeader';
import { Avatar } from '../components/display/Avatar';
import { formatTripDates, type Friend, type Trip } from '../domain/trips';

export interface TripMatch {
  friend: Friend;
  trip: Trip;
  theirPhotos: number;
  photosWithYou: number;
}

export interface FriendsPageProps {
  trips: readonly Trip[];
  friends: readonly Friend[];
  match: TripMatch | null;
  onReviewMatch: () => void;
  onDismissMatch: () => void;
  onOpenFriend: (id: string) => void;
  onInvite: () => void;
}

export function FriendsPage({ trips, friends, match, onReviewMatch, onDismissMatch, onOpenFriend, onInvite }: FriendsPageProps) {
  const shared = (id: string) => trips.filter((t) => t.friends.some((f) => f.id === id));
  const firstName = match?.friend.name.split(' ')[0] ?? '';

  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">Friends</h1>
        <p className="page-lede">When your trips overlap, roambook spots it and offers a photo swap.</p>
      </header>

      <AnimatePresence initial={false}>
        {match ? (
          <Presence key="friends-match" kind="glass" expand collapse>
            <section className="page-section" aria-labelledby="match-heading">
              <Container variant="card" className="match-card">
                <span className="avatar-pair" aria-hidden="true">
                  <Avatar name="You" size="lg" />
                  <Avatar name={match.friend.name} size="lg" />
                </span>
                <h2 id="match-heading" className="match-title">
                  You and {firstName} were both in {match.trip.place}
                </h2>
                <p className="match-meta">
                  {formatTripDates(match.trip)}. {firstName} has {match.theirPhotos} photos from those days, {match.photosWithYou} with you in them.
                </p>
                <div className="match-actions">
                  <Button variant="primary" onClick={onReviewMatch}>
                    Pick photos to swap
                  </Button>
                  <Button variant="ghost" onClick={onDismissMatch}>
                    Not now
                  </Button>
                </div>
                <p className="match-note">
                  <Lock size={14} />
                  Nothing is shared until you both agree.
                </p>
              </Container>
            </section>
          </Presence>
        ) : null}
      </AnimatePresence>

      <section className="page-section" aria-labelledby="friends-heading">
        <SectionHeader id="friends-heading">Travelled with</SectionHeader>
        <ListGroup>
          {friends.map((friend) => {
            const count = shared(friend.id).length;
            return (
              <ListRow
                key={friend.id}
                title={friend.name}
                meta={`${count} ${count === 1 ? 'trip' : 'trips'} together`}
                lead={<Avatar name={friend.name} size="md" />}
                end={<CaretRight size={16} />}
                onClick={() => onOpenFriend(friend.id)}
              />
            );
          })}
        </ListGroup>
        <Button variant="secondary" className="invite-button" icon={<UserPlus />} onClick={onInvite}>
          Invite a friend
        </Button>
      </section>
    </div>
  );
}
