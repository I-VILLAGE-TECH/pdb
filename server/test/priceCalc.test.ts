import { describe, expect, it } from "vitest";
import { calcCf, calcPlRow, excelRound, parseCfPriceFormulas, parsePlPriceFormulas } from "../src/lib/priceCalc.js";

describe("excelRound", () => {
  it("0.5 は 0 から遠い方へ丸める", () => {
    expect(excelRound(2.5)).toBe(3);
    expect(excelRound(-2.5)).toBe(-3);
    expect(excelRound(1.005, 2)).toBe(1.01); // 浮動小数では 1.00499… になる
  });
});

describe("parseCfPriceFormulas(台帳の式の読み取り)", () => {
  const ao = "ROUND(AN5+(AN5*$AO$1),0)";
  it("値引き販売: 率・加算額(+450 込み)", () => {
    expect(parseCfPriceFormulas({ ao, ar: "ROUND((AN409*0.36),0)", at: "ROUND((AN409*0.47)+3000+450,0)", av: "ROUND(AU409/9*10,0)" })).toEqual({
      priceMode: "DISCOUNT", costRate: 0.36, sellingRate: 0.47, priceAddon: 3450, processingFee: null, channelPriceMode: "DIVIDE",
    });
  });
  it("加工費: 仕入は (AN-5000)*率、販売は足し戻す", () => {
    expect(parseCfPriceFormulas({ ao, ar: "ROUND(((AN570-5000)*0.36),0)", at: "ROUND(((AN570-5000)*0.47)+4000+450+5000,0)", av: "AU570" })).toEqual({
      priceMode: "DISCOUNT", costRate: 0.36, sellingRate: 0.47, priceAddon: 4450, processingFee: 5000, channelPriceMode: "SAME",
    });
  });
  it("定価販売(=AN)・部品の合計は手入力", () => {
    expect(parseCfPriceFormulas({ ao, ar: "ROUND((AN2459*0.55),0)", at: "AN2459", av: "AU2459" }).priceMode).toBe("LIST");
    const set = parseCfPriceFormulas({ ao, ar: "AR23+AR47", at: "AT23+AT47", av: "AV23+AV47" });
    expect(set).toMatchObject({ priceMode: "MANUAL", costRate: null, channelPriceMode: null });
  });
  it("定価(税込)を手で入れている商品は手入力。Amazon の決め方は読む", () => {
    expect(parseCfPriceFormulas({ ao: undefined, ar: "ROUND((AN5*0.36),0)", at: "ROUND((AN5*0.47)+3000,0)", av: "ROUND(AU5/9*10,0)" })).toMatchObject({ priceMode: "MANUAL", channelPriceMode: "DIVIDE" });
  });
});

describe("parsePlPriceFormulas", () => {
  const ac = "ROUND(AB4+(AB4*$AC$3),0)";
  const aw = "AD4+(BI4*AJ4)+AP4+AV4";
  it("値引き販売・定価販売・率だけの販売", () => {
    expect(parsePlPriceFormulas({ ac, aa: "ROUND($AB4*0.36,0)", ad: "ROUND(($AB4*0.47+3000)*($AC$3+1),0)", aw }, "OL123")).toEqual({
      priceMode: "DISCOUNT", costRate: 0.36, sellingRate: 0.47, priceAddon: 3000,
    });
    expect(parsePlPriceFormulas({ ac, aa: "ROUND($AB4*0.58,0)", ad: "AC4", aw }, null)).toMatchObject({ priceMode: "LIST", costRate: 0.58 });
    expect(parsePlPriceFormulas({ ac, ad: "ROUND(($AB5505*0.95)*($AC$3+1),0)", aw }, null)).toMatchObject({ priceMode: "DISCOUNT", sellingRate: 0.95, priceAddon: 0 });
  });
  it("ダイコーの型番の頭で率を分ける式は、型番で評価する", () => {
    const aa = 'IFS(LEFT($Y3223,2)="DP",ROUND($AB3223*0.38,0),LEFT($Y3223,2)="LZ",ROUND($AB3223*0.45,0),TRUE,ROUND($AB3223*0.37,0))';
    expect(parsePlPriceFormulas({ ac, aa }, "DPN-1").costRate).toBe(0.38);
    expect(parsePlPriceFormulas({ ac, aa }, "LZP-1").costRate).toBe(0.45);
    expect(parsePlPriceFormulas({ ac, aa }, "DXL-1").costRate).toBe(0.37);
  });
  it("定価(税込)を手で入れている行は手入力", () => {
    expect(parsePlPriceFormulas({ ac: undefined, ad: "AC4", aw }, null).priceMode).toBe("MANUAL");
  });
  it("合計の式が違う行・仕入値からの式は手入力", () => {
    expect(parsePlPriceFormulas({ ac, ad: "ROUND(($AB4*0.47+3000)*($AC$3+1),0)", aw: "AD2173+(BJ2173*AJ2173)+AP2173+AV2173" }, null).priceMode).toBe("MANUAL");
    expect(parsePlPriceFormulas({ ac, ad: "ROUND((($AA5319*1.1)/0.85+3000)*($AC$3+1),0)", aw }, null).priceMode).toBe("MANUAL");
  });
});

describe("calcCf", () => {
  const base = { listPriceExTax: 100000, costRate: 0.36, sellingRate: 0.47, priceAddon: 3450, processingFee: null, channelPriceMode: "DIVIDE" as const };
  it("値引き販売", () => {
    expect(calcCf({ ...base, priceMode: "DISCOUNT" })).toEqual({
      listPriceInTax: 110000, cost: 36000, costInTax: 39600, sellingPriceExTax: 50450, sellingPrice: 55495, totalPrice: 55495,
      amazonPrice: 61661, denaPrice: 59672,
    });
  });
  it("加工費は仕入では引くだけ、販売では足し戻す", () => {
    const r = calcCf({ ...base, priceMode: "DISCOUNT", processingFee: 5000, priceAddon: 1000 });
    expect(r.cost).toBe(34200); // (100000-5000)*0.36
    expect(r.sellingPriceExTax).toBe(50650); // (100000-5000)*0.47+1000+5000
  });
  it("定価販売・手入力", () => {
    expect(calcCf({ ...base, priceMode: "LIST", channelPriceMode: "SAME" })).toMatchObject({ sellingPriceExTax: 100000, sellingPrice: 110000, amazonPrice: 110000 });
    expect(calcCf({ ...base, priceMode: "MANUAL" })).toEqual({}); // 販売価格が無いので Amazon も計算しない
    expect(calcCf({ ...base, priceMode: null })).toEqual({});
  });
  it("手入力の商品でも、Amazon・DeNA は手で入れた販売価格から計算する", () => {
    expect(calcCf({ ...base, priceMode: "MANUAL", sellingPrice: 55495 })).toEqual({ amazonPrice: 61661, denaPrice: 59672 });
    expect(calcCf({ ...base, priceMode: "MANUAL", sellingPrice: 55495, channelPriceMode: null })).toEqual({});
  });
  it("仕入率が空なら仕入値は計算しない", () => {
    const r = calcCf({ ...base, priceMode: "DISCOUNT", costRate: null });
    expect(r.cost).toBeUndefined();
    expect(r.sellingPrice).toBe(55495);
  });
});

describe("calcPlRow", () => {
  const base = { listPriceExTax: 20000, costRate: 0.36, sellingRate: 0.47, priceAddon: 3000, bulbPrice: null, bulbCount: null, option1Price: null, option2Price: null };
  it("値引き販売: 税込にしてから丸める", () => {
    expect(calcPlRow({ ...base, priceMode: "DISCOUNT" })).toEqual({ listPriceInTax: 22000, cost: 7200, sellingPrice: 13640, price: 13640 });
  });
  it("合計販売価格は電球(数ぶん)・オプションの税込を足す", () => {
    const r = calcPlRow({ ...base, priceMode: "DISCOUNT", bulbPrice: 1000, bulbCount: 3, option1Price: 500 });
    expect(r.price).toBe(13640 + 3 * 1100 + 550);
  });
  it("定価販売は定価(税込)", () => {
    expect(calcPlRow({ ...base, priceMode: "LIST" })).toMatchObject({ sellingPrice: 22000, price: 22000 });
  });
});
