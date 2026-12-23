import { describe, expect, it } from "vitest";
import { buildMallFile, findMallFileSpec, type ProductFull } from "../src/lib/mallCsv.js";
import { neCfCodes, neGenkaFromExTax } from "../src/lib/mall/nextengine.js";
import iconv from "iconv-lite";

// 行を作るのに使う項目だけの商品(業務側のサンプル 2026-12-17 の値)
type Variation = ProductFull["variations"][number];
function product(p: Partial<Omit<ProductFull, "variations">> & { variations: Array<Partial<Variation>> }): ProductFull {
  return p as unknown as ProductFull;
}
const ctx = {} as never;

describe("NE の商品コード・原価", () => {
  it("CF はバリエーションが 2 つ以上なら SKU、1 つなら v を付けない", () => {
    expect(neCfCodes(product({ productCode: "KIL004", variations: [{ skuCode: "KIL004v1" }, { skuCode: "KIL004v2" }] }))).toEqual(["KIL004v1", "KIL004v2"]);
    expect(neCfCodes(product({ productCode: "KIF049", variations: [{ skuCode: "KIF049v1" }] }))).toEqual(["KIF049"]);
  });
  it("原価(税込)は仕入値 × 1.1 の切り捨て", () => {
    expect(neGenkaFromExTax(225)).toBe("247"); // 247.5
    expect(neGenkaFromExTax(7739)).toBe("8512"); // 8512.9
    expect(neGenkaFromExTax(1800)).toBe("1980"); // 浮動小数だと 1980.0000000000002
    expect(neGenkaFromExTax(null)).toBe("");
  });
});

describe("NE 価格更新 CSV(サンプルと同じ形)", () => {
  it("PL: 行ごとの原価・定価・売価", async () => {
    const spec = findMallFileSpec("nextengine", "price_pl")!;
    const rows = await spec.generate(
      [product({ productCode: "OPKO-0070-WH", variations: [{ skuCode: "OPKO-0070-WH", cost: 225, listPriceInTax: 825, price: 743 }] })],
      ctx,
    );
    const text = iconv.decode(buildMallFile(spec, rows), "Shift_JIS");
    expect(text).toBe("syohin_code,genka_tnk,hyoji_tnk,baika_tnk\r\nOPKO-0070-WH,247,825,743\r\n");
  });
  it("CF 単品: ジャンル F・E・L・O だけ。定価が無ければ空", async () => {
    const spec = findMallFileSpec("nextengine", "price_cf_single")!;
    const rows = await spec.generate(
      [
        product({ productCode: "LAO003", genreCode: "O", costInTax: 1848, listPriceInTax: 3080, sellingPrice: 3080, variations: [{ skuCode: "LAO003v1" }] }),
        product({ productCode: "ABE003", genreCode: "E", costInTax: 20272, listPriceInTax: null, sellingPrice: 30172, variations: [{ skuCode: "ABE003v1" }] }),
        product({ productCode: "LAC030", genreCode: "C", costInTax: 51480, listPriceInTax: 85800, sellingPrice: 85800, variations: [{ skuCode: "LAC030v1" }] }),
      ],
      ctx,
    );
    expect(rows).toEqual([
      ["LAO003", "1848", "3080", "3080"],
      ["ABE003", "20272", "", "30172"],
    ]);
  });
  it("CF セット: ジャンル B・C だけ。商品名にも商品コード", async () => {
    const spec = findMallFileSpec("nextengine", "price_cf_set")!;
    const rows = await spec.generate(
      [
        product({ productCode: "LAC030", genreCode: "C", listPriceInTax: 85800, sellingPrice: 85800, variations: [{ skuCode: "LAC030v1" }] }),
        product({ productCode: "KJB008", genreCode: "B", listPriceInTax: 164560, sellingPrice: 81138, variations: [{ skuCode: "KJB008v1" }, { skuCode: "KJB008v2" }] }),
        product({ productCode: "LAO003", genreCode: "O", listPriceInTax: 3080, sellingPrice: 3080, variations: [{ skuCode: "LAO003v1" }] }),
      ],
      ctx,
    );
    expect(spec.header).toEqual(["set_syohin_code", "set_syohin_name", "set_baika_tnk", "hyoji_tnk"]);
    expect(rows).toEqual([
      ["LAC030", "LAC030", "85800", "85800"],
      ["KJB008v1", "KJB008v1", "81138", "164560"],
      ["KJB008v2", "KJB008v2", "81138", "164560"],
    ]);
  });
});
