// 取込済みの台帳の行(ledger_rows.cells)から、PL のバリエーションの行ごとの項目・画像を埋める(マイグレーション後に1回)。
// 商品単位の値(その他別管理一覧FS の商品か・Optionモード・テンプレート行の ID)は以前の取込の products.extra から移し、
// 出力が通常のカラムから読むようになった extra の写しのキーは消す。
// 次の Excel 取込からは取込で入るので、このスクリプトは不要になる。何度実行しても同じ結果になる。
// 実行: npx tsx src/scripts/backfill-variation-columns.ts [--dry-run]
import type { Prisma } from "@prisma/client";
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

// 商品単位の値。写しのキー(specRows)が残っている商品だけ(2回目以降は何もしない)
const MIGRATED_EXTRA_KEYS = ["itemType", "sheet", "sheetMode", "opCategory", "sizeText", "specRows", "plRowImages", "plTemplateRelKey"];
const products = await prisma.$queryRaw<Array<{ id: number; extra: Record<string, unknown> }>>`
  select id, extra from products where extra ? 'specRows'`;
for (const p of products) {
  const extra = { ...p.extra };
  const data = {
    otherSheet: extra.sheet === "other",
    optionMode: extra.sheetMode === "Optionモード",
    templateRelKey: typeof extra.plTemplateRelKey === "string" ? extra.plTemplateRelKey : null,
  };
  for (const k of MIGRATED_EXTRA_KEYS) delete extra[k];
  if (!dryRun) await prisma.product.update({ where: { id: p.id }, data: { ...data, extra: extra as Prisma.InputJsonValue } });
}
console.log(`${dryRun ? "(dry-run) " : ""}PL 商品 ${products.length} 件の商品単位の値を移しました`);
if (missing.length) console.log(missing.slice(0, 20).join("\n"));
await prisma.$disconnect();
