import type { QuestionId, questions, requirements, RequirementId } from "../model/library.maat";

export const wrongId: RequirementId = "extension-scope" satisfies QuestionId;

declare const question: (typeof questions)["extension-scope"];
export const wrongValue: (typeof requirements)["extend-online"] = question;
