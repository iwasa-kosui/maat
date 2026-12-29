import type { questions, requirements, RequirementId } from "../model/library.maat";

export type Extend = (typeof requirements)["extend-online"];
export type Reject = (typeof questions)["extension-scope"]["options"]["reject"];
export const completed: RequirementId = "extend-online";

// 型の中の添字だけで参照するファイルは、TypeScript が改名の対象から外すので、値の参照も置く
declare const model: typeof requirements;
export const statement = model["extend-online"];
