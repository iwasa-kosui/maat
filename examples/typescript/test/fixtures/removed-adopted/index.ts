import type { decisions } from "./model.maat";

export const removed: (typeof decisions)["q-removed"]["adopted"] = "o-gone";
export const changed: (typeof decisions)["q-changed"]["adopted"] = "o-lost";
export const target: (typeof decisions)["q-changed"]["cause"]["id"] = "o-lost";
