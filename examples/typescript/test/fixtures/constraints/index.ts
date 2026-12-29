import type { constraints, questions, ConstraintId } from "./model.maat";

export const referred: ConstraintId = "any-port";
export const level: (typeof constraints)["any-port"]["level"] = "must";
export const section: (typeof constraints)["any-port"]["source"]["section"] = "7.3";
export const audience: (typeof constraints)["any-port"]["audience"] = "認可サーバー";
export const violated: (typeof questions)["port"]["options"]["exact"]["violates"] = ["any-port"];
export const satisfied: (typeof questions)["port"]["options"]["free"]["satisfies"] = ["any-port"];
export const missing: ConstraintId = "gone";
