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

import type { parked, ParkedId, Phase, questions as focused } from "../model/focus.maat";
import type { figures, FigureId } from "../model/figures.maat";

export const phase: (typeof focused)["count-owner"]["phase"] = "design" satisfies Phase;
export const held: (typeof parked)["extension-count"]["status"] = "taken";
export const topic: (typeof parked)["extension-count"]["question"] = "count-owner";
export const later: ParkedId = "extension-count";
export const figure: FigureId = "extension-voices";
export const voice: (typeof figures)["extension-voices"]["items"]["waiter"]["id"] = "waiter";
export const attended: (typeof figures)["extension-voices"]["focus"] = ["waiter"];
