const isJournal = (name) => name.endsWith(".jsonl");
const isDerived = (name) => name.startsWith("headings/") || name.startsWith("notes/");
const encoder = new TextEncoder();
const PART_BYTES = 1_900_000;

export const SOURCES = ["decisions.maat", "rdra.maat", "plan.maat", "figures.maat"];

export class StorageFull extends Error {
  name = "StorageFull";

  constructor(cause) {
    super("保存できる容量の上限を超えたため、保存できません", { cause });
  }

  static of(error) {
    return /SQLITE_(FULL|TOOBIG)|database or disk is full|string or blob too big/.test(error?.message) ? new StorageFull(error) : error;
  }
}

function split(text) {
  const buffer = new Uint8Array(PART_BYTES);
  const parts = [];
  let at = 0;
  do {
    const { read } = encoder.encodeInto(text.slice(at), buffer);
    parts.push(text.slice(at, at + read));
    at += read;
  } while (at < text.length);
  return parts;
}

/** 保存の内容は、手元で動かす maat のディレクトリと同じ名前と形式にする */
export class Shelf {
  #storage;
  #sql;
  #staged = null;

  constructor(storage) {
    this.#storage = storage;
    this.#sql = storage.sql;
    this.#sql.exec("CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID");
    this.#sql.exec("CREATE TABLE IF NOT EXISTS lines (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, body TEXT NOT NULL)");
    this.#sql.exec("CREATE INDEX IF NOT EXISTS lines_by_name ON lines (name, id)");
    this.#sql.exec("CREATE TABLE IF NOT EXISTS file_parts (name TEXT NOT NULL, part INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (name, part)) WITHOUT ROWID");
    this.#sql.exec("CREATE TABLE IF NOT EXISTS line_parts (line INTEGER NOT NULL, part INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (line, part)) WITHOUT ROWID");
  }

  identity() {
    const stored = () => this.#sql.exec("SELECT body FROM files WHERE name = 'identity'").toArray()[0]?.body;
    const found = stored();
    if (found) return found;
    try {
      this.#sql.exec("INSERT OR IGNORE INTO files (name, body) VALUES ('identity', ?)", crypto.randomUUID());
    } catch (error) {
      if (!(StorageFull.of(error) instanceof StorageFull)) throw error;
    }
    return stored() ?? "";
  }

  begin() {
    this.#staged = { files: new Map(), lines: [] };
  }

  commit() {
    const staged = this.#staged;
    this.#staged = null;
    if (!staged || (!staged.files.size && !staged.lines.length)) return;
    const essential = staged.lines.length > 0 || [...staged.files.keys()].some((name) => !isDerived(name));
    try {
      this.#save(() => {
        for (const { name, line } of staged.lines) this.#insertLine(name, line);
        for (const [name, body] of staged.files) {
          if (body === null) this.#deleteFile(name);
          else this.#insertFile(name, body);
        }
      });
    } catch (error) {
      if (essential) throw error;
    }
  }

  discard() {
    this.#staged = null;
  }

  read(name) {
    if (this.#staged?.files.has(name)) return this.#staged.files.get(name);
    if (isJournal(name)) {
      const rows = this.#sql.exec("SELECT id, body FROM lines WHERE name = ? ORDER BY id", name).toArray();
      const rest = new Map();
      const parts = this.#sql.exec("SELECT line, p.body AS body FROM line_parts p JOIN lines l ON l.id = p.line WHERE l.name = ? ORDER BY line, part", name);
      for (const { line, body } of parts.toArray()) rest.set(line, (rest.get(line) ?? "") + body);
      const lines = [...rows.map((row) => row.body + (rest.get(row.id) ?? "")), ...this.#stagedLines(name)];
      return lines.length ? lines.map((line) => line + "\n").join("") : null;
    }
    const head = this.#sql.exec("SELECT body FROM files WHERE name = ?", name).toArray()[0];
    if (!head) return null;
    const parts = this.#sql.exec("SELECT body FROM file_parts WHERE name = ? ORDER BY part", name).toArray();
    return head.body + parts.map((row) => row.body).join("");
  }

  line(name, number) {
    const row = this.#sql.exec("SELECT id, body FROM lines WHERE name = ? ORDER BY id LIMIT 1 OFFSET ?", name, number - 1).toArray()[0];
    if (row) {
      const parts = this.#sql.exec("SELECT body FROM line_parts WHERE line = ? ORDER BY part", row.id).toArray();
      return row.body + parts.map((part) => part.body).join("");
    }
    if (!this.#staged) return null;
    const [{ stored }] = this.#sql.exec("SELECT count(*) AS stored FROM lines WHERE name = ?", name).toArray();
    return this.#stagedLines(name)[number - 1 - stored] ?? null;
  }

  stamp(name) {
    const [{ latest }] = this.#sql.exec("SELECT coalesce(max(id), 0) AS latest FROM lines WHERE name = ?", name).toArray();
    return latest;
  }

  write(name, body) {
    if (this.#staged) {
      this.#staged.files.set(name, body);
      return;
    }
    try {
      this.#save(() => this.#insertFile(name, body));
    } catch (error) {
      if (!isDerived(name)) throw error;
    }
  }

  remove(name) {
    if (this.#staged) {
      this.#staged.files.set(name, null);
      return;
    }
    this.#save(() => this.#deleteFile(name));
  }

  append(name, line) {
    if (this.#staged) {
      this.#staged.lines.push({ name, line });
      return;
    }
    this.#save(() => this.#insertLine(name, line));
  }

  #stagedLines(name) {
    return this.#staged?.lines.filter((staged) => staged.name === name).map((staged) => staged.line) ?? [];
  }

  #insertFile(name, body) {
    const [head, ...rest] = split(body);
    this.#sql.exec("INSERT INTO files (name, body) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body", name, head);
    this.#sql.exec("DELETE FROM file_parts WHERE name = ?", name);
    rest.forEach((part, at) => this.#sql.exec("INSERT INTO file_parts (name, part, body) VALUES (?, ?, ?)", name, at + 1, part));
  }

  #deleteFile(name) {
    this.#sql.exec("DELETE FROM files WHERE name = ?", name);
    this.#sql.exec("DELETE FROM file_parts WHERE name = ?", name);
  }

  #insertLine(name, line) {
    const [head, ...rest] = split(line);
    const [{ id }] = this.#sql.exec("INSERT INTO lines (name, body) VALUES (?, ?) RETURNING id", name, head).toArray();
    rest.forEach((part, at) => this.#sql.exec("INSERT INTO line_parts (line, part, body) VALUES (?, ?, ?)", id, at + 1, part));
  }

  #save(write) {
    try {
      this.#storage.transactionSync(write);
    } catch (error) {
      throw StorageFull.of(error);
    }
  }
}
