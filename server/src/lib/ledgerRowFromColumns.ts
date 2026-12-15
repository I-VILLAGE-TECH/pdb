// 楽天・Yahoo PL の出力(GAS の移植)が読む「台帳の行」を、商品の通常のカラムから組み立てる。
// 出力処理は台帳の列番号で値を読むので、ここで列番号の位置に値を置く(取込 excelExtract.ts の逆)。
// 取込時の台帳セルの写し(ledger_rows.cells)は履歴として残すが、出力には使わない。
// 列番号は台帳の実際の位置(0始まり)。CF は 110 列目(ダクトレール取り付け)を含む位置で置き、楽天の並びへの変換は呼ぶ側で行う。
import type { Prisma } from "@prisma/client";
import { PL_ROW_IMAGE_COLS } from "./plRowColumns.js";
import { cfColumnValues } from "./cfColumnValues.js";

export const cfLedgerInclude = {
  maker: true,
  fanAttrs: true,
  variations: { orderBy: { variationNo: "asc" } },
  images: true,
  setComponents: { orderBy: { id: "asc" } },
} satisfies Prisma.ProductInclude;
export type CfLedgerProduct = Prisma.ProductGetPayload<{ include: typeof cfLedgerInclude }>;

type Extra = Record<string, unknown>;
const ROW_LENGTH = 170;

// 空欄は ""(GAS の getValues と同じ)
const v = (x: unknown): unknown => (x == null ? "" : x);
const num = (x: Prisma.Decimal | number | null | undefined): unknown => (x == null ? "" : Number(x));

const CF_SET_ROLE_COLS: Array<[string, number]> = [
  ["FAN", 22],
  ["LIGHT", 23],
  ["PIPE", 24],
  ["FLANGE", 25],
  ["REMOTE", 26],
  ["BLADE", 27],
  ["OPTION", 28],
];

/** CF の台帳の行(シーリングファンデータの1行) */
export function cfLedgerRow(p: CfLedgerProduct): { listed: boolean; cells: unknown[] } {
  const x = cfColumnValues(p) as Extra;
  const f = p.fanAttrs;
  const row: unknown[] = Array.from({ length: ROW_LENGTH }, () => "");
  const listed = p.variations[0]?.listed ?? false;
  row[0] = listed ? "○" : "";
  row[1] = v(p.priority);
  row[2] = v(p.statusNote);
  row[6] = v(p.arrivalText);
  row[9] = v(p.identNo);
  row[10] = v(f?.mountType);
  row[11] = v(p.maker?.makerCode);
  row[15] = p.productCode;
  row[16] = v(p.makerDisplayName);
  row[17] = v(p.nameId);
  row[19] = v(p.summary);
  row[21] = v(p.modelNumber);
  for (const [role, col] of CF_SET_ROLE_COLS) row[col] = v(p.setComponents.find((c) => c.role === role)?.componentModel);
  const models = (x.cfVariationModels as Array<string | null> | undefined) ?? [];
  for (let i = 0; i < 3; i++) row[29 + i] = v(models[i]);
  row[32] = num(p.widthMm);
  row[33] = num(p.heightMm);
  row[34] = num(p.height2Mm);
  row[35] = num(f?.heightToBladeMm);
  row[36] = num(p.weightKg);
  row[38] = p.priceControlled ? "○" : "";
  row[40] = v(x.listPriceRaw);
  row[46] = num(p.sellingPrice);
  row[55] = v(f?.motorType);
  row[57] = v(x.windSpeedCell);
  row[58] = v(x.windVolumeCell);
  row[59] = num(f?.rotationSpeed);
  row[61] = v(x.pipeLengthCell);
  row[63] = num(f?.lightCount);
  row[64] = v(f?.lightKind);
  row[66] = v(f?.colorCategory);
  row[67] = v(p.bodyColor);
  row[68] = v(f?.bladeColor1);
  row[69] = v(f?.bladeColor2);
  row[70] = v(x.rhythmRaw);
  row[71] = v(f?.dimming);
  row[72] = v(x.remoteRaw);
  row[75] = v(x.wattRaw);
  row[76] = v(x.lumenRaw);
  row[78] = v(x.tatamiToRaw);
  row[79] = v(x.angledRaw);
  row[80] = v(p.warranty);
  row[82] = v(p.countryOfOrigin);
  row[83] = num(p.goodDesignYear);
  row[86] = v(p.detail);
  row[93] = v(x.variationAxisRaw);
  const opts = (x.variationOptsRaw as Array<string | null> | undefined) ?? [];
  for (let i = 0; i < 3; i++) row[94 + i] = v(opts[i]);
  const notes = (f?.installNotes ?? {}) as Record<string, string | null>;
  row[105] = v(notes.rosette);
  row[106] = v(notes.partialElectric);
  row[107] = v(notes.rosette2);
  row[108] = v(notes.boltFixing);
  row[109] = v(notes.other);
  row[110] = v(notes.ductRail);
  const imgs = (x.cfImageCells as Array<string | null> | undefined) ?? [];
  for (let i = 0; i < 24; i++) row[112 + i] = v(imgs[i]);
  return { listed, cells: row };
}

export const plLedgerInclude = {
  maker: true,
  variations: { orderBy: { variationNo: "asc" }, include: { images: true } },
} satisfies Prisma.ProductInclude;
export type PlLedgerProduct = Prisma.ProductGetPayload<{ include: typeof plLedgerInclude }>;

/** PL の台帳の行(ペンダントライト一覧。バリエーション1件=1行。枝番の順) */
export function plLedgerRows(p: PlLedgerProduct): Array<{ skuCode: string; listed: boolean; cells: unknown[] }> {
  return p.variations.map((r) => {
    const row: unknown[] = Array.from({ length: ROW_LENGTH }, () => "");
    row[0] = r.listed ? "○" : "";
    row[3] = r.backorder ? "○" : "";
    row[4] = r.eosFlag ? "○" : "";
    row[5] = v(r.arrivalText);
    row[6] = v(r.itemType);
    row[7] = v(p.maker?.makerCode);
    row[14] = v(r.rowInstallType);
    row[18] = r.skuCode;
    row[20] = v(p.maker?.nameJp);
    row[21] = v(p.maker?.nameEn);
    row[22] = v(r.mainGroup);
    row[23] = v(r.rowDisplayModel);
    row[24] = v(r.modelNumber);
    row[28] = r.isOpenPrice ? "O" : v(r.listPriceInTax);
    row[48] = v(r.price);
    row[50] = v(r.widthMm);
    row[51] = v(r.depthMm);
    row[52] = v(r.heightMm);
    row[54] = v(r.totalHeightMinMm);
    row[55] = v(r.totalHeightMaxMm);
    row[62] = v(r.bulbBase);
    row[74] = v(r.bulbKind2);
    row[75] = v(r.bulbType);
    row[76] = v(r.bulbColor);
    row[77] = v(r.dimming);
    row[82] = v(r.rowName);
    row[85] = v(r.colorCategory);
    row[92] = v(r.comment);
    row[94] = v(r.functionDetail1);
    row[95] = v(r.functionDetail2);
    row[96] = v(r.functionDetail3);
    row[97] = v(r.functionDetail4);
    row[98] = v(r.functionDetail5);
    for (const [start, imageType, count] of PL_ROW_IMAGE_COLS) {
      for (let i = 0; i < count; i++) row[start + i] = v(r.images.find((img) => img.imageType === imageType && img.sortNo === i + 1)?.fileName);
    }
    return { skuCode: r.skuCode, listed: r.listed, cells: row };
  });
}
