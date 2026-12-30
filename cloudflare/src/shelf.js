const isJournal = (name) => name.endsWith(".jsonl");

export const SOURCES = ["decisions.maat", "rdra.maat", "plan.maat", "figures.maat"];

/** 保存の内容は、手元で動かす maat のディレクトリと同じ名前と形式にする */
export class Shelf {
  #sql;

  constructor(sql) {
    this.#sql = sql;
    sql.exec("CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID");
    sql.exec("CREATE TABLE IF NOT EXISTS lines (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, body TEXT NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS lines_by_name ON lines (name, id)");
  }

  read(name) {
    if (isJournal(name)) {
      const rows = this.#sql.exec("SELECT body FROM lines WHERE name = ? ORDER BY id", name).toArray();
      return rows.length ? rows.map((row) => row.body + "\n").join("") : null;
    }
    return this.#sql.exec("SELECT body FROM files WHERE name = ?", name).toArray()[0]?.body ?? null;
  }

  write(name, body) {
    this.#sql.exec("INSERT INTO files (name, body) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body", name, body);
  }

  append(name, line) {
    this.#sql.exec("INSERT INTO lines (name, body) VALUES (?, ?)", name, line);
  }
}
