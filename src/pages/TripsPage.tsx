/** Every trip by year, newest first, with one-day "maybe" trips waiting at the top for a yes or no. */
import { AnimatePresence } from 'motion/react';
import { CaretRight, MapPin, Plus, SuitcaseRolling } from '../icons';
import { Button } from '../components/common/Button';
import { Container } from '../components/common/Container';
import { Presence } from '../components/common/Presence';
import { ListGroup } from '../components/common/ListGroup';
import { PressableCard } from '../components/common/PressableCard';
import { SectionHeader } from '../components/common/SectionHeader';
import { Badge } from '../components/display/Badge';
import { EmptyState } from '../components/display/EmptyState';
import {
  formatTripDates,
  formatTripPlaceSubtitle,
  photoUrl,
  sortTrips,
  TRIP_STATUS,
  tripDays,
  tripStats,
  tripYear,
  type Trip,
} from '../domain/trips';
import { plural } from './ImportSteps';

const THUMB_PX = 144;
const REVIEW_THUMB_PX = 120;

export interface TripsPageProps {
  trips: readonly Trip[];
  onOpenTrip: (id: string) => void;
  onKeepTrip: (id: string) => void;
  onDismissTrip: (id: string) => void;
  onImport?: () => void;
}

const tripMeta = (trip: Trip) => [formatTripPlaceSubtitle(trip), formatTripDates(trip)].filter(Boolean).join(' · ');

export function TripsPage({ trips, onOpenTrip, onKeepTrip, onDismissTrip, onImport }: TripsPageProps) {
  const sorted = sortTrips(trips);
  const toReview = sorted.filter((t) => t.status === TRIP_STATUS.maybe);
  const confirmed = sorted.filter((t) => t.status === TRIP_STATUS.confirmed);
  const years = [...new Set(confirmed.map(tripYear))];
  const stats = tripStats(trips);

  return (
    <div className="page">
      <header className="page-head">
        <div className="page-title-row">
          <h1 className="page-title">Trips</h1>
          <AnimatePresence initial={false}>
            {onImport ? (
              <Presence key="import" kind="leaf">
                <Button variant="primary" size="sm" icon={<Plus weight="bold" />} onClick={onImport}>
                  Import
                </Button>
              </Presence>
            ) : null}
          </AnimatePresence>
        </div>
        <AnimatePresence initial={false}>
          {trips.length > 0 ? (
            <Presence key="stats" kind="leaf">
              <dl className="stat-row">
                <Stat value={stats.trips} label="trips" />
                <Stat value={stats.countries} label="countries" />
                <Stat value={stats.days} label="days away" />
              </dl>
            </Presence>
          ) : null}
          {toReview.length > 0 ? (
            <Presence key="to-review" kind="leaf">
              <Badge tone="warning" className="trips-review-badge">
                {`${plural(toReview.length, 'trip', 'trips')} to review`}
              </Badge>
            </Presence>
          ) : null}
        </AnimatePresence>
      </header>

      <AnimatePresence initial={false}>
        {trips.length === 0 ? (
          <Presence key="empty" kind="glass">
            <EmptyState
          className="trips-empty"
          icon={<SuitcaseRolling />}
          title="No trips yet"
          body="Import from Apple Photos or Google Takeout and roambook finds every trip by itself."
          action={
            onImport ? (
              <Button variant="primary" icon={<Plus weight="bold" />} onClick={onImport}>
                Add trips
              </Button>
            ) : undefined
          }
            />
          </Presence>
        ) : null}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {toReview.length > 0 ? (
          <Presence key="trips-review" kind="glass" expand collapse>
            <section className="page-section" aria-labelledby="review-heading">
              <SectionHeader id="review-heading">Were these trips?</SectionHeader>
              <ul className="review-list">
                {toReview.map((trip) => {
                  const cover = trip.photos[0];
                  return (
                    <li key={trip.id}>
                      <Container variant="card" className="review-card">
                        {cover ? (
                          <img
                            className="review-cover shape-squircle--tile"
                            src={photoUrl(cover, REVIEW_THUMB_PX)}
                            alt=""
                            style={{ backgroundColor: cover.color }}
                          />
                        ) : null}
                        <div className="review-text">
                          <p className="review-title">{trip.title}</p>
                          <p className="review-meta">{[tripMeta(trip), plural(trip.photos.length, 'photo', 'photos')].join(' · ')}</p>
                          <div className="review-actions">
                            <Button size="sm" variant="primary" onClick={() => onKeepTrip(trip.id)}>
                              Keep as trip
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => onDismissTrip(trip.id)}>
                              Not a trip
                            </Button>
                          </div>
                        </div>
                      </Container>
                    </li>
                  );
                })}
              </ul>
            </section>
          </Presence>
        ) : null}
      </AnimatePresence>

      {years.map((year) => {
        const inYear = confirmed.filter((t) => tripYear(t) === year);
        return (
          <section key={year} className="page-section" aria-labelledby={`year-${year}`}>
            <SectionHeader id={`year-${year}`} className="year-header">
              <span className="year-header-year">{year}</span>
              <span className="year-header-count">{plural(inYear.length, 'trip', 'trips')}</span>
            </SectionHeader>
            <ListGroup>
              {inYear.map((trip) => (
                <TripEntry key={trip.id} trip={trip} onOpen={() => onOpenTrip(trip.id)} />
              ))}
            </ListGroup>
          </section>
        );
      })}
    </div>
  );
}

function TripEntry({ trip, onOpen }: { trip: Trip; onOpen: () => void }) {
  const cover = trip.photos[0];
  const days = tripDays(trip);
  return (
    <PressableCard flat className="list-row trip-entry" onClick={onOpen} aria-label={`${trip.title}, ${tripMeta(trip)}`}>
      {cover ? (
        <img className="trip-entry-cover shape-squircle--tile" src={photoUrl(cover, THUMB_PX)} alt="" loading="lazy" style={{ backgroundColor: cover.color }} />
      ) : (
        <span className="trip-entry-cover trip-entry-cover--empty shape-squircle--tile" aria-hidden="true">
          <MapPin weight="fill" />
        </span>
      )}
      <span className="trip-entry-text">
        <span className="trip-entry-title">{trip.title}</span>
        <span className="trip-entry-meta">{tripMeta(trip)}</span>
        <span className="trip-entry-stats">
          {plural(days, 'day', 'days')} · {plural(trip.photos.length, 'photo', 'photos')}
        </span>
      </span>
      <CaretRight size={16} className="trip-entry-chevron" aria-hidden="true" />
    </PressableCard>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div className="stat">
      <dt className="stat-label">{label}</dt>
      <dd className="stat-value">{value}</dd>
    </div>
  );
}
