-- Store compressed trip photos directly in D1 (5 GB free tier, no R2 billing setup needed)

CREATE TABLE IF NOT EXISTS photo_blobs (
  photo_id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL,
  data BLOB NOT NULL
);
