import type { RequirementId } from "../causes/model.maat";
import type { usecases } from "../../../model/rdra.maat";

export const used: [RequirementId, keyof typeof usecases] = ["r-one", "extend-loan"];
// noUnusedLocals が有効であることを、このエラーで確認する
const unused = 1;
