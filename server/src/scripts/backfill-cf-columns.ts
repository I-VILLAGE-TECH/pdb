// 取込済みの CF 商品に、台帳の行(ledger_rows.cells)から新しいカラムの値を入れる(マイグレーション後に1回)。
// 以前 products.extra に持っていた値(ASIN 一覧など)はマイグレーション(extra_to_columns)で移している。
// 次の Excel 取込からは取込で入るので、このスクリプトは不要になる。何度実行しても同じ結果になる。
// 実行: npx tsx src/scripts/backfill-cf-columns.ts [--dry-run]
import { prisma } from "../lib/prisma.js";
import { cfRowColumns } from "../lib/excelExtract.js";

const dryRun = process.argv.includes("--dry-run");
const CF_SHEET = "シーリングファンデータ";

const rows = await prisma.ledgerRow.findMany({
  where: { sheet: CF_SHEET },
  select: { productId: true, cells: true, product: { select: { fanAttrs: { select: { id: true } } } } },
  orderBy: { id: "asc" },
});

let updated = 0;
const done = new Set<number>();
for (const r of rows) {
  if (done.has(r.productId)) continue;
  done.add(r.productId);
  const cells = JSON.parse(r.cells) as Parameters<typeof cfRowColumns>[0];
  const cols = cfRowColumns(cells);
  if (!dryRun) {
    await prisma.$transaction([
      prisma.product.update({ where: { id: r.productId }, data: cols.product }),
      ...(r.product.fanAttrs ? [prisma.productFanAttrs.update({ where: { id: r.product.fanAttrs.id }, data: cols.fanAttrs })] : []),
      prisma.productVariation.updateMany({ where: { productId: r.productId, variationNo: 1 }, data: { imageName: cols.variationImage } }),
    ]);
  }
  updated++;
}
console.log(`${dryRun ? "(dry-run) " : ""}CF 商品 ${updated} 件を埋めました`);
await prisma.$disconnect();
