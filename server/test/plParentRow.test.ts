// PL の親の行(代表のバリエーション)を直したときに、取込と同じ変換で商品の値を作り直す(plParentRow)
import { describe, expect, it } from "vitest";
import { plParentDerivedKeys, plParentIndex, plProductPatchFromParentRow, plRowKindError } from "../src/lib/plParentRow.js";

const row = (over: Record<string, unknown> = {}) => new Proxy(over, { get: (t, k) => (k in t ? t[k as string] : null) }) as never;

describe("plProductPatchFromParentRow", () => {
  it("直した項目から作られる値だけを返す", () => {
    const p = plProductPatchFromParentRow(row({ widthMm: 450.6 }), ["widthMm"], "KO-1", false);
    expect(p.product).toEqual({ widthMm: 451 }); // 取込と同じく商品の寸法は整数に丸める
    expect(p.lighting).toEqual({});
  });

  it("商品名はイメージ名、無ければ掲載用型番、無ければ型番(空白は台帳のまま)", () => {
    expect(plProductPatchFromParentRow(row({ rowName: "ペンダント " }), ["rowName"], "KO-1", false).product.name).toBe("ペンダント ");
    expect(plProductPatchFromParentRow(row({ rowDisplayModel: "AH1" }), ["rowDisplayModel"], "KO-1", false).product).toMatchObject({ name: "AH1", displayModelNumber: "AH1" });
    expect(plProductPatchFromParentRow(row({ rowName: " " }), ["rowName"], "KO-1", false).product.name).toBe("KO-1");
  });

  it("機能詳細1〜5は説明文にまとめる(空は除く)", () => {
    const p = plProductPatchFromParentRow(row({ functionDetail1: " 調光 ", functionDetail3: "防水" }), ["functionDetail1"], "KO-1", false);
    expect(p.product.descriptions).toEqual([
      { label: "機能詳細1", body: "調光" },
      { label: "機能詳細3", body: "防水" },
    ]);
    expect(plProductPatchFromParentRow(row({}), ["functionDetail2"], "KO-1", false).product.descriptions).toBeNull();
  });

  it("電球などは照明属性へ(段調光は○で有り、明るさは文字)", () => {
    const p = plProductPatchFromParentRow(row({ stepSwitching: "○", brightnessLm: 810, dimming: "調光", bulbKind2: "LED" }), ["stepSwitching", "brightnessLm", "dimming", "bulbKind2"], "KO-1", false);
    expect(p.lighting).toEqual({ stepSwitching: true, brightnessLm: "810", dimmingMethod: "調光", bulbKind: "LED" });
  });

  it("カテゴリ(カラー)は本シートだけ商品の値にする。タグのカラーは両方", () => {
    expect(plProductPatchFromParentRow(row({ colorCategory: "白" }), ["colorCategory"], "KO-1", false)).toMatchObject({ product: { colorCategory: "白" }, tags: { color: "白" } });
    const other = plProductPatchFromParentRow(row({ colorCategory: "部材" }), ["colorCategory"], "OP-1", true);
    expect(other.product).not.toHaveProperty("colorCategory");
    expect(other.tags).toEqual({ color: "部材" });
  });

  it("商品種別から区分を作る", () => {
    expect(plProductPatchFromParentRow(row({ itemType: "CL" }), ["itemType"], "KO-1", false).product.category).toBe("CEILING_LIGHT");
    expect(plProductPatchFromParentRow(row({ itemType: "OP" }), ["itemType"], "KO-1", false).product.category).toBe("OTHER");
  });

  it("親の行から作る項目の一覧", () => {
    const k = plParentDerivedKeys();
    expect(k.product).toEqual(expect.arrayContaining(["name", "widthMm", "listPriceExTax", "descriptions", "colorCategory"]));
    expect(k.lighting).toEqual(expect.arrayContaining(["bulbBase", "dimmingMethod", "cordStorage"]));
  });
});

describe("plParentIndex / plRowKindError(親の行の決め方。現行マクロと同じ)", () => {
  it("親バリエーションの最後の行、無ければ最初の単品の行", () => {
    expect(plParentIndex(["子バリエーション", "親バリエーション", "子バリエーション"])).toBe(1);
    expect(plParentIndex(["親バリエーション", "親バリエーション"])).toBe(1);
    expect(plParentIndex(["単品"])).toBe(0);
    expect(plParentIndex(["子バリエーション", null])).toBe(null);
  });
  it("○の子バリエーションの行があるのに親バリエーションの行が無ければ止める", () => {
    expect(plRowKindError([{ kind: "単品", listed: true }, { kind: "子バリエーション", listed: true }])).toMatch(/親バリエーションがありません/);
    expect(plRowKindError([{ kind: "親バリエーション", listed: true }, { kind: "子バリエーション", listed: true }])).toBe(null);
  });
  it("○でない行だけなら止めない。○の行の製品識別が空なら止める", () => {
    expect(plRowKindError([{ kind: "単品", listed: true }, { kind: "子バリエーション", listed: false }])).toBe(null);
    expect(plRowKindError([{ kind: null, listed: true }])).toMatch(/製品識別が入力されていない/);
    expect(plRowKindError([{ kind: null, listed: false }])).toBe(null);
  });
});
