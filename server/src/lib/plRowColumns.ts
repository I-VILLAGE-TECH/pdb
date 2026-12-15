// ペンダントライトの台帳の1行(=1 SKU)から、バリエーションに持たせる行ごとの項目を取り出す。
// 取込(excelExtract.ts)と、取込済みの台帳の行からの移し替え(scripts/backfill-variation-columns.ts)で同じ変換を使う。
// 楽天・Yahoo PL の出力はこの値から台帳の行を組み立てる(ledgerRowFromColumns.ts)ため、文字は前後の空白・改行も含めて台帳のまま持つ。
// 列番号は台帳の位置(0始まり)。

// 行ごとの画像の列(先頭の列, 種別, 枠の数)。M01〜M02・I01〜I15・S01〜S03・F01〜F06
export const PL_ROW_IMAGE_COLS: Array<[number, "MAIN" | "IMAGE" | "SIZE" | "FUNCTION", number]> = [
  [99, "MAIN", 2],
  [101, "IMAGE", 15],
  [116, "SIZE", 3],
  [119, "FUNCTION", 6],
];

// 文字の列: 空欄は null、それ以外は台帳のまま(前後の空白も保つ)
function text(v: unknown): string | null {
  if (v == null || v === "") return null;
  return typeof v === "string" ? v : String(v);
}
// 数値の列: 数値でなければ null(小数はそのまま)
function num(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export type PlRowColumns = ReturnType<typeof plRowColumns>;

/** 行ごとの項目(既存のバリエーション項目は excelExtract.ts の variations で取り出す) */
export function plRowColumns(r: ArrayLike<unknown>) {
  const listPrice = text(r[28]);
  return {
    itemType: text(r[6]), // G 商品種別(PL/CL/OP…)
    arrivalText: text(r[5]), // F 入荷待ち文言
    mainGroup: text(r[22]), // W メイングループ(メーカー名／英字)
    listPriceInTax: num(r[28]), // AC 定価(税込)
    isOpenPrice: listPrice === "O", // AC が「O」= オープン価格
    widthMm: num(r[50]), // AY 幅
    depthMm: num(r[51]), // AZ 奥行
    heightMm: num(r[52]), // BA 高さ
    totalHeightMinMm: num(r[54]), // BC 全高(最低)
    totalHeightMaxMm: num(r[55]), // BD 全高(最高)
    bulbBase: text(r[62]), // BK 口金
    colorCategory: text(r[85]), // CH カテゴリ(カラー)
    comment: text(r[92]), // CO 商品コメント
    functionDetail1: text(r[94]), // CQ 機能詳細1
    functionDetail2: text(r[95]), // CR 機能詳細2
    functionDetail3: text(r[96]), // CS 機能詳細3
    functionDetail4: text(r[97]), // CT 機能詳細4
    functionDetail5: text(r[98]), // CU 機能詳細5
    // SPEC HTML が行ごとに読む項目
    rowKind: text(r[15]), // P 単品/親バリエーション/子バリエーション
    listPriceExTax: num(r[27]), // AB 定価(税抜)。「O」は isOpenPrice
    weightKg: num(r[53]), // BB 重量
    cordLengthMm: num(r[56]), // BE コード長
    inclinedCeiling: num(r[57]), // BF 傾斜天井
    raValue: num(r[63]), // BL Ra
    initialBulbType: text(r[70]), // BS 付属電球
    brightnessLm: num(r[71]), // BT ルーメン
    colorTempLow: num(r[72]), // BU 色温度(下限)
    colorTempHigh: num(r[73]), // BV 色温度(上限)
    stepSwitching: text(r[78]), // CA 段調光
    opCategory: text(r[132]), // EC その他管理用カテゴリ1
  };
}

/** 行ごとの画像(空欄の枠は持たない) */
export function plRowImages(r: ArrayLike<unknown>): Array<{ imageType: "MAIN" | "IMAGE" | "SIZE" | "FUNCTION"; sortNo: number; fileName: string }> {
  const out: ReturnType<typeof plRowImages> = [];
  for (const [start, imageType, count] of PL_ROW_IMAGE_COLS) {
    for (let i = 0; i < count; i++) {
      const fileName = text(r[start + i]);
      if (fileName) out.push({ imageType, sortNo: i + 1, fileName });
    }
  }
  return out;
}
