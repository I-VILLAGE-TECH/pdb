// 台帳(ペンダントライト一覧)の読み取り: 列とカラムの対応
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { extractWorkbook, type ProductJson } from "../src/lib/excelExtract.js";
import { plBook, type Cells } from "./helpers/workbook.js";

// 1行分のセル。列番号は台帳の位置(0始まり)
function plCells(sku: string, parent: string, kind: string, extra: Cells = {}): Cells {
  return {
    0: "○", // A 投入フラグ
    6: "PL", // G 商品種別
    7: "KO", // H メーカーID
    9: 148, // J 通番
    15: kind, // P 製品識別
    16: parent, // Q fazoo管理型番 親
    18: sku, // S fazoo管理型番(ユニーク)
    20: "コイズミ", // U メーカー名
    24: "AH42633L", // Y メーカー型番
    82: "ペンダントライト ", // CE イメージ名(末尾の空白も持つ)
    ...extra,
  };
}

function only(products: ProductJson[], code: string): ProductJson {
  const p = products.find((x) => x.productCode === code);
  if (!p) throw new Error(`${code} がない`);
  return p;
}

describe("extractPl", () => {
  it("投入フラグ○の行に、製品識別が単品・親バリエーションの行が無ければ止める(現行マクロと同じ)", () => {
    const book = plBook({
      rows: [
        plCells("KO-1-BKV01", "KO-1-BK", "親バリエーション"),
        plCells("KO-1-WHV02", "KO-1-WH", "子バリエーション"), // 親の型番を間違えた子の行
      ],
    });
    expect(() => extractWorkbook(book)).toThrow(/KO-1-WH（ペンダントライト一覧・\d+行目）/);
  });

  it("単品の行に○の子バリエーションの行を足しただけなら止める(マクロのバリエーション出力が止まる)", () => {
    const book = plBook({
      rows: [plCells("KO-1-WHV01", "KO-1-WH", "単品"), plCells("KO-1-WHV02", "KO-1-WH", "子バリエーション", { 17: 2 })],
    });
    expect(() => extractWorkbook(book)).toThrow(/親バリエーションがありません/);
  });

  it("親バリエーションの行が2つ以上なら最後の行を親にする(マクロと同じ)", () => {
    const r = extractWorkbook(
      plBook({
        rows: [
          plCells("KO-1-WHV01", "KO-1-WH", "親バリエーション", { 17: 1 }),
          plCells("KO-1-WHV02", "KO-1-WH", "親バリエーション", { 17: 2 }),
        ],
      })
    );
    const vs = only(r.products, "KO-1-WH").variations as Array<{ skuCode: string; isRepresentative: boolean }>;
    expect(vs.filter((v) => v.isRepresentative).map((v) => v.skuCode)).toEqual(["KO-1-WHV02"]);
  });

  it("親の行が無くても、投入フラグが○でない行だけなら止めない(マクロは○の行だけを見る)", () => {
    const book = plBook({
      rows: [
        plCells("KO-1-BKV01", "KO-1-BK", "親バリエーション"),
        plCells("KO-1-WHV02", "KO-1-WH", "子バリエーション", { 0: "×" }),
        plCells("KO-1-WHV03", "KO-1-WH", "子バリエーション", { 0: null }),
      ],
    });
    expect(extractWorkbook(book).products.map((p) => p.productCode).sort()).toEqual(["KO-1-BK", "KO-1-WH"]);
  });

  it("親と子の行を1商品にまとめ、行ごとの値をバリエーションに持つ", () => {
    const r = extractWorkbook(
      plBook({
        rows: [
          plCells("KO-1-WHV01", "KO-1-WH", "親バリエーション", { 17: 1, 27: 10000, 53: 1.2, 76: "電球色", 99: "m1.jpg" }),
          plCells("KO-1-WHV02", "KO-1-WH", "子バリエーション", { 17: 2, 27: "O", 53: 1.5, 76: "昼白色", 99: "m2.jpg", 101: "i1.jpg" }),
        ],
      })
    );
    expect(r.bookType).toBe("PL");
    const p = only(r.products, "KO-1-WH");
    expect(p.productKind).toBe("VARIATION_PARENT");
    expect(p.name).toBe("ペンダントライト "); // 生値
    const vs = p.variations as Array<Record<string, unknown>>;
    expect(vs).toHaveLength(2);
    expect(vs[0]).toMatchObject({ variationNo: 1, skuCode: "KO-1-WHV01", isRepresentative: true, rowKind: "親バリエーション", listPriceExTax: 10000, weightKg: 1.2, bulbColor: "電球色", imageName: "m1.jpg" });
    expect(vs[1]).toMatchObject({ variationNo: 2, isRepresentative: false, rowKind: "子バリエーション", listPriceExTax: null, isOpenPrice: false, weightKg: 1.5 });
    expect(vs[1].images).toEqual([
      { imageType: "MAIN", sortNo: 1, fileName: "m2.jpg" },
      { imageType: "IMAGE", sortNo: 1, fileName: "i1.jpg" },
    ]);
    // 台帳の行は履歴としてシート順に持つ(行番号は1始まり。見出しが3行目なので4行目から)
    expect((p.ledgerRows as Array<{ rowNo: number; skuCode: string }>).map((x) => [x.rowNo, x.skuCode])).toEqual([
      [4, "KO-1-WHV01"],
      [5, "KO-1-WHV02"],
    ]);
  });

  it("単品は SINGLE", () => {
    const r = extractWorkbook(plBook({ rows: [plCells("KO-2-BK", "KO-2-BK", "単品")] }));
    expect(only(r.products, "KO-2-BK").productKind).toBe("SINGLE");
  });

  it("出力に使わない台帳の項目もカラムとして持つ(キーワード・ショップサーブ型番・掲載・カタログ)", () => {
    const r = extractWorkbook(
      plBook({
        rows: [plCells("KO-3", "KO-3", "単品", { 129: "自動KW", 130: " R15,高演色 ", 134: "OD12960W", 136: "○", 148: "P222" })],
      })
    );
    expect(only(r.products, "KO-3")).toMatchObject({
      internalKeywordsAuto: "自動KW",
      internalKeywordsManual: "R15,高演色", // 前後の空白は除く
      shopserveModel: "OD12960W",
      yahooRakutenPublished: "○",
      catalog: "P222",
    });
  });

  it("作業管理列の日付: 日付にならない文字は原文を *DateText に残す", () => {
    const r = extractWorkbook(
      plBook({
        rows: [plCells("KO-4", "KO-4", "単品", { 140: "2026/6/19★価格改定", 142: new Date(2026, 4, 1), 143: "★", 144: "2026-07-01" })],
      })
    );
    expect(only(r.products, "KO-4")).toMatchObject({
      workDate: "2026-06-19",
      workDateText: "2026/6/19★価格改定",
      newRegDate: "2026-05-01",
      newRegDateText: null,
      publishedDate: null,
      publishedDateText: "★",
      eolDate: "2026-07-01",
      eolDateText: null,
    });
  });

  it("シートのモードとテンプレート行(IDだけの行)を商品に持つ", () => {
    const r = extractWorkbook(
      plBook({
        mode: "Optionモード",
        rows: [plCells("KO-5", "KO-5", "単品"), { 7: "KO", 9: 149 }, plCells("KO-6", "KO-6", "単品", { 9: 150 })],
      })
    );
    expect(only(r.products, "KO-5")).toMatchObject({ optionMode: true, otherSheet: false, templateRelKey: "KO149" });
    expect(only(r.products, "KO-6").templateRelKey).toBeNull();
  });

  it("その他別管理一覧FS の商品は otherSheet。作業管理列の位置がメインシートと違う", () => {
    const r = extractWorkbook(
      plBook({
        rows: [plCells("KO-7", "KO-7", "単品")],
        other: { rows: [plCells("OP-1", "OP-1", "単品", { 137: "2026/1/2", 145: "備考" })] },
      })
    );
    expect(only(r.products, "KO-7").otherSheet).toBe(false);
    expect(only(r.products, "OP-1")).toMatchObject({ otherSheet: true, workDate: "2026-01-02", memo: "備考" });
  });

  it("見出しが想定と違えば取り込まずに止める", () => {
    const buf = plBook({ rows: [] });
    // 見出しの「販売終了」を消したブック
    const wb = XLSX.read(buf, { type: "buffer" });
    wb.Sheets["ペンダントライト一覧"]["E3"] = { t: "s", v: "別の列" };
    const broken = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    expect(() => extractWorkbook(broken)).toThrow(/E列は「販売終了」/);
  });
});
