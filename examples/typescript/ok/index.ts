import type { decisions, questions, RequirementId } from "../model/library.maat";
import type { usecases } from "../model/rdra.maat";

export const implemented = ["extend-online"] satisfies RequirementId[];

export type Adopted = (typeof decisions)["extension-scope"]["adopted"];
export const adopted: Adopted = "reject";

export const status: (typeof decisions)["extension-scope"]["status"] = "decided";

export type Title = (typeof questions)["extension-scope"]["id"];
export const usecase: (typeof usecases)["extend-loan"]["id"] = "extend-loan";
export const assessed: (typeof questions)["extension-scope"]["options"]["reject"]["assessed"] = ["fairness"];
