import { describe, expect, it } from "vitest";
import { cfMakerNotation, cfMakerNotationOrNull } from "../src/lib/cfMakerNames.js";
import { cfMaker } from "../src/lib/fsCfGoods.js";
import { ExportDataError, type ProductFull } from "../src/lib/mallCsv.js";

// CF 用の表記が未登録のメーカーの商品は出力を止める(#48続き 12/15 回答 A。現行 VBA の Setメーカー名 の Stop と同じ)
const odelic = { makerCode: "O", nameJp: "オーデリック", nameEn: "ODELIC", cfNotations: { "2": "ODELIC(オーデリック)", "3": "" } };
const noNotations = { makerCode: "G", nameJp: "グローバルフォルムコンクリート", nameEn: null, cfNotations: null };
const ee = { makerCode: "EE", nameJp: "シンワ測定", nameEn: null, cfNotations: null };

function product(p: Partial<ProductFull>): ProductFull {
  return { productCode: "TEST001", variations: [], images: [], setComponents: [], ...p } as unknown as ProductFull;
}

describe("CF のメーカー表記", () => {
  it("登録済みのメーカーは表記を返す。空欄の区分は空文字(マスタ管理の画面の説明どおり)", () => {
    expect(cfMakerNotationOrNull(odelic, 1)).toBe("オーデリック");
    expect(cfMakerNotationOrNull(odelic, 6)).toBe("ODELIC");
    expect(cfMakerNotationOrNull(odelic, 2)).toBe("ODELIC(オーデリック)");
    expect(cfMakerNotationOrNull(odelic, 3)).toBe("");
    expect(cfMakerNotationOrNull(odelic, 5)).toBe("");
  });
  it("CF 用の表記が無いメーカー・メーカーなしは null(止めない用途の cfMakerNotation は空文字)", () => {
    expect(cfMakerNotationOrNull(noNotations, 1)).toBeNull();
    expect(cfMakerNotationOrNull(noNotations, 6)).toBeNull();
    expect(cfMakerNotationOrNull(null, 1)).toBeNull();
    expect(cfMakerNotation(noNotations, 2)).toBe("");
  });
  it("EE は区分 2・8・16 でシートのメーカー列を使う(表記が無くても止めない)", () => {
    expect(cfMakerNotationOrNull(ee, 2, "シンワ")).toBe("シンワ");
    expect(cfMakerNotationOrNull(ee, 16, "シンワ")).toBe("シンワ,");
    expect(cfMakerNotationOrNull(ee, 5, "シンワ")).toBeNull();
  });
  it("出力では未登録なら ExportDataError(400)で止め、商品コードとメーカーを示す", () => {
    expect(cfMaker(product({ maker: odelic } as never), 2)).toBe("ODELIC(オーデリック)");
    const run = () => cfMaker(product({ maker: noNotations } as never), 2);
    expect(run).toThrow(ExportDataError);
    try {
      run();
    } catch (e) {
      expect((e as ExportDataError).status).toBe(400);
      expect((e as ExportDataError).errors).toEqual([
        "TEST001: メーカー「G グローバルフォルムコンクリート」のシーリングファン(CF)用の表記がメーカーマスタに登録されていません",
      ]);
    }
    expect(() => cfMaker(product({ maker: null } as never), 1)).toThrow("メーカーが入っていません");
  });
});
