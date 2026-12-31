import { admit, CLAIMS_HEADER } from "./access.js";
import { plain } from "./reply.js";

export { Workshop } from "./workshop.js";

export default {
  async fetch(request, env) {
    const { claims, refused } = await admit(request, env);
    if (refused) return plain(refused.message, refused.status);
    const forwarded = new Request(request);
    forwarded.headers.set(CLAIMS_HEADER, encodeURIComponent(JSON.stringify(claims)));
    return env.WORKSHOP.get(env.WORKSHOP.idFromName("main")).fetch(forwarded);
  },
};
