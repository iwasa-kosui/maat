import type { decisions, questions, RequirementId } from "../model/library.maat";
import type { usecases } from "../model/rdra.maat";

export const implemented = ["extend-online"] satisfies RequirementId[];

export type Adopted = (typeof decisions)["extension-scope"]["adopted"];
export const adopted: Adopted = "reject";

export const status: (typeof decisions)["extension-scope"]["status"] = "decided";

export type Title = (typeof questions)["extension-scope"]["id"];
export const usecase: (typeof usecases)["extend-loan"]["id"] = "extend-loan";
export const assessed: (typeof questions)["extension-scope"]["options"]["reject"]["assessed"] = ["fairness"];

import type { epics, tasks, themes, MilestoneId, TaskId, TaskStatus } from "../model/plan.maat";

export const milestone: (typeof epics)["online-extension"]["milestone"] = "spring-release" satisfies MilestoneId;
export const theme: (typeof epics)["online-extension"]["theme"] = "self-service" satisfies keyof typeof themes;
export const after: (typeof tasks)["extend-api"]["after"] = ["define-limit"] as const satisfies readonly TaskId[];
export const state: (typeof tasks)["extend-api"]["status"] = "in-progress" satisfies TaskStatus;
