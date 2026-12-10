-- Initial D1 SQLite schema for roambook
-- Accounts (Google Sign-In), Trips, Compressed R2 Photos, Friends, and Consent-Gated Shared Trips

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  home_bases_json TEXT NOT NULL DEFAULT '[]',
  person_aliases_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  google_access_token TEXT,
  google_refresh_token TEXT,
  google_token_expires_at INTEGER,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  redirect_after TEXT NOT NULL DEFAULT '/',
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  place_name TEXT,
  country TEXT,
  lat REAL,
  lng REAL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('confirmed', 'maybe', 'dismissed')),
  promoted_from_known_place INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL CHECK (source IN ('takeout', 'picker', 'manual')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trips_user_status ON trips(user_id, status, start_date DESC);

CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('takeout', 'picker', 'upload')),
  external_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  taken_at_ms INTEGER NOT NULL,
  lat REAL,
  lng REAL,
  people_json TEXT NOT NULL DEFAULT '[]',
  mime_type TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  size_bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, source, external_id)
);
CREATE INDEX IF NOT EXISTS idx_photos_trip_id ON photos(trip_id, taken_at_ms ASC);

CREATE TABLE IF NOT EXISTS friendships (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined')),
  requester_friend_alias TEXT,
  addressee_friend_alias TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(requester_id, addressee_id)
);
CREATE INDEX IF NOT EXISTS idx_friendships_addressee ON friendships(addressee_id, status);

CREATE TABLE IF NOT EXISTS trip_groups (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  place_name TEXT,
  lat REAL,
  lng REAL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS trip_group_members (
  trip_group_id TEXT NOT NULL REFERENCES trip_groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (trip_group_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_tgm_user ON trip_group_members(user_id);

CREATE TABLE IF NOT EXISTS trip_match_requests (
  id TEXT PRIMARY KEY,
  requester_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requester_trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  target_trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  trip_group_id TEXT REFERENCES trip_groups(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined')),
  overlap_days INTEGER NOT NULL DEFAULT 0,
  distance_km REAL,
  matched_by TEXT NOT NULL CHECK (matched_by IN ('gps_and_date', 'place_and_date')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(requester_trip_id, target_trip_id)
);
CREATE INDEX IF NOT EXISTS idx_tmr_target ON trip_match_requests(target_user_id, status);

-- Consent-gated table: photos ONLY become visible to trip_group_members after explicit user approval.
CREATE TABLE IF NOT EXISTS shared_trip_photos (
  trip_group_id TEXT NOT NULL REFERENCES trip_groups(id) ON DELETE CASCADE,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  approved_at INTEGER NOT NULL,
  PRIMARY KEY (trip_group_id, photo_id)
);
CREATE INDEX IF NOT EXISTS idx_stp_group ON shared_trip_photos(trip_group_id);
