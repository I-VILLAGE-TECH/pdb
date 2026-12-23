// ネクストエンジン(NE)の価格更新 CSV。業務側が手で作っている CSV(2026-12-17 受領のサンプル)と同じ形で出す。
// 設計: documents/02_検討事項/01_全体/10_NE商品登録・価格更新CSV_設計案.md の §3 ⑥〜⑧
// 仕組みは lib/mallCsv.ts を参照。新商品登録(①〜⑤)は別に作る
import type { MallFileFormat, MallFileSpec, MallSetSpec, ProductFull } from "../mallCsv.js";

// サンプルと同じ: cp932・CRLF・BOM なし・必要なときだけ "" で囲む
const NE_CSV: MallFileFormat = { delimiter: ",", quote: "auto", charset: "SHIFT_JIS", extension: "csv" };

// CF の単品とセットは、ジャンル(ID商品管理の3文字目)で分ける
const CF_SINGLE_GENRES = ["F", "E", "L", "O"]; // ファン・一体型・ライト・パイプや部材
const CF_SET_GENRES = ["B", "C"]; // 組み合わせ

const num = (v: number | null | undefined): string => (v == null ? "" : String(v));

/**
 * CF の NE の商品コード。バリエーションが 2 つ以上なら SKU(KIL004v1)、1 つなら型番の v を付けない(KIF049)
 */
export function neCfCodes(p: ProductFull): string[] {
  if (p.variations.length >= 2) return p.variations.map((v) => v.skuCode);
  return [p.productCode];
}

/** 原価(税込)= 仕入値(税抜)× 1.1 の 1 円未満切り捨て(サンプルどおり。225 → 247)。小数の誤差が出ないよう整数で計算する */
export function neGenkaFromExTax(cost: number | null | undefined): string {
  return cost == null ? "" : String(Math.floor((cost * 11) / 10));
}

// ⑥ ペンダントライト: 台帳の行(SKU)ごと。原価・定価・売価は行の値
function plPriceRows(products: ProductFull[]): string[][] {
  return products.flatMap((p) =>
    p.variations.map((v) => [v.skuCode, neGenkaFromExTax(v.cost), num(v.listPriceInTax), num(v.price)]),
  );
}

// ⑦ シーリングファン単品: 原価 = 仕入値(税込。AS)、定価 = 定価(税込。AO)、売価 = 販売価格1(税込。AU)
function cfSinglePriceRows(products: ProductFull[]): string[][] {
  return products
    .filter((p) => CF_SINGLE_GENRES.includes(p.genreCode ?? ""))
    .flatMap((p) => neCfCodes(p).map((code) => [code, num(p.costInTax), num(p.listPriceInTax), num(p.sellingPrice)]));
}

// ⑧ シーリングファンセット: セットの売価 = 販売価格1(税込。AU)、定価 = 定価(税込。AO)
function cfSetPriceRows(products: ProductFull[]): string[][] {
  return products
    .filter((p) => CF_SET_GENRES.includes(p.genreCode ?? ""))
    .flatMap((p) => neCfCodes(p).map((code) => [code, code, num(p.sellingPrice), num(p.listPriceInTax)]));
}

const PRICE_HEADER = ["syohin_code", "genka_tnk", "hyoji_tnk", "baika_tnk"];

export const NEXTENGINE_FILE_SPECS: MallFileSpec[] = [
  {
    channel: "nextengine",
    fileType: "price_pl",
    label: "PL 価格更新",
    book: "PL",
    format: NE_CSV,
    fileName: (stamp) => `NE価格更新CSV_ペンダントライト_${stamp}`,
    header: PRICE_HEADER,
    generate: plPriceRows,
  },
  {
    channel: "nextengine",
    fileType: "price_cf_single",
    label: "CF 価格更新(単品)",
    book: "CF",
    format: NE_CSV,
    fileName: (stamp) => `NE価格更新CSV_シーリングファン単品_${stamp}`,
    header: PRICE_HEADER,
    generate: cfSinglePriceRows,
  },
  {
    channel: "nextengine",
    fileType: "price_cf_set",
    label: "CF 価格更新(セット)",
    book: "CF",
    format: NE_CSV,
    fileName: (stamp) => `NE価格更新CSV_シーリングファンセット_${stamp}`,
    header: ["set_syohin_code", "set_syohin_name", "set_baika_tnk", "hyoji_tnk"],
    generate: cfSetPriceRows,
  },
];

export const NEXTENGINE_SET_SPECS: MallSetSpec[] = [
  {
    channel: "nextengine",
    fileType: "price_cf",
    label: "CF 価格更新(単品・セットを ZIP で)",
    book: "CF",
    members: ["price_cf_single", "price_cf_set"],
    zipName: (stamp) => `NE価格更新CSV_シーリングファン_${stamp}`,
  },
];
