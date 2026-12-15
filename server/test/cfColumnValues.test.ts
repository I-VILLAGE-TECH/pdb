// CF の出力が読む台帳の値を、商品のカラムから作る(cfColumnValues)
import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { cellOf, cfColumnValues, type CfColumnSource } from "../src/lib/cfColumnValues.js";

function fan(over: Partial<NonNullable<CfColumnSource["fanAttrs"]>> = {}): NonNullable<CfColumnSource["fanAttrs"]> {
  return {
    motorType: "DC",
    bladeCount: 4,
    rotationSpeed: null,
    windLevels: 6,
    heightToBladeMm: null,
    lightCount: 1,
    lightKind: "LED",
    colorCategory: null,
    bladeColor1: null,
    bladeColor2: null,
    dimming: null,
    tatamiFrom: 8,
    windSpeed: null,
    windVolume: null,
    windVolumeLabel: null,
    extensionPipe: null,
    rhythmMode: false,
    remoteType: null,
    wattEquivalent: null,
    brightnessLm: null,
    tatamiTo: 12.5,
    angledCeiling: null,
    installNotes: null,
    ...over,
  };
}

function product(over: Partial<CfColumnSource> = {}): CfColumnSource {
  return {
    name: "シーリングファン",
    registerFlag: "○",
    listPriceExTax: 30000,
    height2Mm: null,
    bodyColor: "ホワイト",
    setComponents: [],
    summary: "シーリングファン ",
    modelNumber: "WF001",
    combinationModel: null,
    janCode: "4900000000000",
    priority: null,
    identNo: null,
    arrivalText: null,
    nameId: null,
    makerDisplayName: "オーデリック",
    amazonDeleteFlag: null,
    yahooListPriceUrl: null,
    isOpenPrice: false,
    listPriceInTax: 33000,
    moneyBackDays: null,
    widthMm: 1320,
    heightMm: 380,
    weightKg: new Prisma.Decimal("7.2"),
    exampleUrl: null,
    detail: null,
    descriptions: null,
    videoHtmls: null,
    fanAttrs: fan(),
    variations: [{ variationNo: 1, axisName: null, optionValue: null, modelNumber: "WF001", additionalLeadTime: null, imageName: null }],
    images: [],
    ...over,
  };
}

describe("cellOf", () => {
  it("数値の文字列は数値に、それ以外は文字のまま、空は null", () => {
    expect(cellOf("1200")).toBe(1200);
    expect(cellOf("-1.5")).toBe(-1.5);
    expect(cellOf("1,200")).toBe("1,200");
    expect(cellOf("")).toBeNull();
    expect(cellOf(null)).toBeNull();
  });
});

describe("cfColumnValues", () => {
  it("取込で作った既定のバリエーション(商品の型番だけ)は、型番_バリエーション1〜3を空にする", () => {
    expect(cfColumnValues(product()).cfVariationModels).toEqual([null, null, null]);
  });

  it("バリエーションがあれば型番を順に出す", () => {
    const v = cfColumnValues(
      product({
        variations: [
          { variationNo: 2, axisName: "カラー", optionValue: "黒", modelNumber: "WF001-B", additionalLeadTime: null, imageName: null },
          { variationNo: 1, axisName: "カラー", optionValue: "白", modelNumber: "WF001-W", additionalLeadTime: null, imageName: "v.jpg" },
        ],
      })
    );
    expect(v.cfVariationModels).toEqual(["WF001-W", "WF001-B", null]);
    expect(v.variationAxisRaw).toBe("カラー");
    expect(v.variationOptsRaw).toEqual(["白", "黒", null]);
    expect(v.variationImageRaw).toBe("v.jpg");
  });

  it("定価: オープン価格は O、それ以外は税込の数字の文字", () => {
    expect(cfColumnValues(product()).listPriceRaw).toBe("33000");
    expect(cfColumnValues(product({ isOpenPrice: true })).listPriceRaw).toBe("O");
    expect(cfColumnValues(product({ listPriceInTax: null })).listPriceRaw).toBeNull();
  });

  it("返金保証: 0日=なし、90日=○", () => {
    expect(cfColumnValues(product({ moneyBackDays: 0 })).moneyBack90).toBe("なし");
    expect(cfColumnValues(product({ moneyBackDays: 90 })).moneyBack90).toBe("○");
    expect(cfColumnValues(product()).moneyBack90).toBeNull();
  });

  it("重量は Decimal を数値にする", () => {
    expect(cfColumnValues(product()).weightRaw).toBe(7.2);
  });

  it("風量: 文字(large1 など)があれば数値より優先する", () => {
    const n = cfColumnValues(product({ fanAttrs: fan({ windVolume: new Prisma.Decimal("150.5") }) }));
    expect(n.windVolumeCell).toBe(150.5);
    expect(n.windVolumeRaw).toBe("150.5");
    const l = cfColumnValues(product({ fanAttrs: fan({ windVolume: new Prisma.Decimal("150.5"), windVolumeLabel: "large1" }) }));
    expect(l.windVolumeCell).toBe("large1");
  });

  it("文字のカラムに入っている数値のセルは数値に戻す(延長パイプ・傾斜天井)", () => {
    const v = cfColumnValues(product({ fanAttrs: fan({ extensionPipe: "300", angledCeiling: "〇" }) }));
    expect(v.pipeLengthCell).toBe(300);
    expect(v.angledRaw).toBe("〇");
  });

  it("画像データ M1〜E1 の並び(5〜7番目は動画 HTML)", () => {
    const v = cfColumnValues(
      product({
        images: [
          { imageType: "MAIN", sortNo: 1, fileName: "m1.jpg" },
          { imageType: "IMAGE", sortNo: 10, fileName: "i10.jpg" },
          { imageType: "ACCESSORY", sortNo: 1, fileName: "a1.jpg" },
        ],
        videoHtmls: { fs: "<fs>", yahoo: null, rakuten: "<ra>" },
      })
    );
    const cells = v.cfImageCells as Array<string | null>;
    expect(cells).toHaveLength(24);
    expect(cells[0]).toBe("m1.jpg");
    expect(cells.slice(4, 7)).toEqual(["<fs>", null, "<ra>"]);
    expect(cells[16]).toBe("i10.jpg");
    expect(cells[23]).toBe("a1.jpg");
  });

  it("サブ紹介文_個別は説明文から取る", () => {
    const v = cfColumnValues(product({ descriptions: [{ label: "サブ紹介文2", body: "2" }, { label: "サブ紹介文_個別", body: "個別" }] }));
    expect(v.subIndividualCell).toBe("個別");
  });

  it("SPEC HTML のセル: 実シートの列番号をキーにし、空のセルは持たない", () => {
    const v = cfColumnValues(
      product({
        isOpenPrice: true,
        setComponents: [
          { role: "FAN", componentModel: "FAN-1" },
          { role: "REMOTE", componentModel: "RC-1" },
        ],
        images: [{ imageType: "ORIGINAL", sortNo: 1, fileName: "org.jpg" }],
      })
    );
    const spec = v.specCells as Record<string, unknown>;
    expect(spec).toMatchObject({ 1: "○", 17: "オーデリック", 19: "シーリングファン", 22: "WF001", 23: "FAN-1", 27: "RC-1", 33: 1320, 37: 7.2, 40: "O", 41: "O", 78: 8, 79: 12.5, 143: "org.jpg" });
    expect(spec).not.toHaveProperty("21"); // 組み合わせ型番なし
    expect(spec).not.toHaveProperty("24"); // LIGHT なし
  });

  it("同じ商品のオブジェクトは結果を使い回す", () => {
    const p = product();
    expect(cfColumnValues(p)).toBe(cfColumnValues(p));
  });
});
