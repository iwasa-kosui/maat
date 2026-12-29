import type { decisions } from "./model.maat";

export const requirement: (typeof decisions)["q-requirement"]["cause"]["id"] = "none-requirement";
export const assumption: (typeof decisions)["q-assumption"]["cause"]["id"] = "none-assumption";
export const evidence: (typeof decisions)["q-evidence"]["cause"]["id"] = "none-evidence";
export const question: (typeof decisions)["q-title"]["cause"]["id"] = "none-question";
export const option: (typeof decisions)["q-option"]["cause"]["id"] = "o-title";
