/**
 * Full-screen photo viewer with the gestures people expect from a phone photo app: swipe sideways to page,
 * pull down to close, pinch or double-tap to zoom, drag to pan while zoomed. Arrow keys page on desktop.
 * Gestures write transforms straight to the DOM so a drag never waits on a React render.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { CaretLeft, CaretRight } from '../icons';
import { CloseButton } from '../components/common/CloseButton';
import { IconButton } from '../components/common/IconButton';
import { effects } from '../animations/motion';
import { formatTripDay, photoUrl, type Trip } from '../domain/trips';
import { useViewerGestures } from '../gestures/useViewerGestures';

const VIEWER_IMAGE_PX = 1400;

export interface PhotoViewerProps {
  trip: Trip;
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}

export function PhotoViewer({ trip, index, onIndexChange, onClose }: PhotoViewerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const currentImageRef = useRef<HTMLImageElement>(null);
  const photos = trip.photos;
  const photo = photos[index];

  // Latest props for the long-lived listeners.
  const latest = useRef({
    index,
    count: photos.length,
    onIndexChange,
    onClose,
  });
  useEffect(() => {
    latest.current = { index, count: photos.length, onIndexChange, onClose };
  });

  // A new index renders the neighbors around it, so the track snaps back to center under them.
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    track.style.transition = 'none';
    track.style.transform = '';
  }, [index]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { index: i, count, onIndexChange: go } = latest.current;
      if (event.key === 'ArrowRight' && i < count - 1) go(i + 1);
      if (event.key === 'ArrowLeft' && i > 0) go(i - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useViewerGestures({ rootRef, trackRef, backdropRef, currentImageRef, latest }, index);

  if (!photo) return null;
  const neighbors = [index - 1, index, index + 1].filter((i) => i >= 0 && i < photos.length);

  return (
    <motion.div ref={rootRef} className="viewer" role="dialog" aria-modal="true" aria-label={`${trip.title}, photo ${index + 1} of ${photos.length}`}>
      {/* Only the backdrop and photo fade: an opacity fade on an ancestor of the glass controls would drop their blur. */}
      {/* The pull-down gesture writes the backdrop's own opacity, so the mount fade lives on a wrapper. */}
      <motion.div className="viewer-fade" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={effects.snappy}>
        <div ref={backdropRef} className="viewer-backdrop" />
      </motion.div>
      <motion.div
        className="viewer-stage"
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.94 }}
        transition={effects.default}
      >
        <div ref={trackRef} className="viewer-track">
          {neighbors.map((i) => {
            const p = photos[i];
            if (!p) return null;
            return (
              <div
                key={p.id}
                className="viewer-slide"
                style={{
                  transform: `translate3d(${(i - index) * 100}%, 0, 0)`,
                }}
              >
                <img
                  ref={i === index ? currentImageRef : undefined}
                  className="viewer-image"
                  src={photoUrl(p, VIEWER_IMAGE_PX)}
                  alt={p.alt}
                  draggable={false}
                />
              </div>
            );
          })}
        </div>
      </motion.div>
      <motion.header className="viewer-bar" initial={{ y: '-100%' }} animate={{ y: 0 }} exit={{ y: '-100%' }} transition={effects.snappy}>
        <CloseButton onClick={onClose} ariaLabel="Close photo" />
        <div className="viewer-caption">
          <p className="viewer-caption-title">{formatTripDay(trip, photo.day)}</p>
          <p className="viewer-caption-meta">
            {index + 1} of {photos.length}
          </p>
        </div>
      </motion.header>
      <div className="viewer-nav">
        <IconButton
          variant="glass"
          size="lg"
          label="Previous photo"
          icon={<CaretLeft weight="bold" />}
          disabled={index === 0}
          onClick={() => onIndexChange(index - 1)}
        />
        <IconButton
          variant="glass"
          size="lg"
          label="Next photo"
          icon={<CaretRight weight="bold" />}
          disabled={index === photos.length - 1}
          onClick={() => onIndexChange(index + 1)}
        />
      </div>
    </motion.div>
  );
}
