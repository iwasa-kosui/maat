import { refuse } from "./access.js";
import { plain } from "./reply.js";

export { Workshop } from "./workshop.js";

export default {
  async fetch(request, env) {
    const refused = await refuse(request, env);
    if (refused) return plain(refused.message, refused.status);
    return env.WORKSHOP.get(env.WORKSHOP.idFromName("main")).fetch(request);
  },
};
