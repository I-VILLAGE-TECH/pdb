// 型番の採番と、手で入れた型番の確認(業務回答 2026-12-17)
import { describe, expect, it } from "vitest";
import { manualCodeError, manualCodeKind, proposeCode, skuCodeOf, usedCodePrefix } from "../src/lib/productCode.js";

const PL_USED = ["OD-0010E-CL", "OD-0011E-CL", "OD-0020W-WH", "OD-0040E-BK"]; // 通番 003 は欠番
const OP_USED = ["OPDC-0010-CL", "OPDC-0011-CL", "OPDC-0020-BK"];
const CF_USED = ["OCB001", "OCF002", "OCL004"]; // 通番 003 は欠番

function err(code: string, used: string[], cfMaker?: string) {
  const kind = manualCodeKind(code, cfMaker);
  if (!kind) throw new Error(`${code} の形が分からない`);
  return manualCodeError(code, kind, used);
}

describe("その他別管理一覧FS の採番(OP+メーカー-通番+枝番-カラー)", () => {
  it("新しいシリーズは最大通番+1、枝番 0。SKU は型番のまま", () => {
    const p = proposeCode({ scheme: "PL", makerCode: "DC", mode: "NEW_SERIES", color: "wh", otherSheet: true }, OP_USED);
    expect(p.productCode).toBe("OPDC-0030-WH");
    expect(p.skuCode).toBe("OPDC-0030-WH");
    expect(p.fields).toEqual({ seqNo: 3, colorCode: "WH", otherSheet: true });
  });

  it("同じシリーズの別モデルは枝番+1、色違いは番号そのまま", () => {
    const m = proposeCode({ scheme: "PL", makerCode: "DC", mode: "NEW_MODEL", baseCode: "OPDC-0010-CL", color: "CL", otherSheet: true }, OP_USED);
    expect(m.productCode).toBe("OPDC-0012-CL");
    const v = proposeCode({ scheme: "PL", makerCode: "DC", mode: "VARIANT", baseCode: "OPDC-0020-BK", color: "WH", otherSheet: true }, OP_USED);
    expect(v.productCode).toBe("OPDC-0020-WH");
  });

  it("使用済みの型番は OP+メーカー で探す", () => {
    expect(usedCodePrefix({ scheme: "PL", makerCode: "dc", mode: "NEW_SERIES", color: "WH", otherSheet: true })).toBe("OPDC-");
  });

  it("SKU: OP の型番は1つ目が型番のまま、PL は V01、CF は v1", () => {
    expect(skuCodeOf("OPAW-0010-BK", 1)).toBe("OPAW-0010-BK");
    expect(skuCodeOf("OD-0010E-CL", 1)).toBe("OD-0010E-CLV01");
    expect(skuCodeOf("OCB039", 1)).toBe("OCB039v1");
  });
});

describe("CF の通番が 999 を超えるとき", () => {
  it("新しいシリーズ記号で登録するよう伝える", () => {
    expect(() => proposeCode({ scheme: "CF", makerCode: "O", series: "C", genre: "F" }, ["OCF999"])).toThrow(
      "新しいシリーズ記号で登録してください"
    );
  });
});

describe("手で入れた型番の確認", () => {
  it("PL: 規則どおりの型番は通す(新シリーズ・別モデル・色違い)", () => {
    expect(err("OD-0050E-WH", PL_USED)).toBeNull();
    expect(err("OD-0012E-CL", PL_USED)).toBeNull();
    expect(err("OD-0011W-WH", PL_USED)).toBeNull();
  });

  it("PL: 使用済み・通番の抜け・欠番の再利用・新シリーズの枝番 0 以外・枝番の抜けを止める", () => {
    expect(err("OD-0010E-CL", PL_USED)).toContain("すでに使われています");
    expect(err("OD-0060E-WH", PL_USED)).toContain("通番が飛んでいます");
    expect(err("OD-0030E-WH", PL_USED)).toContain("欠番");
    expect(err("OD-0051E-WH", PL_USED)).toContain("枝番は 0 から");
    expect(err("OD-0013E-CL", PL_USED)).toContain("枝番が飛んでいます");
  });

  it("PL: 取付方法の記号の誤りを止める", () => {
    expect(err("OD-0050X-WH", PL_USED)).toContain("取付方法");
  });

  it("OP も同じ規則で確かめる", () => {
    expect(err("OPDC-0030-WH", OP_USED)).toBeNull();
    expect(err("OPDC-0050-WH", OP_USED)).toContain("通番が飛んでいます");
  });

  it("CF: 最大+1 だけ通す(使用済み・抜け・欠番を止める)", () => {
    expect(err("OCB005", CF_USED, "O")).toBeNull();
    expect(err("OCE002", CF_USED, "O")).toContain("すでに使われています");
    expect(err("OCB007", CF_USED, "O")).toContain("飛んでいます");
    expect(err("OCB003", CF_USED, "O")).toContain("欠番");
  });

  it("台帳の形でない型番は形が分からない(管理者だけ登録できる)", () => {
    expect(manualCodeKind("ABC-123")).toBeNull();
    expect(manualCodeKind("OCB005")).toBeNull(); // CF はメーカーを選ばないと分からない
  });
});
