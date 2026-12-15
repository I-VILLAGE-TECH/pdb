// PL の出力(futureshop・SPEC HTML・画像)が読む台帳の値を、通常のカラムから作る(CF は cfColumnValues.ts)。
// 出力側は以前の取込で products.extra に持っていた写し(sizeText・specRows など)の形で読むよう書かれているため、
// キーと形はそれと同じにしている。画面で登録・編集した商品も、取り込んだ商品と同じようにここから出力される
import type { CellValue } from "./html/vb.js";

type Variation = {
  variationNo: number;
  skuCode: string;
  isRepresentative: boolean;
  listed: boolean;
  backorder: boolean;
  eosFlag: boolean;
  itemType: string | null;
  rowKind: string | null;
  mainGroup: string | null;
  rowDisplayModel: string | null;
  modelNumber: string | null;
  isOpenPrice: boolean;
  listPriceExTax: number | null;
  widthMm: number | null;
  depthMm: number | null;
  heightMm: number | null;
  weightKg: number | null;
  totalHeightMinMm: number | null;
  totalHeightMaxMm: number | null;
  cordLengthMm: number | null;
  inclinedCeiling: number | null;
  bulbReplacement: string | null;
  mainBulbCount: number | null;
  bulbBase: string | null;
  raValue: number | null;
  initialBulbType: string | null;
  brightnessLm: number | null;
  colorTempLow: number | null;
  colorTempHigh: number | null;
  bulbKind2: string | null;
  bulbType: string | null;
  bulbColor: string | null;
  dimming: string | null;
  stepSwitching: string | null;
  rowName: string | null;
  comment: string | null;
  detail: string | null;
  imageName: string | null;
  opCategory: string | null;
};

export type PlColumnSource = {
  productCode: string;
  otherSheet: boolean;
  optionMode: boolean;
  templateRelKey: string | null;
  maker: { nameJp: string; imgFolder: string | null } | null;
  variations: Variation[];
};

export type PlColumnValues = {
  sheet: "other" | undefined; // その他別管理一覧FS の商品
  sheetMode: string | undefined; // "Optionモード"
  itemType: string | null; // 商品種別(代表の行)
  opCategory: string | null; // その他管理用カテゴリ1(代表の行)
  sizeText: { width: string | null; depth: string | null; height: string | null; totalMin: string | null; totalMax: string | null };
  plTemplateRelKey: string | null;
  // SPEC HTML 用: 商品の各行のセル(台帳の行の順。キーは VBA の列番号=1始まり)
  specRows: Array<Record<string, CellValue>>;
};

const textOf = (n: number | null): string | null => (n == null ? null : String(n));

function sortedRows(p: PlColumnSource): Variation[] {
  return [...p.variations].sort((a, b) => a.variationNo - b.variationNo);
}
// 代表の行(取込は親バリエーションの行、無ければ先頭の行)
function representative(p: PlColumnSource): Variation | undefined {
  const rows = sortedRows(p);
  return rows.find((v) => v.isRepresentative) ?? rows[0];
}

function specRow(p: PlColumnSource, v: Variation): Record<string, CellValue> {
  const cells: Record<number, CellValue> = {
    1: v.listed ? "○" : null,
    4: v.backorder ? "○" : null,
    5: v.eosFlag ? "○" : null,
    7: v.itemType,
    16: v.rowKind,
    17: p.productCode,
    21: p.maker?.nameJp ?? null,
    23: v.mainGroup,
    24: v.rowDisplayModel,
    25: v.modelNumber,
    28: v.isOpenPrice ? "O" : v.listPriceExTax,
    51: v.widthMm,
    52: v.depthMm,
    53: v.heightMm,
    54: v.weightKg,
    55: v.totalHeightMinMm,
    56: v.totalHeightMaxMm,
    57: v.cordLengthMm,
    58: v.inclinedCeiling,
    60: v.bulbReplacement,
    61: v.mainBulbCount,
    63: v.bulbBase,
    64: v.raValue,
    71: v.initialBulbType,
    72: v.brightnessLm,
    73: v.colorTempLow,
    74: v.colorTempHigh,
    75: v.bulbKind2,
    76: v.bulbType,
    77: v.bulbColor,
    78: v.dimming,
    79: v.stepSwitching,
    83: v.rowName,
    93: v.comment,
    94: v.detail,
    100: v.imageName,
    132: p.maker?.imgFolder ?? null,
    133: v.opCategory,
  };
  const out: Record<string, CellValue> = {};
  for (const [k, val] of Object.entries(cells)) if (val != null && val !== "") out[k] = val;
  return out;
}

const cache = new WeakMap<object, PlColumnValues>();

/** 出力が読む PL の台帳の値(キーは以前の extra の写しと同じ) */
export function plColumnValues(p: PlColumnSource): PlColumnValues {
  const hit = cache.get(p);
  if (hit) return hit;
  const rep = representative(p);
  const values: PlColumnValues = {
    sheet: p.otherSheet ? "other" : undefined,
    sheetMode: p.optionMode ? "Optionモード" : undefined,
    itemType: rep?.itemType ?? null,
    opCategory: rep?.opCategory ?? null,
    sizeText: {
      width: textOf(rep?.widthMm ?? null),
      depth: textOf(rep?.depthMm ?? null),
      height: textOf(rep?.heightMm ?? null),
      totalMin: textOf(rep?.totalHeightMinMm ?? null),
      totalMax: textOf(rep?.totalHeightMaxMm ?? null),
    },
    plTemplateRelKey: p.templateRelKey,
    specRows: sortedRows(p).map((v) => specRow(p, v)),
  };
  cache.set(p, values);
  return values;
}
