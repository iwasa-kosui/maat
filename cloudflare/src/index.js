import { admit, CLAIMS_HEADER } from "./access.js";
import { authenticate, authReply, sessionReply } from "./auth.js";
import { homeReply } from "./home.js";
import { PROJECT_HEADER } from "./project.js";
import { projectsApi } from "./projects.js";
import { plain, SECURITY } from "./reply.js";
import { routeOf } from "./routes.js";
import { AGENT_CLAIMS, Reach } from "./token.js";
import { tokensApi } from "./tokens.js";

export { Registry } from "./registry.js";
export { Workshop } from "./workshop.js";

const NO_PROJECT = "指定されたプロジェクトが見つかりません";

export default {
  async fetch(request, env) {
    const { claims, refused } = await admit(request, env);
    if (refused) return plain(refused.message, refused.status);
    const url = new URL(request.url);
    const route = routeOf(url.pathname);
    const registry = env.REGISTRY.get(env.REGISTRY.idFromName("registry"));
    const identity = await authenticate(request, env, registry);
    if (!identity) return plain("アクセストークンを確認できません", 401);
    if (route.kind === "missing") return plain("該当する内容がありません", 404);
    const credential = identity.token ? (await identity.account()).credential : null;
    const reach = credential ? Reach.of(credential, route) : "within";
    if (reach === "hidden") return plain(NO_PROJECT, 404);
    if (reach === "beyond") return plain("この要求は受け付けられません", 403);
    if (route.kind === "home") return homeReply(request.method, route.path);
    const claimed = JSON.stringify(credential?.kind === "agent" ? AGENT_CLAIMS : claims);
    if (route.kind === "auth") return authReply(request, env, route.action, registry);
    if (route.kind === "session") return sessionReply(request, env, registry, identity);
    if (route.kind === "tokens" || route.kind === "token") return tokensApi(request, env, route, registry, identity);
    if (route.kind === "projects" || route.kind === "named") {
      return projectsApi(request, route, registry, claimed, async () => (await identity.account()).user ?? null);
    }
    const project = await registry.find(route.id);
    if (!project) return plain(NO_PROJECT, 404);
    if (route.kind === "bare") {
      return new Response(null, { status: 308, headers: { ...SECURITY, Location: `/p/${project.id}/${url.search}` } });
    }
    url.pathname = route.path;
    const forwarded = new Request(url, request);
    if (identity.token) forwarded.headers.delete("Authorization");
    forwarded.headers.set(CLAIMS_HEADER, encodeURIComponent(claimed));
    forwarded.headers.set(PROJECT_HEADER, encodeURIComponent(project.name));
    return env.WORKSHOP.get(env.WORKSHOP.idFromName(`project:${project.id}`)).fetch(forwarded);
  },
};
