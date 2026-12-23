// 画面から価格を変えたときの確認(tools/csv-compare/edit-check.sh から呼ぶ)。
// 見本の商品の定価・率・価格の決め方を、画面と同じ API で変える。変える前と後の価格を edits.json に書き、
// 1. 変えたあとの DB の価格が、率から計算し直した値と同じか(lib/priceCalc.ts)
// 2. 価格が実際に変わったか
// を確かめる。出力(CSV・HTML)の違いは edit_diff.py が edits.json を使って確かめる。
// 実行: DATABASE_URL=<比較用 DB> RT_API=http://localhost:<port> RT_OUT=<結果のフォルダ> npx tsx test/roundtrip/edit-prices.ts
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "../../src/lib/prisma.js";
import { calcCf, calcPlRow, type ChannelPriceMode, type PriceMode } from "../../src/lib/priceCalc.js";

const API = process.env.RT_API ?? "http://localhost:18082";
const OUT = process.env.RT_OUT ?? ".";
const isPlCode = (c: string) => /^[A-Z]+-\d/.test(c);

let cookie = "";
async function login() {
  const user =
    (await prisma.user.findFirst({ where: { role: "ADMIN", active: true } })) ??
    (await prisma.user.create({ data: { email: "roundtrip@example.com", name: "roundtrip", role: "ADMIN", passwordHash: "-" } }));
  const id = randomBytes(32).toString("hex");
  await prisma.session.create({ data: { id, userId: user.id, expiresAt: new Date(Date.now() + 3600e3) } });
  cookie = `sid=${id}`;
}
async function api(method: string, url: string, body: unknown) {
  const res = await fetch(API + url, { method, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : undefined;
}

const include = { variations: { orderBy: { variationNo: "asc" as const } }, channelPrices: { include: { channel: true } } };
type P = Awaited<ReturnType<typeof load>>;
const load = (id: number) => prisma.product.findUniqueOrThrow({ where: { id }, include });

// 価格の項目(変える前後を比べる)
const CF_PRICE = ["listPriceInTax", "cost", "costInTax", "sellingPriceExTax", "sellingPrice", "totalPrice", "denaPrice"] as const;
const PL_ROW_PRICE = ["listPriceExTax", "listPriceInTax", "cost", "sellingPrice", "price"] as const;
const PL_PRODUCT_PRICE = ["listPriceExTax", "listPriceInTax", "cost", "sellingPrice", "totalPrice"] as const;

function prices(p: P): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  if (isPlCode(p.productCode)) {
    for (const k of PL_PRODUCT_PRICE) out[`product.${k}`] = (p[k] as number | null) ?? null;
    for (const v of p.variations) for (const k of PL_ROW_PRICE) out[`${v.skuCode}.${k}`] = (v[k] as number | null) ?? null;
  } else {
    out["product.listPriceExTax"] = p.listPriceExTax;
    for (const k of CF_PRICE) out[`product.${k}`] = (p[k] as number | null) ?? null;
    out["product.amazon"] = p.channelPrices.find((c) => c.channel.code === "amazon")?.price ?? null;
  }
  return out;
}

// 変えたあとの DB の価格が、率から計算し直した値と同じか
function calcErrors(p: P): string[] {
  const errs: string[] = [];
  if (isPlCode(p.productCode)) {
    for (const v of p.variations) {
      const r = calcPlRow({
        priceMode: v.priceMode as PriceMode | null, listPriceExTax: v.listPriceExTax, costRate: v.costRate, sellingRate: v.sellingRate, priceAddon: v.priceAddon,
        bulbPrice: v.bulbPrice, bulbCount: v.mainBulbCount, option1Price: v.option1Price, option2Price: v.option2Price,
      });
      for (const [k, want] of Object.entries(r)) if (v[k as keyof typeof v] !== want) errs.push(`${v.skuCode}.${k}: DB ${v[k as keyof typeof v]} 計算 ${want}`);
      if (v.isRepresentative) {
        if (p.cost !== v.cost) errs.push(`商品の仕入値 ${p.cost} ≠ 親の行 ${v.cost}`);
        if (p.sellingPrice !== v.sellingPrice) errs.push(`商品の販売価格 ${p.sellingPrice} ≠ 親の行 ${v.sellingPrice}`);
        if (p.totalPrice !== v.price) errs.push(`商品の合計 ${p.totalPrice} ≠ 親の行 ${v.price}`);
      }
    }
  } else {
    const r = calcCf({
      priceMode: p.priceMode as PriceMode | null, listPriceExTax: p.listPriceExTax, costRate: p.costRate, sellingRate: p.sellingRate, priceAddon: p.priceAddon,
      processingFee: p.processingFee, channelPriceMode: p.channelPriceMode as ChannelPriceMode | null, sellingPrice: p.sellingPrice,
    });
    const amazon = p.channelPrices.find((c) => c.channel.code === "amazon")?.price ?? 0; // 0 は行なし(取り込みと同じ)
    for (const [k, want] of Object.entries(r)) {
      const got = k === "amazonPrice" ? amazon : p[k as keyof typeof p];
      if (got !== want) errs.push(`${k}: DB ${got} 計算 ${want}`);
    }
  }
  return errs;
}

type Edit = { group: string; how: string; pick: (p: P) => boolean; apply: (p: P) => Promise<void> };
const addList = (n: number | null) => (n ?? 0) + 10000;
const EDITS: Edit[] = [
  { group: "CF 値引き販売・Amazon ÷0.9", how: "定価 +10000", pick: (p) => p.priceMode === "DISCOUNT" && p.channelPriceMode === "DIVIDE" && p.processingFee == null && p.costRate != null,
    apply: (p) => api("PUT", `/api/products/${p.id}`, { listPriceExTax: addList(p.listPriceExTax) }) },
  { group: "CF 値引き販売・Amazon ÷0.9", how: "販売率 +0.01・加算額 +500", pick: (p) => p.priceMode === "DISCOUNT" && p.channelPriceMode === "DIVIDE" && p.processingFee == null,
    apply: (p) => api("PUT", `/api/products/${p.id}`, { sellingRate: Math.round(((p.sellingRate ?? 0) + 0.01) * 1e6) / 1e6, priceAddon: (p.priceAddon ?? 0) + 500 }) },
  { group: "CF 加工費あり", how: "定価 +10000", pick: (p) => p.priceMode === "DISCOUNT" && p.processingFee != null,
    apply: (p) => api("PUT", `/api/products/${p.id}`, { listPriceExTax: addList(p.listPriceExTax) }) },
  { group: "CF 定価販売", how: "定価 +10000", pick: (p) => p.priceMode === "LIST" && p.listPriceExTax != null,
    apply: (p) => api("PUT", `/api/products/${p.id}`, { listPriceExTax: addList(p.listPriceExTax) }) },
  { group: "CF 手入力の商品", how: "販売価格を +1100(Amazon・DeNA は計算)", pick: (p) => p.priceMode === "MANUAL" && p.channelPriceMode === "DIVIDE" && (p.sellingPrice ?? 0) > 0,
    apply: (p) => api("PUT", `/api/products/${p.id}`, { sellingPriceExTax: (p.sellingPriceExTax ?? 0) + 1000, sellingPrice: (p.sellingPrice ?? 0) + 1100, totalPrice: (p.totalPrice ?? 0) + 1100 }) },
  { group: "CF 手入力に切り替え", how: "手入力にして販売価格を +1000", pick: (p) => p.priceMode === "DISCOUNT" && p.sellingPrice != null,
    apply: (p) => api("PUT", `/api/products/${p.id}`, { priceMode: "MANUAL", sellingPriceExTax: (p.sellingPriceExTax ?? 0) + 1000, sellingPrice: (p.sellingPrice ?? 0) + 1100, totalPrice: (p.totalPrice ?? 0) + 1100 }) },
  { group: "PL 親の行", how: "親の行の定価 +10000", pick: (p) => p.variations.length >= 2 && p.variations.every((v) => v.priceMode === "DISCOUNT"),
    apply: async (p) => {
      const v = p.variations.find((x) => x.isRepresentative)!;
      await api("PUT", `/api/products/${p.id}/variations/${v.id}`, { listPriceExTax: addList(v.listPriceExTax) });
    } },
  { group: "PL 子の行", how: "子の行の定価 +10000", pick: (p) => p.variations.length >= 2 && p.variations.every((v) => v.priceMode === "DISCOUNT"),
    apply: async (p) => {
      const v = p.variations.find((x) => !x.isRepresentative)!;
      await api("PUT", `/api/products/${p.id}/variations/${v.id}`, { listPriceExTax: addList(v.listPriceExTax) });
    } },
  { group: "PL 定価販売", how: "親の行の定価 +10000", pick: (p) => p.variations.some((v) => v.isRepresentative && v.priceMode === "LIST" && v.listPriceExTax != null),
    apply: async (p) => {
      const v = p.variations.find((x) => x.isRepresentative)!;
      await api("PUT", `/api/products/${p.id}/variations/${v.id}`, { listPriceExTax: addList(v.listPriceExTax) });
    } },
  { group: "PL 電球の値段", how: "電球の値段 +500", pick: (p) => p.variations.some((v) => v.isRepresentative && v.priceMode === "DISCOUNT" && v.bulbPrice != null && (v.mainBulbCount ?? 0) > 0),
    apply: async (p) => {
      const v = p.variations.find((x) => x.isRepresentative)!;
      await api("PUT", `/api/products/${p.id}/variations/${v.id}`, { bulbPrice: (v.bulbPrice ?? 0) + 500 });
    } },
  { group: "PL 販売率", how: "親の行の販売率 +0.01", pick: (p) => p.variations.some((v) => v.isRepresentative && v.priceMode === "DISCOUNT"),
    apply: async (p) => {
      const v = p.variations.find((x) => x.isRepresentative)!;
      await api("PUT", `/api/products/${p.id}/variations/${v.id}`, { sellingRate: Math.round(((v.sellingRate ?? 0) + 0.01) * 1e6) / 1e6 });
    } },
];

await login();
const all = await prisma.product.findMany({
  where: { deletedAt: null, usedInSets: { none: {} }, listPriceExTax: { not: null } }, // ほかのセットの部品になっている商品は除く(セットの出力も変わるため)
  include,
  orderBy: [{ sheetRow: "asc" }, { id: "asc" }],
});
const used = new Set<number>();
const results: Array<{ group: string; how: string; productCode: string; skus: string[]; before: Record<string, number | null>; after: Record<string, number | null>; errors: string[] }> = [];
for (const e of EDITS) {
  let n = 0;
  for (const p of all) {
    if (n >= 2) break;
    if (used.has(p.id) || isPlCode(p.productCode) !== e.group.startsWith("PL") || !e.pick(p)) continue;
    used.add(p.id);
    n++;
    const before = prices(p);
    const errors: string[] = [];
    try {
      await e.apply(p);
    } catch (err) {
      errors.push(`保存できませんでした: ${(err as Error).message}`);
    }
    const after = await load(p.id);
    const afterPrices = prices(after);
    errors.push(...calcErrors(after));
    if (Object.keys(before).every((k) => before[k] === afterPrices[k])) errors.push("価格が変わっていません");
    results.push({ group: e.group, how: e.how, productCode: p.productCode, skus: p.variations.map((v) => v.skuCode), before, after: afterPrices, errors });
  }
  if (n === 0) results.push({ group: e.group, how: e.how, productCode: "(見本なし)", skus: [], before: {}, after: {}, errors: ["見本が見つかりません"] });
}
writeFileSync(path.join(OUT, "edits.json"), JSON.stringify(results, null, 2));
for (const r of results) {
  const changed = Object.keys(r.after).filter((k) => r.before[k] !== r.after[k]).map((k) => `${k} ${r.before[k]}→${r.after[k]}`);
  console.log(`${r.group}\t${r.how}\t${r.productCode}\t${r.errors.length ? "NG " + r.errors.join(" / ") : "OK"}\t${changed.join(", ")}`);
}
await prisma.$disconnect();
if (results.some((r) => r.errors.length > 0)) process.exitCode = 1;
