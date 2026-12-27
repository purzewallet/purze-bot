import { createClient } from '@libsql/client';
import type { GridState } from './gridLogic';

const json = (s: GridState) => JSON.stringify(s, (_k, v) => (typeof v === 'bigint' ? { $big: v.toString() } : v));
const parse = (t: string) => JSON.parse(t, (_k, v) => (v && typeof v.$big === 'string' ? BigInt(v.$big) : v)) as GridState;

/** Errors are thrown on purpose: with no database, the caller must not trade. */
export async function tursoStore(url: string, authToken: string) {
  const db = createClient({ url, authToken });
  await db.execute('CREATE TABLE IF NOT EXISTS grids (id TEXT PRIMARY KEY, state TEXT NOT NULL)');
  await db.execute('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  return {
    get: async (key: string) => (await db.execute({ sql: 'SELECT value FROM settings WHERE key = ?', args: [key] })).rows[0]?.value as string | undefined,
    set: async (key: string, value: string) => void await db.execute({
      sql: 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      args: [key, value],
    }),
    load: async () => (await db.execute('SELECT state FROM grids')).rows.map((r) => parse(String(r.state))),
    remove: async (id: string) => void await db.execute({ sql: 'DELETE FROM grids WHERE id = ?', args: [id] }),
    save: async (s: GridState) => void await db.execute({
      sql: 'INSERT INTO grids (id, state) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state',
      args: [s.grid.id, json(s)],
    }),
  };
}
