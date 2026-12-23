// DB の価格の自動計算の確認: 商品(CF)・行(PL)の率から計算し直した価格が、DB に入っている価格と一致するかを数える。
// 取込のあと(本番に反映したあとも)に実行する。DB は書き換えない。
// 使い方: npx tsx src/scripts/check-price-calc-db.ts
import { prisma } from "../lib/prisma.js";
import { calcCf, calcPlRow, type ChannelPriceMode, type PriceMode } from "../lib/priceCalc.js";

const isPlCode = (code: string) => /^[A-Z]+-\d/.test(code);

async function main() {
  const modes: Record<string, number> = {};
  const match: Record<string, number> = {};
  const diff: Record<string, string[]> = {};
  const tally = (key: string, ok: boolean, ex: string) => {
    if (ok) match[key] = (match[key] ?? 0) + 1;
    else (diff[key] ??= []).push(ex);
  };

  const amazon = await prisma.channel.findUnique({ where: { code: "amazon" }, select: { id: true } });
  const products = await prisma.product.findMany({
    where: { deletedAt: null },
    include: { variations: true, channelPrices: { where: { channelId: amazon?.id ?? -1 } } },
  });
  for (const p of products) {
    if (isPlCode(p.productCode)) {
      for (const v of p.variations) {
        modes[`PL ${v.priceMode ?? "未設定"}`] = (modes[`PL ${v.priceMode ?? "未設定"}`] ?? 0) + 1;
        const r = calcPlRow({
          priceMode: v.priceMode as PriceMode | null,
          listPriceExTax: v.listPriceExTax,
          costRate: v.costRate,
          sellingRate: v.sellingRate,
          priceAddon: v.priceAddon,
          bulbPrice: v.bulbPrice,
          bulbCount: v.mainBulbCount,
          option1Price: v.option1Price,
          option2Price: v.option2Price,
        });
        for (const [k, got] of Object.entries(r)) {
          const want = v[k as keyof typeof v];
          tally(`PL ${k}`, want === got, `${v.skuCode}: DB ${want} 計算 ${got}`);
        }
        // 親の行の価格は商品の値と同じ
        if (v.isRepresentative) {
          tally("PL 商品の仕入値 = 親の行", p.cost === v.cost, `${p.productCode}: 商品 ${p.cost} 行 ${v.cost}`);
          tally("PL 商品の販売価格 = 親の行", p.sellingPrice === v.sellingPrice, `${p.productCode}: 商品 ${p.sellingPrice} 行 ${v.sellingPrice}`);
          tally("PL 商品の合計 = 親の行", p.totalPrice === v.price, `${p.productCode}: 商品 ${p.totalPrice} 行 ${v.price}`);
        }
      }
    } else {
      modes[`CF ${p.priceMode ?? "未設定"}`] = (modes[`CF ${p.priceMode ?? "未設定"}`] ?? 0) + 1;
      const r = calcCf({
        priceMode: p.priceMode as PriceMode | null,
        listPriceExTax: p.listPriceExTax,
        costRate: p.costRate,
        sellingRate: p.sellingRate,
        priceAddon: p.priceAddon,
        processingFee: p.processingFee,
        channelPriceMode: p.channelPriceMode as ChannelPriceMode | null,
        sellingPrice: p.sellingPrice,
      });
      for (const [k, got] of Object.entries(r)) {
        // Amazon の 0 は価格の行を作らない(取り込みと同じ)
        const want = k === "amazonPrice" ? (p.channelPrices[0]?.price ?? 0) : p[k as keyof typeof p];
        tally(`CF ${k}`, want === got, `${p.productCode}: DB ${want} 計算 ${got}`);
      }
    }
  }
  console.log("価格の決め方:", modes);
  for (const key of new Set([...Object.keys(match), ...Object.keys(diff)])) {
    console.log(`${key}: 一致 ${match[key] ?? 0} / 違う ${diff[key]?.length ?? 0}`);
    for (const ex of (diff[key] ?? []).slice(0, 5)) console.log(`    ${ex}`);
  }
  await prisma.$disconnect();
  if (Object.keys(diff).length > 0) process.exitCode = 1;
}

main();
