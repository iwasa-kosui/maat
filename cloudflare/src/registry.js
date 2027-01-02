import { DurableObject } from "cloudflare:workers";
import { Project } from "./project.js";
import { rosterRules } from "./roster.js";
import { migrate } from "./schema.js";
import { Session } from "./session.js";

const COLUMNS = "id, name, created_at AS createdAt";

export class Registry extends DurableObject {
  #sql;

  constructor(ctx, env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    migrate(ctx.storage, Date.now());
  }

  list() {
    return this.#sql.exec(`SELECT ${COLUMNS} FROM projects ORDER BY created_at, id`).toArray();
  }

  find(id) {
    return this.#sql.exec(`SELECT ${COLUMNS} FROM projects WHERE id = ?`, Project.parseId(id)).toArray()[0] ?? null;
  }

  create(input, creator = null) {
    return this.ctx.storage.transactionSync(() => {
      const made = Project.create(this.find(input?.id), input, Date.now());
      if (!made.ok) return made;
      const { id, name, createdAt } = made.project;
      this.#sql.exec("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)", id, name, createdAt);
      if (creator !== null) {
        const members = rosterRules().founded(creator);
        if (!members) throw new Error("作成者を管理者として登録できません");
        this.#record(id, members);
      }
      return made;
    });
  }

  rename(id, input) {
    const renamed = Project.rename(this.find(id), input);
    if (renamed.ok) this.#sql.exec("UPDATE projects SET name = ? WHERE id = ?", renamed.project.name, renamed.project.id);
    return renamed;
  }

  signIn({ user, session, replaced, owner }) {
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM sessions WHERE expires_at <= ?", session.createdAt);
      if (replaced !== null) this.signOut(replaced);
      this.#sql.exec(
        "INSERT INTO users (id, login, updated_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET login = excluded.login, updated_at = excluded.updated_at",
        user.id, user.login, user.updatedAt,
      );
      this.#sql.exec(
        "INSERT INTO sessions (hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
        session.hash, session.userId, session.createdAt, session.expiresAt,
      );
      if (owner !== null) this.#adopt(owner);
    });
  }

  signedIn(hash, now) {
    const found = this.#sql.exec(
      "SELECT users.id AS id, users.login AS login, sessions.expires_at AS expiresAt FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.hash = ?",
      hash,
    ).toArray()[0];
    return found && Session.live(found, now) ? { id: found.id, login: found.login } : null;
  }

  signOut(hash) {
    this.#sql.exec("DELETE FROM sessions WHERE hash = ?", hash);
  }

  #adopt(owner) {
    const rules = rosterRules();
    for (const { id, rostered } of this.#sql.exec("SELECT id, rostered FROM projects").toArray()) {
      const recorded = rostered ? this.#sql.exec("SELECT user_id AS user, role FROM memberships WHERE project_id = ?", id).toArray() : null;
      const members = rules.adopted(recorded, owner);
      if (members && recorded === null) this.#record(id, members);
    }
  }

  #record(projectId, members) {
    for (const { user, role } of members) {
      this.#sql.exec("INSERT INTO memberships (project_id, user_id, role) VALUES (?, ?, ?)", projectId, user, role);
    }
    this.#sql.exec("UPDATE projects SET rostered = 1 WHERE id = ?", projectId);
  }
}
