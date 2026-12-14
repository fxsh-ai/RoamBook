/**
 * What floats over the map: the selected trip's card (swipe sideways for the next trip, down to close)
 * and the press-and-hold photo peek.
 */
import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, CaretLeft, CaretRight } from '../icons';
import { Button } from '../components/common/Button';
import { GlassCard } from '../components/common/GlassCard';
import { IconButton } from '../components/common/IconButton';
import { Avatar } from '../components/display/Avatar';
import { effects, springs } from '../animations/motion';
import { formatTripDates, formatTripPlaceSubtitle, photoUrl, type Trip } from '../domain/trips';
import { createVelocityTracker, DRAG_SLOP_PX, listenPointer, rubberBand, settleTransform } from '../gestures/gestureMath';

const STRIP_COUNT = 4;
const STRIP_IMAGE_PX = 120;
const PEEK_IMAGE_PX = 420;
const SWIPE_COMMIT_PX = 70;
const SWIPE_COMMIT_VELOCITY = 0.4;
const DISMISS_COMMIT_PX = 60;

export interface TripCardProps {
  trip: Trip;
  position: { index: number; count: number };
  onStep: (delta: -1 | 1) => void;
  onOpen: () => void;
  onOpenPhoto: (index: number) => void;
  onClose: () => void;
}

export function TripCard({ trip, position, onStep, onOpen, onOpenPhoto, onClose }: TripCardProps) {
  const dragRef = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onStep, onClose });
  useEffect(() => {
    handlers.current = { onStep, onClose };
  });

  // Horizontal swipe steps through trips; a downward pull puts the card away.
  useEffect(() => {
    const el = dragRef.current;
    if (!el) return;
    const tracker = createVelocityTracker();
    let start: { x: number; y: number; id: number } | null = null;
    let axis: 'x' | 'y' | null = null;
    let cancelSettle = () => {};

    const onDown = (event: PointerEvent) => {
      if (start || event.pointerType === 'mouse' || (event.target instanceof Element && event.target.closest('button'))) return;
      start = { x: event.clientX, y: event.clientY, id: event.pointerId };
      axis = null;
      tracker.reset();
      tracker.add(event.clientX, event.clientY);
    };
    const onMove = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (!axis) {
        if (Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
        axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
        cancelSettle();
        el.setPointerCapture(event.pointerId);
      }
      tracker.add(event.clientX, event.clientY);
      el.style.transition = 'none';
      el.style.transform = axis === 'x' ? `translate3d(${dx}px, 0, 0)` : `translate3d(0, ${dy > 0 ? dy : rubberBand(dy, el.offsetHeight)}px, 0)`;
    };
    const onUp = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      const released = axis;
      start = null;
      axis = null;
      if (!released) return;
      const velocity = tracker.velocity();
      const ok = event.type === 'pointerup';
      if (ok && released === 'y' && (dy > DISMISS_COMMIT_PX || velocity.y > SWIPE_COMMIT_VELOCITY)) {
        handlers.current.onClose();
        return;
      }
      if (ok && released === 'x' && (Math.abs(dx) > SWIPE_COMMIT_PX || Math.abs(velocity.x) > SWIPE_COMMIT_VELOCITY)) {
        el.style.transform = '';
        handlers.current.onStep(dx < 0 ? 1 : -1);
        return;
      }
      cancelSettle = settleTransform(el, 'translate3d(0, 0, 0)', () => {
        el.style.transform = '';
      });
    };
    const unlisten = listenPointer(el, {
      down: onDown,
      move: onMove,
      up: onUp,
    });
    return () => {
      cancelSettle();
      unlisten();
    };
  }, []);

  const strip = trip.photos.slice(0, STRIP_COUNT);
  const more = trip.photos.length - strip.length;

  return (
    <motion.section
      className="trip-card-slot"
      aria-label={`${trip.title}, trip ${position.index + 1} of ${position.count}`}
      initial={{ y: '110%' }}
      animate={{ y: 0 }}
      exit={{ y: '110%' }}
      transition={springs.snappy}
    >
      <div ref={dragRef} className="trip-card-drag">
        <GlassCard className="trip-card">
          <span className="trip-card-grabber" aria-hidden="true" />
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={trip.id}
              className="trip-card-body"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={effects.snappy}
            >
              <div className="trip-card-head">
                <div className="trip-card-titles">
                  <h2 className="trip-card-title">{trip.title}</h2>
                  <p className="trip-card-meta">{[formatTripPlaceSubtitle(trip), formatTripDates(trip)].filter(Boolean).join(' · ')}</p>
                </div>
                {trip.friends.length > 0 ? (
                  <span className="avatar-stack" aria-label={`With ${trip.friends.map((f) => f.name).join(', ')}`}>
                    {trip.friends.map((f) => (
                      <Avatar key={f.id} name={f.name} size="sm" />
                    ))}
                  </span>
                ) : null}
              </div>
              <ul className="trip-card-strip">
                {strip.map((photo, i) => (
                  <li key={photo.id}>
                    <button
                      type="button"
                      className="trip-card-thumb shape-squircle--tile"
                      onClick={() => onOpenPhoto(i)}
                      aria-label={`Open photo: ${photo.alt}`}
                    >
                      <img src={photoUrl(photo, STRIP_IMAGE_PX)} alt="" draggable={false} style={{ backgroundColor: photo.color }} />
                      {i === strip.length - 1 && more > 0 ? <span className="trip-card-more">+{more}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            </motion.div>
          </AnimatePresence>
          <div className="trip-card-actions">
            <IconButton variant="tinted" label="Previous trip" icon={<CaretLeft weight="bold" />} disabled={position.index === 0} onClick={() => onStep(-1)} />
            <Button variant="primary" size="lg" className="trip-card-open" onClick={onOpen} icon={<ArrowRight weight="bold" />} iconPosition="right">
              View trip
            </Button>
            <IconButton
              variant="tinted"
              label="Next trip"
              icon={<CaretRight weight="bold" />}
              disabled={position.index === position.count - 1}
              onClick={() => onStep(1)}
            />
          </div>
        </GlassCard>
      </div>
    </motion.section>
  );
}

const PEEK_ANGLES = [-6, 4, -2];
const PEEK_STACK_STEP_PX = 14;
const PEEK_STAGGER_S = 0.03;

/** Press-and-hold preview: the trip's first photos fanned large over a dimmed map. Lifting the finger closes it. */
export function PhotoPeek({ trip }: { trip: Trip }) {
  const photos = trip.photos.slice(0, PEEK_ANGLES.length).reverse();
  return (
    <motion.div className="photo-peek" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={effects.snappy} aria-live="polite">
      <div className="photo-peek-stack">
        {photos.map((photo, i) => (
          <motion.img
            key={photo.id}
            className="photo-peek-photo shape-squircle--card"
            src={photoUrl(photo, PEEK_IMAGE_PX)}
            alt=""
            style={{ backgroundColor: photo.color }}
            initial={{ scale: 0.6, rotate: 0, y: 40 }}
            animate={{
              scale: 1,
              rotate: PEEK_ANGLES[i],
              y: (photos.length - 1 - i) * -PEEK_STACK_STEP_PX,
            }}
            transition={{ ...springs.bouncy, delay: i * PEEK_STAGGER_S }}
          />
        ))}
      </div>
      <p className="photo-peek-title">{trip.title}</p>
      <p className="photo-peek-meta">
        {formatTripDates(trip)} · {trip.photos.length} photos
      </p>
    </motion.div>
  );
}
