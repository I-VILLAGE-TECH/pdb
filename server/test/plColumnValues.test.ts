// PL の出力が読む台帳の値を、商品のカラムから作る(plColumnValues)と、台帳の1行からバリエーションの項目を取り出す(plRowColumns)
import { describe, expect, it } from "vitest";
import { plColumnValues, type PlColumnSource } from "../src/lib/plColumnValues.js";
import { plRowColumns, plRowImages } from "../src/lib/plRowColumns.js";
import { row } from "./helpers/workbook.js";

type V = PlColumnSource["variations"][number];

function variation(no: number, over: Partial<V> = {}): V {
  return {
    variationNo: no,
    skuCode: `KO-1V0${no}`,
    isRepresentative: false,
    listed: true,
    backorder: false,
    eosFlag: false,
    itemType: "PL",
    rowKind: "子バリエーション",
    mainGroup: null,
    rowDisplayModel: null,
    modelNumber: `AH${no}`,
    isOpenPrice: false,
    listPriceExTax: 10000,
    widthMm: null,
    depthMm: null,
    heightMm: null,
    weightKg: null,
    totalHeightMinMm: null,
    totalHeightMaxMm: null,
    cordLengthMm: null,
    inclinedCeiling: null,
    bulbReplacement: null,
    mainBulbCount: null,
    bulbBase: null,
    raValue: null,
    initialBulbType: null,
    brightnessLm: null,
    colorTempLow: null,
    colorTempHigh: null,
    bulbKind2: null,
    bulbType: null,
    bulbColor: null,
    dimming: null,
    stepSwitching: null,
    rowName: null,
    comment: null,
    detail: null,
    imageName: null,
    opCategory: null,
    ...over,
  };
}

function product(over: Partial<PlColumnSource> = {}): PlColumnSource {
  return {
    productCode: "KO-1",
    otherSheet: false,
    optionMode: false,
    templateRelKey: null,
    maker: { nameJp: "コイズミ", imgFolder: "koizumi" },
    variations: [variation(1, { isRepresentative: true, rowKind: "親バリエーション" }), variation(2)],
    ...over,
  };
}

describe("plColumnValues", () => {
  it("シートの種類とモード", () => {
    expect(plColumnValues(product())).toMatchObject({ sheet: undefined, sheetMode: undefined });
    expect(plColumnValues(product({ otherSheet: true, optionMode: true }))).toMatchObject({ sheet: "other", sheetMode: "Optionモード" });
  });

  it("商品の値は代表の行から取る(代表が無ければ番号が一番小さい行)", () => {
    const rep = plColumnValues(
      product({
        variations: [
          variation(1, { widthMm: 300, itemType: "PL" }),
          variation(2, { isRepresentative: true, widthMm: 450, depthMm: 450.5, totalHeightMaxMm: 1500, itemType: "OP", opCategory: "部材" }),
        ],
      })
    );
    expect(rep.itemType).toBe("OP");
    expect(rep.opCategory).toBe("部材");
    expect(rep.sizeText).toEqual({ width: "450", depth: "450.5", height: null, totalMin: null, totalMax: "1500" });

    const first = plColumnValues(product({ variations: [variation(3, { widthMm: 3 }), variation(2, { widthMm: 2 })] }));
    expect(first.sizeText.width).toBe("2");
  });

  it("テンプレート行のキーをそのまま出す", () => {
    expect(plColumnValues(product({ templateRelKey: "KO149" })).plTemplateRelKey).toBe("KO149");
  });

  it("SPEC HTML の行: バリエーションの番号順。VBA の列番号をキーにし、空は持たない", () => {
    const v = plColumnValues(
      product({
        variations: [
          variation(2, { listed: false, isOpenPrice: true, weightKg: 1.5, imageName: "m2.jpg" }),
          variation(1, { isRepresentative: true, rowKind: "親バリエーション", backorder: true, eosFlag: true, colorTempLow: 2700, opCategory: "部材" }),
        ],
      })
    );
    expect(v.specRows).toHaveLength(2);
    expect(v.specRows[0]).toMatchObject({ 1: "○", 4: "○", 5: "○", 7: "PL", 16: "親バリエーション", 17: "KO-1", 21: "コイズミ", 25: "AH1", 28: 10000, 73: 2700, 132: "koizumi", 133: "部材" });
    expect(v.specRows[1]).toMatchObject({ 16: "子バリエーション", 25: "AH2", 28: "O", 54: 1.5, 100: "m2.jpg" });
    expect(v.specRows[1]).not.toHaveProperty("1"); // 登録フラグなし
    expect(v.specRows[1]).not.toHaveProperty("4");
    expect(v.specRows[1]).not.toHaveProperty("73");
  });

  it("メーカーが無い商品はメーカーのセルを持たない", () => {
    const v = plColumnValues(product({ maker: null }));
    expect(v.specRows[0]).not.toHaveProperty("21");
    expect(v.specRows[0]).not.toHaveProperty("132");
  });
});

describe("plRowColumns", () => {
  it("台帳の1行から行ごとの項目を取り出す(文字は台帳のまま、数値でないものは null)", () => {
    const c = plRowColumns(
      row({ 5: " 入荷待ち ", 6: "PL", 15: "子バリエーション", 27: "O", 28: "O", 50: "450", 53: 1.25, 56: "-", 63: 83, 70: "LED", 72: 2700, 78: "○", 132: "部材" })
    );
    expect(c).toMatchObject({
      arrivalText: " 入荷待ち ",
      itemType: "PL",
      rowKind: "子バリエーション",
      listPriceExTax: null,
      listPriceInTax: null,
      isOpenPrice: true,
      widthMm: 450,
      weightKg: 1.25,
      cordLengthMm: null,
      raValue: 83,
      initialBulbType: "LED",
      colorTempLow: 2700,
      colorTempHigh: null,
      stepSwitching: "○",
      opCategory: "部材",
    });
  });

  it("行ごとの画像は空の枠を持たない", () => {
    expect(plRowImages(row({ 99: "m1.jpg", 102: "i2.jpg", 116: "s1.jpg", 124: "f6.jpg" }))).toEqual([
      { imageType: "MAIN", sortNo: 1, fileName: "m1.jpg" },
      { imageType: "IMAGE", sortNo: 2, fileName: "i2.jpg" },
      { imageType: "SIZE", sortNo: 1, fileName: "s1.jpg" },
      { imageType: "FUNCTION", sortNo: 6, fileName: "f6.jpg" },
    ]);
  });
});
