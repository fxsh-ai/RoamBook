export interface Env {
  DB: D1Database;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  SESSION_SECRET: string;
  APP_ORIGIN?: string;
}

export type AppContext = EventContext<Env, string, Record<string, unknown>>;
