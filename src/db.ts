import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

/** Reports and snapshots use Vietnam days. */
export const TZ = 'Asia/Ho_Chi_Minh';

/** YYYY-MM-DD of `d` in GMT+7. */
export function localDate(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
