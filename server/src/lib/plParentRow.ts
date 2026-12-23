// PL は台帳(ペンダントライト一覧)の1行=バリエーション1件。商品の値の多くは、取込で親の行(代表のバリエーション)のセルから作る。
// 画面で親の行を直したときも、取込(excelExtract.ts の extractPl)と同じ変換で商品の値を作り直し、DB を台帳の行と1対1に保つ。
// 直した項目から作られる商品の値だけを作り直す(直していない項目は今の値のまま)。
import type { Prisma, ProductVariation } from "@prisma/client";

type Row = Pick<
  ProductVariation,
  | "rowName" | "rowDisplayModel" | "modelNumber" | "mainGroup" | "janCode" | "arrivalText" | "itemType"
  | "listPriceExTax" | "listPriceInTax" | "widthMm" | "depthMm" | "heightMm" | "weightKg" | "totalHeightMinMm" | "totalHeightMaxMm"
  | "colorCategory" | "comment" | "detail" | "functionDetail1" | "functionDetail2" | "functionDetail3" | "functionDetail4" | "functionDetail5"
  | "bulbKind2" | "bulbType" | "initialBulbType" | "bulbColor" | "bulbBase" | "mainBulbCount" | "bulbReplacement" | "brightnessLm"
  | "colorTempLow" | "colorTempHigh" | "raValue" | "dimming" | "stepSwitching" | "installEdw" | "rowInstallType" | "inclinedCeiling"
  | "cordLengthMm" | "shape" | "warrantyFlag" | "cost" | "sellingPrice" | "price"
>;

// 取込と同じ文字・数値の変換(excelExtract.ts の s / rawS / numInt / flag)
const s = (v: unknown): string | null => {
  if (v == null) return null;
  const t = String(v).trim();
  return t || null;
};
const rawS = (v: unknown): string | null => (v == null || !String(v).trim() ? null : String(v));
const numInt = (v: number | null): number | null => (v == null ? null : Math.round(v));
const flag = (v: unknown): boolean => ["○", "◎", "Y", "y", "True", "TRUE", "あり"].includes(s(v) ?? "");

const CATEGORY: Record<string, string> = { PL: "PENDANT_LIGHT", CL: "CEILING_LIGHT", CF: "CEILING_FAN" };

type Patch = { product: Record<string, unknown>; lighting: Record<string, unknown>; tags: Record<string, unknown> };
type Rule = { from: Array<keyof Row>; apply: (r: Row, out: Patch, productCode: string) => void };

// 商品の値 ← 親の行の項目(台帳の列)
const RULES: Rule[] = [
  { from: ["rowName", "rowDisplayModel"], apply: (r, o, code) => (o.product.name = rawS(r.rowName) ?? rawS(r.rowDisplayModel) ?? code) }, // CE / X
  { from: ["rowDisplayModel"], apply: (r, o) => (o.product.displayModelNumber = rawS(r.rowDisplayModel)) }, // X 掲載用型番
  { from: ["modelNumber"], apply: (r, o) => (o.product.modelNumber = rawS(r.modelNumber)) }, // Y メーカー型番
  { from: ["mainGroup"], apply: (r, o) => (o.product.summary = s(r.mainGroup)) }, // W
  { from: ["janCode"], apply: (r, o) => (o.product.janCode = s(r.janCode)) }, // CN
  { from: ["arrivalText"], apply: (r, o) => (o.product.statusNote = s(r.arrivalText)) }, // F 入荷待ち文言
  { from: ["itemType"], apply: (r, o) => (o.product.category = CATEGORY[s(r.itemType) ?? "PL"] ?? "OTHER") }, // G 商品種別
  { from: ["listPriceExTax"], apply: (r, o) => (o.product.listPriceExTax = numInt(r.listPriceExTax)) }, // AB
  { from: ["listPriceInTax"], apply: (r, o) => (o.product.listPriceInTax = numInt(r.listPriceInTax)) }, // AC
  { from: ["cost"], apply: (r, o) => (o.product.cost = r.cost) }, // AA 仕入値(税抜)
  { from: ["sellingPrice"], apply: (r, o) => (o.product.sellingPrice = r.sellingPrice) }, // AD 販売価格(税込)
  { from: ["price"], apply: (r, o) => (o.product.totalPrice = r.price) }, // AW 合計販売価格
  { from: ["widthMm"], apply: (r, o) => (o.product.widthMm = numInt(r.widthMm)) }, // AY
  { from: ["depthMm"], apply: (r, o) => (o.product.depthMm = numInt(r.depthMm)) }, // AZ
  { from: ["heightMm"], apply: (r, o) => (o.product.heightMm = numInt(r.heightMm)) }, // BA
  { from: ["weightKg"], apply: (r, o) => (o.product.weightKg = r.weightKg) }, // BB
  { from: ["totalHeightMinMm"], apply: (r, o) => (o.product.totalHeightMinMm = numInt(r.totalHeightMinMm)) }, // BC
  { from: ["totalHeightMaxMm"], apply: (r, o) => (o.product.totalHeightMaxMm = numInt(r.totalHeightMaxMm)) }, // BD
  { from: ["comment"], apply: (r, o) => (o.product.comment = rawS(r.comment)) }, // CO
  { from: ["detail"], apply: (r, o) => (o.product.detail = s(r.detail)) }, // CP
  { from: ["warrantyFlag"], apply: (r, o) => (o.product.warranty = s(r.warrantyFlag)) }, // DY 延長保証
  {
    // CQ〜CU 機能詳細1〜5
    from: ["functionDetail1", "functionDetail2", "functionDetail3", "functionDetail4", "functionDetail5"],
    apply: (r, o) => {
      const list = [r.functionDetail1, r.functionDetail2, r.functionDetail3, r.functionDetail4, r.functionDetail5]
        .map((body, i) => ({ label: `機能詳細${i + 1}`, body: s(body) }))
        .filter((d): d is { label: string; body: string } => d.body != null);
      o.product.descriptions = list.length > 0 ? list : null;
    },
  },
  { from: ["colorCategory"], apply: (r, o) => (o.tags.color = s(r.colorCategory)) }, // CH(本シート。商品の colorCategory は下で)
  { from: ["shape"], apply: (r, o) => (o.tags.shape = s(r.shape)) }, // CL
  { from: ["bulbKind2"], apply: (r, o) => (o.lighting.bulbKind = s(r.bulbKind2)) }, // BW
  { from: ["bulbType"], apply: (r, o) => (o.lighting.bulbType = s(r.bulbType)) }, // BX
  { from: ["initialBulbType"], apply: (r, o) => (o.lighting.initialBulbType = s(r.initialBulbType)) }, // BS
  { from: ["bulbColor"], apply: (r, o) => (o.lighting.bulbColor = s(r.bulbColor)) }, // BY
  { from: ["bulbBase"], apply: (r, o) => (o.lighting.bulbBase = s(r.bulbBase)) }, // BK
  { from: ["mainBulbCount"], apply: (r, o) => (o.lighting.mainBulbCount = r.mainBulbCount) }, // BI
  { from: ["bulbReplacement"], apply: (r, o) => (o.lighting.bulbReplacement = s(r.bulbReplacement)) }, // BH
  { from: ["brightnessLm"], apply: (r, o) => (o.lighting.brightnessLm = s(r.brightnessLm)) }, // BT
  { from: ["colorTempLow"], apply: (r, o) => (o.lighting.colorTempLow = numInt(r.colorTempLow)) }, // BU
  { from: ["colorTempHigh"], apply: (r, o) => (o.lighting.colorTempHigh = numInt(r.colorTempHigh)) }, // BV
  { from: ["raValue"], apply: (r, o) => (o.lighting.raValue = numInt(r.raValue)) }, // BL
  { from: ["dimming"], apply: (r, o) => (o.lighting.dimmingMethod = s(r.dimming)) }, // BZ
  { from: ["stepSwitching"], apply: (r, o) => (o.lighting.stepSwitching = flag(r.stepSwitching)) }, // CA
  { from: ["installEdw"], apply: (r, o) => (o.lighting.installationCode = s(r.installEdw)) }, // M
  { from: ["rowInstallType"], apply: (r, o) => (o.lighting.installationType = s(r.rowInstallType)) }, // O
  { from: ["inclinedCeiling"], apply: (r, o) => (o.lighting.inclinedCeiling = s(r.inclinedCeiling)) }, // BF
  { from: ["cordLengthMm"], apply: (r, o) => (o.lighting.cordStorage = s(r.cordLengthMm)) }, // BE
];

/**
 * 親の行で直した項目(changed)から、商品・照明属性に入れる値を作る。
 * otherSheet: その他別管理一覧FS の商品(CH 列はカテゴリ(カラー)ではないので商品の colorCategory は作らない)
 */
export function plProductPatchFromParentRow(row: Row, changed: Iterable<string>, productCode: string, otherSheet: boolean) {
  const keys = new Set(changed);
  const out: Patch = { product: {}, lighting: {}, tags: {} };
  for (const rule of RULES) if (rule.from.some((k) => keys.has(k))) rule.apply(row, out, productCode);
  if (keys.has("colorCategory") && !otherSheet) out.product.colorCategory = s(row.colorCategory);
  return out as { product: Prisma.ProductUncheckedUpdateInput & Record<string, unknown>; lighting: Record<string, unknown>; tags: Record<string, unknown> };
}

/** 親の行の画像(M01〜F06)から作る商品の画像(取込の PL_IMAGE_COLS と同じ種別・番号) */
export const PL_PARENT_IMAGE_TYPES = ["MAIN", "IMAGE", "SIZE", "FUNCTION"] as const;

/** 親の行から作る商品・照明属性の項目名(画面で PL の商品の値として直接は入れない項目) */
export function plParentDerivedKeys(): { product: string[]; lighting: string[] } {
  const row = new Proxy({}, { get: () => null }) as Row;
  const out = plProductPatchFromParentRow(row, RULES.flatMap((r) => r.from), "X", false);
  return { product: Object.keys(out.product), lighting: Object.keys(out.lighting) };
}

// ---------------- 親の行の決め方(取込・画面で共通) ----------------
// 現行マクロ(futureshopPublic.bas SetOneDataAddCheck_fs)と同じく製品識別［P］で決める。
//   親バリエーションの行があれば、その最後の行(マクロは見つかるたびに上書きする)。無ければ最初の単品の行
export function plParentIndex(kinds: Array<string | null>): number | null {
  const oya = kinds.lastIndexOf("親バリエーション");
  if (oya >= 0) return oya;
  const tan = kinds.indexOf("単品");
  return tan >= 0 ? tan : null;
}

/**
 * マクロが止まる行の組み合わせなら、その理由(止まらなければ null)。
 * マクロは登録フラグ○の行だけを見て、親・子バリエーションの行なら親バリエーションの行を探し、無ければ止まる。
 * 製品識別が空(単品・親・子のどれでもない)の○の行でも止まる
 */
export function plRowKindError(rows: Array<{ kind: string | null; listed: boolean }>): string | null {
  const listed = rows.filter((r) => r.listed);
  if (listed.some((r) => r.kind !== "単品" && r.kind !== "親バリエーション" && r.kind !== "子バリエーション")) {
    return "製品識別が入力されていない行があります（単品・親バリエーション・子バリエーション）";
  }
  if (listed.some((r) => r.kind !== "単品") && !rows.some((r) => r.kind === "親バリエーション")) {
    return "親バリエーションがありません（子バリエーションの行があるときは、1行を親バリエーションにしてください）";
  }
  return null;
}
