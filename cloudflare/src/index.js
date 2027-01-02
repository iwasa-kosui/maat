import { admit, CLAIMS_HEADER } from "./access.js";
import { authReply, sessionReply, signedInUser } from "./auth.js";
import { homeReply } from "./home.js";
import { PROJECT_HEADER } from "./project.js";
import { projectsApi } from "./projects.js";
import { plain, SECURITY } from "./reply.js";
import { routeOf } from "./routes.js";

export { Registry } from "./registry.js";
export { Workshop } from "./workshop.js";

export default {
  async fetch(request, env) {
    const { claims, refused } = await admit(request, env);
    if (refused) return plain(refused.message, refused.status);
    const url = new URL(request.url);
    const route = routeOf(url.pathname);
    if (route.kind === "missing") return plain("該当する内容がありません", 404);
    if (route.kind === "home") return homeReply(request.method, route.path);
    const claimed = JSON.stringify(claims);
    const registry = env.REGISTRY.get(env.REGISTRY.idFromName("registry"));
    if (route.kind === "auth") return authReply(request, env, route.action, registry);
    if (route.kind === "session") return sessionReply(request, env, registry);
    if (route.kind === "projects" || route.kind === "named") {
      return projectsApi(request, route, registry, claimed, () => signedInUser(request, env, registry));
    }
    const project = await registry.find(route.id);
    if (!project) return plain("指定されたプロジェクトが見つかりません", 404);
    if (route.kind === "bare") {
      return new Response(null, { status: 308, headers: { ...SECURITY, Location: `/p/${project.id}/${url.search}` } });
    }
    url.pathname = route.path;
    const forwarded = new Request(url, request);
    forwarded.headers.set(CLAIMS_HEADER, encodeURIComponent(claimed));
    forwarded.headers.set(PROJECT_HEADER, encodeURIComponent(project.name));
    return env.WORKSHOP.get(env.WORKSHOP.idFromName(`project:${project.id}`)).fetch(forwarded);
  },
};
