const PROJECTS = "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID";
const VERSIONS = "CREATE TABLE IF NOT EXISTS schema_versions (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)";

export const MIGRATIONS = Object.freeze([
  Object.freeze([
    "ALTER TABLE projects ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'",
    "ALTER TABLE projects ADD COLUMN rostered INTEGER NOT NULL DEFAULT 0",
    "CREATE TABLE users (id INTEGER PRIMARY KEY, login TEXT NOT NULL, updated_at INTEGER NOT NULL)",
    "CREATE TABLE memberships (project_id TEXT NOT NULL, user_id INTEGER NOT NULL, role TEXT NOT NULL, PRIMARY KEY (project_id, user_id)) WITHOUT ROWID",
    "CREATE TABLE sessions (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) WITHOUT ROWID",
  ]),
  Object.freeze([
    "CREATE TABLE tokens (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL, kind TEXT NOT NULL, project_id TEXT, label TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER, used_on TEXT) WITHOUT ROWID",
    "CREATE INDEX tokens_user ON tokens (user_id)",
  ]),
]);

export function migrate(storage, now, migrations = MIGRATIONS) {
  const { sql } = storage;
  storage.transactionSync(() => {
    sql.exec(PROJECTS);
    sql.exec(VERSIONS);
    const applied = new Set(sql.exec("SELECT version FROM schema_versions").toArray().map((row) => row.version));
    migrations.forEach((statements, at) => {
      const version = at + 1;
      if (applied.has(version)) return;
      for (const statement of statements) sql.exec(statement);
      sql.exec("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)", version, now);
    });
  });
}
