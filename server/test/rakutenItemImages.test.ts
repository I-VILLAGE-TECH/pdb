import { describe, expect, it } from "vitest";
import { rakutenItemImageName, rakutenMakerFolder } from "../src/lib/rakuten/rakutenItemImages.js";

describe("楽天の画像の新しい名前", () => {
  it("Yahoo と同じく {商品管理番号}.jpg・{商品管理番号}_1.jpg …", () => {
    expect(rakutenItemImageName("od-0150w-bzv01", 0, "jpg")).toBe("od-0150w-bzv01.jpg");
    expect(rakutenItemImageName("od-0150w-bzv01", 9, "jpg")).toBe("od-0150w-bzv01_9.jpg"); // ちょうど 20 バイト
    expect(rakutenItemImageName("kil004", 3, "gif")).toBe("kil004_3.gif");
  });
  it("拡張子込みで 20 バイトを超える名前だけ、ハイフンを抜く", () => {
    expect(rakutenItemImageName("od-2180e-whv01", 10, "jpg")).toBe("od2180ewhv01_10.jpg");
    expect(rakutenItemImageName("aw-01510e-whv01", 0, "jpg")).toBe("aw-01510e-whv01.jpg"); // 19 バイト
    expect(rakutenItemImageName("aw-01510e-whv01", 1, "jpg")).toBe("aw01510ewhv01_1.jpg");
  });
  it("使えない文字(全角など)があれば名前にしない", () => {
    expect(rakutenItemImageName("if-0720e-frv02", 0, "jpgｖ")).toBeNull();
    expect(rakutenItemImageName("od-0150w-bzv01", 0, "JPG")).toBeNull(); // 呼び出し側で小文字にする
  });
  it("楽天が自動で付ける名前と同じ形は使わない", () => {
    expect(rakutenItemImageName("img12345678", 0, "jpg")).toBeNull();
  });
});

describe("メーカー別のフォルダ", () => {
  it("PL は型番のハイフンの前、CF は ID の先頭 2 文字", () => {
    expect(rakutenMakerFolder("PL", "od-0150w-bzv01")).toBe("od");
    expect(rakutenMakerFolder("CF", "ocb018")).toBe("oc");
  });
});
