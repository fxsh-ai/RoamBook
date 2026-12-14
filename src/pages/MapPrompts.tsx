/**
 * Cards that float over the empty map before there is anything to show: sign in with Google when
 * signed out, then connect Google Photos when the account has no trips yet.
 */
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Images, Lock } from '../icons';
import { Button } from '../components/common/Button';
import { Presence } from '../components/common/Presence';
import { GlassCard } from '../components/common/GlassCard';
import { springs } from '../animations/motion';

const AUTH_ERROR_COPY: Record<string, string> = {
  cancelled: 'Sign-in was cancelled. Try again when you are ready.',
  expired: 'That sign-in link expired. Try again.',
  failed: 'Google sign-in failed. Try again.',
};

export function authErrorMessage(code: string | null): string | null {
  if (!code) return null;
  return AUTH_ERROR_COPY[code] ?? AUTH_ERROR_COPY.failed ?? null;
}

function MapPrompt({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  return (
    <motion.div className="trip-card-slot onboard-slot" initial={{ y: '110%' }} animate={{ y: 0 }} exit={{ y: '110%' }} transition={springs.snappy}>
      <GlassCard className="trip-card onboard-card">
        <h2 className="trip-card-title">{title}</h2>
        <p className="onboard-body">{body}</p>
        {children}
      </GlassCard>
    </motion.div>
  );
}

export interface SignInCardProps {
  /** False when the server has no Google OAuth keys, so the button would only return an error. */
  signInAvailable: boolean;
  error: string | null;
}

export function SignInCard({ signInAvailable, error }: SignInCardProps) {
  return (
    <MapPrompt
      title="Every trip you have taken, on one map"
      body="Sign in with Google, bring in your Google Photos, and roambook finds every trip and pins it where it happened."
    >
      <AnimatePresence initial={false}>
        {error ? (
          <Presence key="error" kind="leaf">
            <p className="onboard-error" role="alert">
              {error}
            </p>
          </Presence>
        ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {!signInAvailable ? (
          <Presence key="error" kind="leaf">
            <p className="onboard-error" role="alert">
              Google sign-in is not set up on this server yet.
            </p>
          </Presence>
        ) : null}
      </AnimatePresence>
      <Button
        variant="primary"
        size="lg"
        icon={<ArrowRight weight="bold" />}
        iconPosition="right"
        disabled={!signInAvailable}
        onClick={() => window.location.assign('/api/auth/google')}
      >
        Continue with Google
      </Button>
      <p className="match-note">
        <Lock size={14} />
        Your photos stay private. Nothing is shared with friends until you agree.
      </p>
    </MapPrompt>
  );
}

export function ConnectPhotosCard({ onConnect }: { onConnect: () => void }) {
  return (
    <MapPrompt
      title="Find your trips"
      body="Bring in photos from Apple Photos or Google Takeout. roambook reads them on this device and finds your trips by itself."
    >
      <Button variant="primary" size="lg" icon={<Images />} onClick={onConnect}>
        Import your trips
      </Button>
    </MapPrompt>
  );
}
