// 台帳(シーリングファンデータ)の読み取り: 列とカラムの対応
import { describe, expect, it } from "vitest";
import { cfPriceAddon, cfRowColumns, extractWorkbook, type ProductJson } from "../src/lib/excelExtract.js";
import { cfBook, row, type Cells } from "./helpers/workbook.js";

function cfCells(code: string, extra: Cells = {}): Cells {
  return {
    0: "○", // A 商品登録フラグ
    11: "OD", // L メーカー記号
    15: code, // P ID商品管理
    16: "オーデリック", // Q メーカー
    18: "シーリングファン", // S 商品概要
    19: "シーリングファン ", // T 商品名
    21: "WF001", // V 型番
    ...extra,
  };
}

function only(products: ProductJson[], code: string): ProductJson {
  const p = products.find((x) => x.productCode === code);
  if (!p) throw new Error(`${code} がない`);
  return p;
}

describe("cfRowColumns", () => {
  it("台帳の値のまま持つ(商品名は空白込み。S 列が空でも T 列を持つ)", () => {
    const c = cfRowColumns(row({ 18: "概要", 19: "商品名 ", 86: " 紹介文\n" }) as never);
    expect(c.product.summary).toBe("商品名 ");
    expect(c.product.detail).toBe(" 紹介文\n");
    expect(cfRowColumns(row({ 19: "商品名" }) as never).product.summary).toBe("商品名");
  });

  it("返金保証: ○=90日、なし=0日、空=null", () => {
    expect(cfRowColumns(row({ 81: "○" }) as never).product.moneyBackDays).toBe(90);
    expect(cfRowColumns(row({ 81: "なし" }) as never).product.moneyBackDays).toBe(0);
    expect(cfRowColumns(row({}) as never).product.moneyBackDays).toBeNull();
  });

  it("定価 O はオープン価格(小文字も)", () => {
    expect(cfRowColumns(row({ 40: "o" }) as never).product.isOpenPrice).toBe(true);
    expect(cfRowColumns(row({ 40: 30000 }) as never).product.isOpenPrice).toBe(false);
  });

  it("風量: 数値でない文字(large1 など)だけ windVolumeLabel に持つ", () => {
    expect(cfRowColumns(row({ 58: "large1" }) as never).fanAttrs.windVolumeLabel).toBe("large1");
    expect(cfRowColumns(row({ 58: "123" }) as never).fanAttrs.windVolumeLabel).toBeNull();
    expect(cfRowColumns(row({ 58: 123 }) as never).fanAttrs.windVolumeLabel).toBeNull();
  });

  it("予約・入荷日: 日付セルと台帳の写しの {$date} を日付にし、メモ書きは持たない", () => {
    const d = new Date("2026-12-20T00:00:00.000Z");
    expect(cfRowColumns(row({ 7: d }) as never).product.reserveStartAt).toEqual(d);
    expect(cfRowColumns(row({ 7: { $date: d.toISOString() } }) as never).product.reserveStartAt).toEqual(d);
    expect(cfRowColumns(row({ 7: "未定" }) as never).product.reserveStartAt).toBeNull();
    expect(cfRowColumns(row({ 7: "" }) as never).product.reserveStartAt).toBeNull();
  });

  it("寸法・重量は小数のまま", () => {
    const c = cfRowColumns(row({ 32: 1320.5, 33: 380, 36: 7.000000000000001 }) as never);
    expect(c.product).toMatchObject({ widthMm: 1320.5, heightMm: 380, weightKg: 7.000000000000001 });
  });
});

describe("cfPriceAddon", () => {
  it("販売価格の式で足している数字の合計(+450 も含める)", () => {
    expect(cfPriceAddon("ROUND((AN12*0.47)+3000,0)")).toBe(3000);
    expect(cfPriceAddon("ROUND(($AN12*0.47)+3000+450,0)")).toBe(3450);
    expect(cfPriceAddon("ROUND(AN12*0.47,0)")).toBe(0);
  });

  it("(定価-5000)*率 … +5000 の形は、5000 を加工費として除く", () => {
    expect(cfPriceAddon("ROUND(((AN12-5000)*0.47)+1000+5000,0)")).toBe(1000);
    expect(cfPriceAddon("ROUND(((AN12-5000)*0.47)+5000+4000+450,0)")).toBe(4450);
  });

  it("手入力・定価販売・部品の合計など、この形でない式は null", () => {
    expect(cfPriceAddon(undefined)).toBeNull();
    expect(cfPriceAddon("AN12")).toBeNull();
    expect(cfPriceAddon("AT13+(AT14*BL14)")).toBeNull();
    expect(cfPriceAddon("16530+450")).toBeNull();
    expect(cfPriceAddon("ROUND(((AN12+6000)*0.65)+450,0)")).toBeNull();
  });
});

describe("extractCf", () => {
  it("加算額は AT 列の値でなく式から読む", () => {
    const r = extractWorkbook(
      cfBook({
        rows: [
          cfCells("ODE010", { 39: 50000, 45: { t: "n", v: 26950, f: "ROUND((AN2*0.47)+3000+450,0)" } }),
          cfCells("ODE011", { 39: 50000, 45: 26950 }),
        ],
      })
    );
    expect(only(r.products, "ODE010").priceAddon).toBe(3450);
    expect(only(r.products, "ODE010").sellingPriceExTax).toBe(26950);
    expect(only(r.products, "ODE011").priceAddon).toBeNull();
  });

  it("セット型番があれば SET、バリエーション型番があればバリエーションにする", () => {
    const r = extractWorkbook(
      cfBook({
        rows: [cfCells("ODE001", { 22: "FAN-1", 23: "LIGHT-1", 29: "WF001-W", 30: "WF001-B", 93: "カラー", 94: "白", 95: "黒", 102: "v.jpg" })],
      })
    );
    expect(r.bookType).toBe("CF");
    const p = only(r.products, "ODE001");
    expect(p.productKind).toBe("SET");
    expect(p.setComponents).toEqual([
      { componentModel: "FAN-1", role: "FAN", qty: 1 },
      { componentModel: "LIGHT-1", role: "LIGHT", qty: 1 },
    ]);
    expect(p.variations).toEqual([
      expect.objectContaining({ variationNo: 1, modelNumber: "WF001-W", optionValue: "白", axisName: "カラー", imageName: "v.jpg", isRepresentative: true }),
      expect.objectContaining({ variationNo: 2, modelNumber: "WF001-B", optionValue: "黒", imageName: null, isRepresentative: false }),
    ]);
  });

  it("バリエーションが無ければ商品の型番で1つ作る", () => {
    const r = extractWorkbook(cfBook({ rows: [cfCells("ODE002", { 102: "v.jpg" })] }));
    expect(only(r.products, "ODE002").variations).toEqual([
      expect.objectContaining({ variationNo: 1, skuCode: "ODE002v1", modelNumber: "WF001", imageName: "v.jpg" }),
    ]);
  });

  it("出力に使わない台帳の項目もカラムとして持つ(DeNA価格・単品・シリーズ)", () => {
    const r = extractWorkbook(cfBook({ rows: [cfCells("ODE003", { 48: 12345.6, 146: "単品", 148: "WFシリーズ" })] }));
    expect(only(r.products, "ODE003")).toMatchObject({ denaPrice: 12346, singleFlag: "単品", seriesName: "WFシリーズ" });
  });

  it("サブ紹介文_個別は空白だけのセルも持つ(Yahoo・Amazon のマクロは入力ありと判定する)", () => {
    const r = extractWorkbook(cfBook({ rows: [cfCells("ODE007", { 85: "  ", 87: "  " })] }));
    expect(only(r.products, "ODE007").descriptions).toEqual([{ label: "サブ紹介文_個別", body: "  " }]);
  });

  it("S 列が空でも T 列を商品名(summary)として持つ", () => {
    const r = extractWorkbook(cfBook({ rows: [cfCells("ODE008", { 18: null, 19: "シーリングファン XX " })] }));
    expect(only(r.products, "ODE008")).toMatchObject({ name: "シーリングファン XX", summary: "シーリングファン XX " });
  });

  it("商品コードの形でない行は読まない", () => {
    const r = extractWorkbook(cfBook({ rows: [cfCells("ODE004"), cfCells("メモ行"), cfCells("ODE005", { 18: null, 19: null })] }));
    expect(r.products.map((p) => p.productCode)).toEqual(["ODE004"]);
  });

  it("Amazon の ASIN 一覧: 同じ SKU は最後の行を使い、重複の印を付ける", () => {
    const r = extractWorkbook(
      cfBook({
        rows: [cfCells("ODE006")],
        asinIv: [
          { 0: "SKU-1", 8: "ASIN", 13: "B000000001", 15: "DEFAULT" },
          { 0: "SKU-2", 8: "ASIN", 13: "B000000002" },
          { 0: "SKU-1", 8: "ASIN", 13: "B000000003", 15: "AMAZON_JP" },
        ],
        asinSd: [{ 0: 12345, 13: 4900000000000 }],
      })
    );
    expect(r.amazonAsins).toEqual([
      {
        account: "IV",
        rows: [
          { sku: "SKU-1", productIdValue: "B000000003", productIdType: "ASIN", fulfillmentChannel: "AMAZON_JP", duplicated: true },
          { sku: "SKU-2", productIdValue: "B000000002", productIdType: "ASIN", fulfillmentChannel: null, duplicated: false },
        ],
      },
      { account: "SD", rows: [{ sku: "12345", productIdValue: "4900000000000", productIdType: null, fulfillmentChannel: null, duplicated: false }] },
    ]);
  });

  it("見出しが想定と違えば取り込まずに止める", () => {
    expect(() => extractWorkbook(cfBook({ rows: [], headerOverride: { 36: "別の列" } }))).toThrow(/AK列は「重量」/);
  });
});
