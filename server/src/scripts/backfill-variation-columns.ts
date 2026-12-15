// 取込済みの台帳の行(ledger_rows.cells)から、PL のバリエーションの行ごとの項目・画像を埋める(マイグレーション後に1回)。
// 商品単位の値(その他別管理一覧FS の商品か・Optionモード・テンプレート行の ID)はマイグレーション(extra_to_columns)で移している。
// 次の Excel 取込からは取込で入るので、このスクリプトは不要になる。何度実行しても同じ結果になる。
// 実行: npx tsx src/scripts/backfill-variation-columns.ts [--dry-run]
import { prisma } from "../lib/prisma.js";
import { plRowColumns, plRowImages } from "../lib/plRowColumns.js";

const dryRun = process.argv.includes("--dry-run");
const PL_SHEETS = ["ペンダントライト一覧", "その他別管理一覧FS"];

const rows = await prisma.ledgerRow.findMany({
  where: { sheet: { in: PL_SHEETS }, skuCode: { not: null } },
  select: { skuCode: true, cells: true },
  orderBy: { id: "asc" },
});
const variations = new Map(
  (await prisma.productVariation.findMany({ where: { skuCode: { in: rows.map((r) => r.skuCode!) } }, select: { id: true, skuCode: true } })).map(
    (v) => [v.skuCode, v.id]
  )
);

let updated = 0;
let images = 0;
const missing: string[] = [];
const done = new Set<string>();
for (const r of rows) {
  const id = variations.get(r.skuCode!);
  if (!id) {
    missing.push(r.skuCode!);
    continue;
  }
  if (done.has(r.skuCode!)) continue; // 同じ行が二重に保存されている商品がある(内容は同じ)
  done.add(r.skuCode!);
  const cells = JSON.parse(r.cells) as unknown[];
  const imgs = plRowImages(cells);
  if (!dryRun) {
    await prisma.$transaction([
      prisma.productVariation.update({ where: { id }, data: plRowColumns(cells) }),
      prisma.productVariationImage.deleteMany({ where: { variationId: id } }),
      prisma.productVariationImage.createMany({ data: imgs.map((img) => ({ ...img, variationId: id })) }),
    ]);
  }
  updated++;
  images += imgs.length;
}
console.log(`${dryRun ? "(dry-run) " : ""}バリエーション ${updated} 件・画像 ${images} 件を埋めました。対応するバリエーションが無い行 ${missing.length} 件`);

if (missing.length) console.log(missing.slice(0, 20).join("\n"));
await prisma.$disconnect();
