import { Project } from "./project.js";

const AMBIGUOUS = /\/\/|\\|%2f|%5c/i;
const MISSING = Object.freeze({ kind: "missing" });
const ASSETS = Object.freeze(["/assets/home.js", "/assets/home.css"]);

export function routeOf(path) {
  if (path === "/") return { kind: "home", path };
  if (ASSETS.includes(path)) return { kind: "home", path };
  if (path === "/api/projects") return { kind: "projects" };
  const named = /^\/api\/projects\/([^/]+)$/.exec(path);
  if (named) {
    const id = Project.parseId(named[1]);
    return id === null ? MISSING : { kind: "named", id };
  }
  const scoped = /^\/p\/([^/]+)(\/.*)?$/.exec(path);
  const id = Project.parseId(scoped?.[1]);
  if (id === null) return MISSING;
  const rest = scoped[2];
  if (rest === undefined) return { kind: "bare", id };
  return AMBIGUOUS.test(rest) ? MISSING : { kind: "project", id, path: rest };
}
