import { DurableObject } from "cloudflare:workers";
import { Project } from "./project.js";

const COLUMNS = "id, name, created_at AS createdAt";

export class Registry extends DurableObject {
  #sql;

  constructor(ctx, env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    this.#sql.exec("CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID");
  }

  list() {
    return this.#sql.exec(`SELECT ${COLUMNS} FROM projects ORDER BY created_at, id`).toArray();
  }

  find(id) {
    return this.#sql.exec(`SELECT ${COLUMNS} FROM projects WHERE id = ?`, Project.parseId(id)).toArray()[0] ?? null;
  }

  create(input) {
    const made = Project.create(this.find(input?.id), input, Date.now());
    if (made.ok) {
      const { id, name, createdAt } = made.project;
      this.#sql.exec("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)", id, name, createdAt);
    }
    return made;
  }

  rename(id, input) {
    const renamed = Project.rename(this.find(id), input);
    if (renamed.ok) this.#sql.exec("UPDATE projects SET name = ? WHERE id = ?", renamed.project.name, renamed.project.id);
    return renamed;
  }
}
