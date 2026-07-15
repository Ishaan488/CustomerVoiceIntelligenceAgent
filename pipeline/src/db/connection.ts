/**
 * Database connection singleton.
 *
 * Uses better-sqlite3 for synchronous, fast SQLite access.
 * DB path is configurable via DB_PATH env var (defaults to ./data.sqlite).
 */

import Database from "better-sqlite3";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env from project root
dotenv.config({ path: path.join(__dirname, "..", "..", "..", ".env") });

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "..", "..", "..", "data.sqlite");

let _db: Database.Database | null = null;

/**
 * Get or create the database connection singleton.
 * Enables WAL mode for better concurrent read performance.
 */
export function getDb(): Database.Database {
  if (!_db) {
    _db = new Database(DB_PATH);
    _db.pragma("journal_mode = WAL");
    _db.pragma("foreign_keys = ON");
    console.log(`📁 Database connected: ${DB_PATH}`);
  }
  return _db;
}

/**
 * Close the database connection.
 */
export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
