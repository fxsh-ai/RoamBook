/** Every trip by year, newest first, with one-day "maybe" trips waiting at the top for a yes or no. */
import { AnimatePresence } from 'motion/react';
import { CaretRight, Images } from '../icons';
import { Button } from '../components/common/Button';
import { Container } from '../components/common/Container';
import { Presence } from '../components/common/Presence';
import { ListGroup, ListRow } from '../components/common/ListGroup';
import { SectionHeader } from '../components/common/SectionHeader';
import { formatTripDates, photoUrl, sortTrips, TRIP_STATUS, tripStats, tripYear, type Trip } from '../domain/trips';

const THUMB_PX = 56;
const REVIEW_THUMB_PX = 120;

export interface TripsPageProps {
  trips: readonly Trip[];
  onOpenTrip: (id: string) => void;
  onKeepTrip: (id: string) => void;
  onDismissTrip: (id: string) => void;
}

export function TripsPage({ trips, onOpenTrip, onKeepTrip, onDismissTrip }: TripsPageProps) {
  const sorted = sortTrips(trips);
  const toReview = sorted.filter((t) => t.status === TRIP_STATUS.maybe);
  const confirmed = sorted.filter((t) => t.status === TRIP_STATUS.confirmed);
  const years = [...new Set(confirmed.map(tripYear))];
  const stats = tripStats(trips);

  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">Trips</h1>
        <dl className="stat-row">
          <Stat value={stats.trips} label="trips" />
          <Stat value={stats.countries} label="countries" />
          <Stat value={stats.days} label="days away" />
        </dl>
      </header>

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
                          <p className="review-title">{trip.place}</p>
                          <p className="review-meta">
                            {formatTripDates(trip)} · {trip.photos.length} photos
                          </p>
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

      {years.map((year) => (
        <section key={year} className="page-section" aria-labelledby={`year-${year}`}>
          <SectionHeader id={`year-${year}`}>{year}</SectionHeader>
          <ListGroup>
            {confirmed
              .filter((t) => tripYear(t) === year)
              .map((trip) => {
                const cover = trip.photos[0];
                return (
                  <ListRow
                    key={trip.id}
                    title={trip.title}
                    meta={`${trip.place} · ${formatTripDates(trip)}`}
                    lead={
                      cover ? (
                        <img className="trip-row-thumb shape-squircle--tile" src={photoUrl(cover, THUMB_PX)} alt="" style={{ backgroundColor: cover.color }} />
                      ) : undefined
                    }
                    end={
                      <span className="trip-row-end">
                        <Images size={16} />
                        {trip.photos.length}
                        <CaretRight size={16} />
                      </span>
                    }
                    onClick={() => onOpenTrip(trip.id)}
                  />
                );
              })}
          </ListGroup>
        </section>
      ))}
    </div>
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
