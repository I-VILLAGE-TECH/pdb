// 価格の自動計算(画面で入力中に価格を出すため)。計算は server/src/lib/priceCalc.ts と同じ(保存のときはサーバーが計算し直す)。
// 率は商品(CF)・行(PL)ごとの手打ち。価格の決め方が値引き販売・定価販売のとき、計算する価格の欄は表示だけにする。
import type { FormState } from "./productFields";

export const PRICE_MODE_OPTIONS: Array<[string, string]> = [
  ["", "手入力（未設定）"],
  ["DISCOUNT", "値引き販売（定価×販売率＋加算額）"],
  ["LIST", "定価販売"],
  ["MANUAL", "手入力"],
];
export const CHANNEL_PRICE_MODE_OPTIONS: Array<[string, string]> = [
  ["", "手入力"],
  ["DIVIDE", "販売価格 ÷ 0.9・÷ 0.93"],
  ["SAME", "販売価格と同じ"],
];
export const AUTO_NOTE = "自動計算";

function excelRound(x: number, digits = 0): number {
  const p = 10 ** digits;
  const v = Number((Math.abs(x) * p).toPrecision(15));
  return (Math.sign(x) * Math.floor(v + 0.5)) / p;
}
const inTax = (x: number) => excelRound(x + x * 0.1);
const num = (v: string | boolean | undefined): number | null => {
  if (typeof v !== "string" || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const auto = (s: FormState) => s.priceMode === "DISCOUNT" || s.priceMode === "LIST";

// ---------------- CF(商品) ----------------

/** CF で計算する価格の欄(表示だけにする) */
export function cfAutoKeys(s: FormState): Set<string> {
  if (!auto(s)) return new Set();
  const keys = ["listPriceInTax", "sellingPriceExTax", "sellingPrice", "totalPrice"];
  if (num(s.costRate) != null) keys.push("cost", "costInTax");
  if (s.channelPriceMode) keys.push("denaPrice");
  return new Set(keys);
}

/** CF の入力から価格を計算して、フォームの値に入れる */
export function applyCfAuto(s: FormState): FormState {
  if (!auto(s)) return s;
  const an = num(s.listPriceExTax);
  if (an == null) return s;
  const out: FormState = { ...s };
  const fee = num(s.processingFee) ?? 0;
  out.listPriceInTax = String(inTax(an));
  const costRate = num(s.costRate);
  if (costRate != null) {
    const cost = excelRound((an - fee) * costRate);
    out.cost = String(cost);
    out.costInTax = String(inTax(cost));
  }
  const rate = num(s.sellingRate);
  const at = s.priceMode === "LIST" ? an : rate != null ? excelRound((an - fee) * rate + (num(s.priceAddon) ?? 0) + fee) : null;
  if (at == null) return out;
  const au = inTax(at);
  out.sellingPriceExTax = String(at);
  out.sellingPrice = String(au);
  out.totalPrice = String(au);
  if (s.channelPriceMode === "DIVIDE") out.denaPrice = String(excelRound((au / 9.3) * 10));
  else if (s.channelPriceMode === "SAME") out.denaPrice = String(au);
  return out;
}

/**
 * CF の加算額の既定値(業務回答 2026-12-22。資料 09 §2-6)。
 * モーターを含む商品(F 単体ファン・E 一体型・C/B 組み合わせ)は 3000 + 450(会員登録 500 円引きを打ち消す分)。
 * 延長パイプ(O その他・C/B 組み合わせ)は長さで 30cm 未満 0、40cm 未満 500、80cm 未満 1000、それ以上 1500
 */
export function defaultCfAddon(genre: string, extensionPipe: string | boolean | undefined): number {
  const motor = ["F", "E", "C", "B"].includes(genre) ? 3450 : 0;
  const len = typeof extensionPipe === "string" ? Number(extensionPipe.replace(/[^\d.]/g, "")) : NaN;
  const pipe = !["O", "C", "B"].includes(genre) || !Number.isFinite(len) || len < 30 ? 0 : len < 40 ? 500 : len < 80 ? 1000 : 1500;
  return motor + pipe;
}

// ---------------- PL(台帳の行) ----------------

/** PL の行で計算する価格の欄 */
export function plRowAutoKeys(s: FormState): Set<string> {
  if (!auto(s)) return new Set();
  const keys = ["listPriceInTax", "sellingPrice", "price"];
  if (num(s.costRate) != null) keys.push("cost");
  return new Set(keys);
}

/** PL の行の入力から価格を計算して、フォームの値に入れる */
export function applyPlRowAuto(s: FormState): FormState {
  if (!auto(s)) return s;
  const ab = num(s.listPriceExTax);
  if (ab == null) return s;
  const out: FormState = { ...s };
  const ac = inTax(ab);
  out.listPriceInTax = String(ac);
  const costRate = num(s.costRate);
  if (costRate != null) out.cost = String(excelRound(ab * costRate));
  const rate = num(s.sellingRate);
  const ad = s.priceMode === "LIST" ? ac : rate != null ? excelRound((ab * rate + (num(s.priceAddon) ?? 0)) * 1.1) : null;
  if (ad == null) return out;
  const t = (v: string | boolean | undefined) => {
    const n = num(v);
    return n == null ? 0 : inTax(n);
  };
  out.sellingPrice = String(ad);
  out.price = String(ad + (num(s.mainBulbCount) ?? 0) * t(s.bulbPrice) + t(s.option1Price) + t(s.option2Price));
  return out;
}
