// 取込済みの CF 商品に、台帳の行(ledger_rows.cells)から新しいカラムの値を入れる(マイグレーション後に1回)。
// 以前の取込は出力用の値を products.extra に写しとして持っていた。出力は通常のカラムから作るので、写しのキーは消す。
// Amazon の ASIN 一覧(以前は各商品の extra.amazonAsin)は amazon_asins に入れる。
// 次の Excel 取込からは取込で入るので、このスクリプトは不要になる。何度実行しても同じ結果になる。
// 実行: npx tsx src/scripts/backfill-cf-columns.ts [--dry-run]
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { cfRowColumns } from "../lib/excelExtract.js";

const dryRun = process.argv.includes("--dry-run");
const CF_SHEET = "シーリングファンデータ";

// 出力が通常のカラムから読むようになった、以前の extra の写し
const MIGRATED_EXTRA_KEYS = [
  "priority", "amazonDeleteFlag", "yahooListPriceUrl", "cfVariationModels", "identNo", "arrivalText", "listPriceRaw",
  "moneyBack90", "makerCellName", "windVolumeRaw", "nameId", "janRaw", "productNameRaw", "widthRaw", "heightRaw",
  "weightRaw", "cfImageCells", "ductRailRaw", "exampleUrlRaw", "subIntro1Raw", "subIndividualCell", "windSpeedCell",
  "windVolumeCell", "pipeLengthCell", "rhythmRaw", "remoteRaw", "wattRaw", "lumenRaw", "tatamiToRaw", "angledRaw",
  "variationAxisRaw", "variationOptsRaw", "variationImageRaw", "fsMainImageCells", "amazonCells", "amazonAsin",
  "specCells",
];

type AsinCopy = { id: unknown; type: unknown; ch: unknown; dup?: boolean };
const asins = { IV: new Map<string, AsinCopy>(), SD: new Map<string, AsinCopy>() };
const text = (v: unknown) => (v == null || v === "" ? null : String(v));

const rows = await prisma.ledgerRow.findMany({
  where: { sheet: CF_SHEET },
  select: { productId: true, cells: true, product: { select: { extra: true, fanAttrs: { select: { id: true } } } } },
  orderBy: { id: "asc" },
});

let updated = 0;
const done = new Set<number>();
for (const r of rows) {
  if (done.has(r.productId)) continue;
  done.add(r.productId);
  const cells = JSON.parse(r.cells) as Parameters<typeof cfRowColumns>[0];
  const cols = cfRowColumns(cells);
  const extra = { ...((r.product.extra ?? {}) as Record<string, unknown>) };
  const copy = (extra.amazonAsin ?? {}) as Record<"iv" | "sd", Record<string, AsinCopy> | undefined>;
  for (const [sku, e] of Object.entries(copy.iv ?? {})) asins.IV.set(sku, e);
  for (const [sku, e] of Object.entries(copy.sd ?? {})) asins.SD.set(sku, e);
  for (const k of MIGRATED_EXTRA_KEYS) delete extra[k];
  if (!dryRun) {
    await prisma.$transaction([
      prisma.product.update({
        where: { id: r.productId },
        data: { ...cols.product, extra: extra as Prisma.InputJsonValue },
      }),
      ...(r.product.fanAttrs ? [prisma.productFanAttrs.update({ where: { id: r.product.fanAttrs.id }, data: cols.fanAttrs })] : []),
      prisma.productVariation.updateMany({ where: { productId: r.productId, variationNo: 1 }, data: { imageName: cols.variationImage } }),
    ]);
  }
  updated++;
}
// ASIN 一覧: 写しが残っていたとき(初回)だけ入れ替える。2回目以降は写しが消えているので何もしない
let asinCount = 0;
for (const account of ["IV", "SD"] as const) {
  const rows = [...asins[account]].map(([sku, e]) => ({
    account,
    sku,
    productIdValue: text(e.id),
    productIdType: text(e.type),
    fulfillmentChannel: text(e.ch),
    duplicated: !!e.dup,
  }));
  if (rows.length === 0) continue;
  asinCount += rows.length;
  if (!dryRun) {
    await prisma.$transaction([
      prisma.amazonAsin.deleteMany({ where: { account } }),
      prisma.amazonAsin.createMany({ data: rows }),
    ]);
  }
}
console.log(`${dryRun ? "(dry-run) " : ""}CF 商品 ${updated} 件を埋めました。ASIN ${asinCount} 件`);
await prisma.$disconnect();
