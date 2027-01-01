import type { Brand } from "./brand.ts";

export type DisplayText = Brand<string, "DisplayText">;

const JWT = /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const C0_PICTURES = 0x2400;
const DELETE_PICTURE = "\u2421";

export const DisplayText = {
  line(value: unknown): DisplayText {
    return String(value)
      .replace(/[\r\n\t\u2028\u2029]+/g, " ")
      .replace(/\p{Cc}/gu, "")
      .replace(JWT, "[省略]") as DisplayText;
  },

  // 差分では制御文字だけの違いも見える必要があるので、除去せず記号に置き換える
  visible(value: unknown): DisplayText {
    return String(value).replace(/(?![\n\t])\p{Cc}/gu, (found) => {
      const code = found.charCodeAt(0);
      if (code < 0x20) return String.fromCharCode(C0_PICTURES + code);
      return code === 0x7f ? DELETE_PICTURE : `<U+${code.toString(16).toUpperCase().padStart(4, "0")}>`;
    }) as DisplayText;
  },
};
