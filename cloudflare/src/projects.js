import { permits } from "./permit.js";
import { plain, SECURITY } from "./reply.js";

const MAX_BODY_BYTES = 4096;
const STATUS = Object.freeze({ invalid: 422, duplicate: 409, missing: 404 });
const METHODS = Object.freeze({ projects: ["GET", "POST"], named: ["PATCH"] });

const reply = (body, status = 200) => Response.json(body, { status, headers: SECURITY });
const failed = (status, code, error) => reply({ error, code }, status);

export async function projectsApi(request, route, registry, claims, signedIn) {
  const url = new URL(request.url);
  const { method } = request;
  const origin = request.headers.get("Origin");
  if (origin !== null && origin !== url.origin) return plain("この要求は受け付けられません", 403);
  if (!METHODS[route.kind].includes(method)) return failed(405, "method", "この方法では要求できません");
  if (method === "GET") return reply({ projects: await registry.list() });
  if (origin === null || !permits(method, url.pathname, claims)) return failed(403, "forbidden", "この要求は受け付けられません");
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return failed(415, "content-type", "Content-Type は application/json にしてください");
  }
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY_BYTES) return failed(413, "too-large", "入力が文字数の上限を超えています");
  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return failed(400, "malformed", "要求の形式が正しくありません");
  }
  const given = { id: input?.id, name: input?.name };
  const done = method === "POST"
    ? await registry.create(given, (await signedIn())?.id ?? null)
    : await registry.rename(route.id, given);
  if (!done.ok) return failed(STATUS[done.reason], done.reason, done.message);
  return reply({ project: done.project }, method === "POST" ? 201 : 200);
}
