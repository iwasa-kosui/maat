import type { Brand } from "./brand.ts";

export type DisplayText = Brand<string, "DisplayText">;

const JWT = /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const MAAT_TOKEN = /maat_pat_[A-Za-z0-9_-]+/g;
const C0_PICTURES = 0x2400;
const DELETE_PICTURE = "\u2421";

const hex = (character: unknown) => (String(character).codePointAt(0) ?? 0).toString(16).padStart(4, "0");

export const DisplayText = {
  line(value: unknown): DisplayText {
    return String(value)
      .replace(/[\r\n\t\u2028\u2029]+/g, " ")
      .replace(/[\p{Cc}\p{Bidi_Control}]/gu, "")
      .replace(JWT, "[省略]")
      .replace(MAAT_TOKEN, "[省略]") as DisplayText;
  },

  // 差分では制御文字だけの違いも見える必要があるので、除去せず記号に置き換える
  visible(value: unknown): DisplayText {
    return String(value).replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, (found) => {
      const code = found.codePointAt(0) ?? 0;
      if (code < 0x20) return String.fromCharCode(C0_PICTURES + code);
      return code === 0x7f ? DELETE_PICTURE : `<U+${hex(found).toUpperCase()}>`;
    }) as DisplayText;
  },

  // この範囲の文字は JSON の文字列の中にだけ現れるので、出力全体を置き換えても値は変わらない
  json(value: unknown): DisplayText {
    return JSON.stringify(value, null, 2).replace(/[\u007f-\u009f\p{Bidi_Control}]/gu, (found) => `\\u${hex(found)}`) as DisplayText;
  },
};
