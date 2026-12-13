/**
 * One trip, full screen on a phone and as a side sheet beside the map on wider screens: a cover hero,
 * who was there, then every photo grouped by day. Swipe from the left edge (or Escape) goes back.
 */
import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { CalendarBlank, Images, MapPin, ShareFat } from '../icons';
import { BackButton } from '../components/common/BackButton';
import { IconButton } from '../components/common/IconButton';
import { Avatar } from '../components/display/Avatar';
import { springs } from '../animations/motion';
import { formatTripDates, formatTripDay, photosByDay, photoUrl, tripDays, type Trip } from '../domain/trips';
import { useEdgeSwipeBack } from '../gestures/useEdgeSwipeBack';

const HERO_IMAGE_PX = 900;
/** The bar turns solid once only this much of the hero is left, roughly the strip the bar itself covers. */
const HERO_SHOWN_TO_CONDENSE = 0.15;
const NAME_LIST = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });
const TILE_IMAGE_PX = 360;

export interface TripPageProps {
  trip: Trip;
  onBack: () => void;
  onOpenPhoto: (index: number) => void;
  onShare: () => void;
}

export function TripPage({ trip, onBack, onOpenPhoto, onShare }: TripPageProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);
  const [condensed, setCondensed] = useState(false);
  useEdgeSwipeBack(sheetRef, onBack);

  // The compact title bar takes over once the hero title scrolls away.
  useEffect(() => {
    const hero = heroRef.current;
    const scroller = scrollRef.current;
    if (!hero || !scroller) return;
    const observer = new IntersectionObserver(([entry]) => setCondensed(entry ? entry.intersectionRatio < HERO_SHOWN_TO_CONDENSE : false), {
      root: scroller,
      threshold: HERO_SHOWN_TO_CONDENSE,
    });
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

  const cover = trip.photos[0];
  const days = photosByDay(trip);
  const indexOf = new Map(trip.photos.map((p, i) => [p.id, i]));

  return (
    <motion.div
      className="trip-layer"
      initial={{ x: '100%' }}
      animate={{ x: 0 }}
      exit={{ x: '100%' }}
      transition={springs.snappy}
    >
      <div ref={sheetRef} className="trip-sheet" role="dialog" aria-modal="true" aria-labelledby="trip-title">
        <header className="trip-bar" data-condensed={condensed || undefined}>
          <BackButton onClick={onBack} ariaLabel="Back to map" />
          <p className="trip-bar-title" aria-hidden={!condensed}>
            {trip.title}
          </p>
          <IconButton variant="glass" label="Share trip" icon={<ShareFat />} onClick={onShare} />
        </header>
        <div ref={scrollRef} className="trip-scroll">
          <div ref={heroRef} className="trip-hero">
            {cover ? <img className="trip-hero-image" src={photoUrl(cover, HERO_IMAGE_PX)} alt={cover.alt} style={{ backgroundColor: cover.color }} /> : null}
            <div className="trip-hero-text">
              <p className="trip-hero-place">
                <MapPin weight="fill" size={16} />
                {trip.place}, {trip.country}
              </p>
              <h1 id="trip-title" className="trip-hero-title">
                {trip.title}
              </h1>
            </div>
          </div>
          <div className="trip-facts">
            <p className="trip-fact">
              <CalendarBlank size={18} />
              <span>
                {formatTripDates(trip)} · {tripDays(trip)} {tripDays(trip) === 1 ? 'day' : 'days'}
              </span>
            </p>
            <p className="trip-fact">
              <Images size={18} />
              <span>{trip.photos.length} photos</span>
            </p>
            {trip.friends.length > 0 ? (
              <div className="trip-fact trip-people">
                <span className="avatar-stack">
                  {trip.friends.map((f) => (
                    <Avatar key={f.id} name={f.name} size="sm" />
                  ))}
                </span>
                <span>With {NAME_LIST.format(trip.friends.map((f) => f.name.split(' ')[0] ?? f.name))}</span>
              </div>
            ) : null}
          </div>
          {days.map(({ day, photos }) => (
            <section key={day} className="trip-day" aria-labelledby={`day-${day}`}>
              <h2 id={`day-${day}`} className="trip-day-title">
                <span className="trip-day-number">Day {day + 1}</span>
                <span className="trip-day-date">{formatTripDay(trip, day)}</span>
              </h2>
              <ul className="photo-grid">
                {photos.map((photo, i) => (
                  <li key={photo.id} className="photo-cell" data-feature={i === 0 && photos.length > 2 ? '' : undefined}>
                    <button type="button" className="photo-tile" onClick={() => onOpenPhoto(indexOf.get(photo.id) ?? 0)} aria-label={`Open photo: ${photo.alt}`}>
                      <img src={photoUrl(photo, i === 0 ? TILE_IMAGE_PX * 2 : TILE_IMAGE_PX)} alt="" loading="lazy" draggable={false} style={{ backgroundColor: photo.color }} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </motion.div>
  );
}

