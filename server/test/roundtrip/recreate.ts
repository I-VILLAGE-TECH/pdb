// 画面からの登録で、台帳の取込と同じ商品が作れるかを確かめる(tools/csv-compare/roundtrip.sh から呼ぶ)。
// 取込済みの商品を見本に選び、画面と同じ API(商品の登録・バリエーションの追加と更新・画像のアップロード)で登録し直す。
// 元の商品は型番を変えて論理削除し、比べられるよう DB に残す。
// 登録し直した商品は元の商品の id に付け替える(出力の並びは id 順のことがあり、並びの違いを差分に出さないため)。
//
// 実行: DATABASE_URL=<比較用 DB> RT_API=http://localhost:<port> RT_OUT=<結果のフォルダ> npx tsx test/roundtrip/recreate.ts
//   結果: <RT_OUT>/samples.tsv(見本の一覧)・db_diff.tsv(カラムごとの違い)
import { writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "../../src/lib/prisma.js";
import { fanAttrsBody, lightingAttrsBody, productBody, variationBody } from "../../src/routes/products.js";
import { PL_PARENT_IMAGE_TYPES, plParentDerivedKeys } from "../../src/lib/plParentRow.js";

const API = process.env.RT_API ?? "http://localhost:18080";
const OUT = process.env.RT_OUT ?? ".";
const OLD_PREFIX = "ZZRT-"; // 元の商品の型番に付ける印
const ID_SHIFT = 100_000_000; // 元の商品の id をずらす量

// ---------- 見本の選び方 ----------
type Sample = { group: string; id: number; productCode: string };

const isPlCode = (c: string) => /^[A-Z]+-\d/.test(c);

async function pickSamples(perGroup = 2): Promise<Sample[]> {
  const all = await prisma.product.findMany({
    where: { deletedAt: null, usedInSets: { none: {} } }, // セットの構成品になっている商品は、消すとセットの出力が変わるので除く
    include: {
      _count: { select: { variations: true, setComponents: true, images: true } },
      variations: { select: { priceMode: true, costRate: true, bulbPrice: true, option1Price: true, isRepresentative: true } },
    },
    orderBy: [{ sheetRow: "asc" }, { id: "asc" }],
  });
  const groups: Array<[string, (p: (typeof all)[number]) => boolean]> = [
    ["PL 単品", (p) => isPlCode(p.productCode) && !p.otherSheet && p._count.variations === 1],
    ["PL バリエーション", (p) => isPlCode(p.productCode) && !p.otherSheet && p._count.variations >= 2],
    ["PL バリエーション(3行以上)", (p) => isPlCode(p.productCode) && p._count.variations >= 3],
    ["PL その他別管理シート", (p) => isPlCode(p.productCode) && p.otherSheet],
    ["PL Optionモード", (p) => isPlCode(p.productCode) && p.optionMode],
    ["PL テンプレート行あり", (p) => isPlCode(p.productCode) && p.templateRelKey != null],
    ["CF 単品", (p) => !isPlCode(p.productCode) && p.productKind === "SINGLE" && p._count.variations === 1],
    ["CF バリエーション", (p) => !isPlCode(p.productCode) && p._count.variations >= 2],
    ["CF セット", (p) => !isPlCode(p.productCode) && p._count.setComponents > 0],
    ["CF 予約・入荷日あり", (p) => !isPlCode(p.productCode) && p.reserveStartAt != null],
    ["CF オープン価格", (p) => !isPlCode(p.productCode) && p.isOpenPrice],
    ["CF 登録フラグ○以外", (p) => !isPlCode(p.productCode) && p.registerFlag != null && p.registerFlag !== "○"],
    // 価格の自動計算(lib/priceCalc.ts)の種類ごと
    ["価格 CF 値引き販売・Amazon ÷0.9", (p) => !isPlCode(p.productCode) && p.priceMode === "DISCOUNT" && p.channelPriceMode === "DIVIDE" && p.processingFee == null],
    ["価格 CF 手入力・Amazon ÷0.9", (p) => !isPlCode(p.productCode) && p.priceMode === "MANUAL" && p.channelPriceMode === "DIVIDE"],
    ["価格 CF 加工費あり", (p) => !isPlCode(p.productCode) && p.priceMode === "DISCOUNT" && p.processingFee != null],
    ["価格 CF 定価販売", (p) => !isPlCode(p.productCode) && p.priceMode === "LIST"],
    ["価格 CF 仕入値だけ手入力", (p) => !isPlCode(p.productCode) && p.priceMode === "DISCOUNT" && p.costRate == null],
    ["価格 CF 手入力", (p) => !isPlCode(p.productCode) && p.priceMode === "MANUAL"],
    ["価格 PL 値引き販売", (p) => isPlCode(p.productCode) && p.variations.length >= 2 && p.variations.every((v) => v.priceMode === "DISCOUNT")],
    ["価格 PL 定価販売", (p) => isPlCode(p.productCode) && p.variations.some((v) => v.isRepresentative && v.priceMode === "LIST")],
    ["価格 PL 電球・オプションの値段あり", (p) => isPlCode(p.productCode) && p.variations.some((v) => v.priceMode === "DISCOUNT" && (v.bulbPrice != null || v.option1Price != null))],
    ["価格 PL ダイコー(型番で仕入率)", (p) => p.productCode.startsWith("DA-") && p.variations.some((v) => v.priceMode === "DISCOUNT")],
    ["価格 PL 手入力", (p) => isPlCode(p.productCode) && p.variations.some((v) => v.priceMode === "MANUAL")],
  ];
  const picked = new Map<number, Sample>();
  for (const [group, match] of groups) {
    let n = 0;
    for (const p of all) {
      if (n >= perGroup) break;
      if (picked.has(p.id) || !match(p)) continue;
      picked.set(p.id, { group, id: p.id, productCode: p.productCode });
      n++;
    }
  }
  return [...picked.values()];
}

// ---------- API ----------
let cookie = "";
async function login() {
  const user =
    (await prisma.user.findFirst({ where: { role: "ADMIN", active: true } })) ??
    (await prisma.user.create({ data: { email: "roundtrip@example.com", name: "roundtrip", role: "ADMIN", passwordHash: "-" } }));
  const id = randomBytes(32).toString("hex");
  await prisma.session.create({ data: { id, userId: user.id, expiresAt: new Date(Date.now() + 3600e3) } });
  cookie = `sid=${id}`;
}
async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: { cookie } };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["content-type"] = "application/json";
  }
  const res = await fetch(API + url, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

// 画面と同じく、商品の詳細(GET)の値を API が受け付ける項目だけにして送る。
// 詳細の JSON では Decimal が文字列になるので、数値の項目は数値に戻す
function unwrap(t: z.ZodTypeAny): z.ZodTypeAny {
  while (t instanceof z.ZodOptional || t instanceof z.ZodNullable || t instanceof z.ZodDefault) t = t._def.innerType;
  return t;
}
function pick(shape: z.ZodRawShape, src: Record<string, unknown>, omit: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, type] of Object.entries(shape)) {
    if (omit.includes(key) || !(key in src)) continue;
    let v = src[key];
    if (typeof v === "string" && unwrap(type as z.ZodTypeAny) instanceof z.ZodNumber) v = Number(v);
    out[key] = v;
  }
  return out;
}

// 自動計算する価格の項目(送らない)。価格の決め方が値引き販売・定価販売のとき
const isAuto = (mode: unknown) => mode === "DISCOUNT" || mode === "LIST";
function cfAutoKeys(p: Record<string, any>): string[] {
  // 手入力の商品でも、Amazon・DeNA は販売価格から計算する
  if (!isAuto(p.priceMode)) return p.channelPriceMode && p.sellingPrice != null ? ["denaPrice"] : [];
  if (p.listPriceExTax == null) return [];
  return ["listPriceInTax", "sellingPriceExTax", "sellingPrice", "totalPrice", ...(p.costRate != null ? ["cost", "costInTax"] : []), ...(p.channelPriceMode ? ["denaPrice"] : [])];
}
function plRowAutoKeys(v: Record<string, any>): string[] {
  if (!isAuto(v.priceMode) || v.listPriceExTax == null) return [];
  return ["listPriceInTax", "sellingPrice", "price", ...(v.costRate != null ? ["cost"] : [])];
}

async function recreate(s: Sample): Promise<{ newId: number; errors: string[] }> {
  const errors: string[] = [];
  const src = await api<Record<string, any>>("GET", `/api/products/${s.id}`);

  // 元の商品は型番を変えて論理削除する(型番・SKU は削除済みを含めて一意のため)
  await prisma.$transaction([
    prisma.product.update({ where: { id: s.id }, data: { productCode: OLD_PREFIX + s.productCode, deletedAt: new Date() } }),
    prisma.$executeRaw`UPDATE product_variations SET sku_code = ${OLD_PREFIX} || sku_code WHERE product_id = ${s.id}`,
  ]);

  // 1. 商品の登録(代表のバリエーション1つも作られる)。
  //    PL は台帳と同じく行ごとに入れる: 親の行から作られる商品の値は送らず、2. の行の値から作られることを確かめる
  const derived = isPlCode(s.productCode) ? plParentDerivedKeys() : { product: [], lighting: [] };
  // 自動計算する価格は送らず、定価・率・加算額から計算されることを確かめる(lib/priceCalc.ts)
  const autoProduct = isPlCode(s.productCode) ? [] : cfAutoKeys(src);
  const body = {
    ...pick(productBody.shape, src, ["numbering", "lightingAttrs", "fanAttrs", ...autoProduct, ...derived.product.filter((k) => k !== "category" && k !== "name")]), // 商品名と種別は登録に必要なので送る(行の値で作り直される)
    ...(src.lightingAttrs && { lightingAttrs: pick(lightingAttrsBody.shape, src.lightingAttrs, derived.lighting) }),
    ...(src.fanAttrs && { fanAttrs: pick(fanAttrsBody.shape, src.fanAttrs) }),
  };
  const created = await api<Record<string, any>>("POST", "/api/products", body);

  // 2. バリエーション: 1つ目は登録で作られたものを更新し、2つ目からは追加する。行ごとの画像(PL)も置き換える
  const firstId = created.variations[0].id as number;
  for (const v of src.variations as Array<Record<string, any>>) {
    const vb = pick(variationBody.shape, v, isPlCode(s.productCode) ? plRowAutoKeys(v) : []);
    try {
      let saved: { id: number };
      if (v.variationNo === src.variations[0].variationNo) {
        const { variationNo: _no, ...rest } = vb;
        saved = await api("PUT", `/api/products/${created.id}/variations/${firstId}`, rest);
      } else {
        saved = await api("POST", `/api/products/${created.id}/variations`, vb);
      }
      const vimgs = (v.images ?? []) as Array<{ imageType: string; sortNo: number; fileName: string }>;
      if (vimgs.length > 0) {
        await api("PUT", `/api/products/${created.id}/variations/${saved.id}/images`, vimgs.map(({ imageType, sortNo, fileName }) => ({ imageType, sortNo, fileName })));
      }
    } catch (e) {
      errors.push(`バリエーション${v.variationNo}: ${(e as Error).message}`);
    }
  }

  // 3. 画像: 台帳と同じく、ファイル名・種別・番号で登録する。
  //    PL のメイン・イメージ・サイズ・機能の画像は親の行の画像から作られる(2. で登録済み)ので送らない
  const fromParentRow = isPlCode(s.productCode) ? new Set<string>(PL_PARENT_IMAGE_TYPES) : new Set<string>();
  for (const img of (src.images as Array<Record<string, any>>).filter((i) => !fromParentRow.has(i.imageType))) {
    try {
      const { imageType, sortNo, fileName, altText, linkUrl, title } = img;
      await api("POST", `/api/products/${created.id}/images/by-name`, { imageType, sortNo, fileName, altText, linkUrl, title });
    } catch (e) {
      errors.push(`画像 ${img.imageType}${img.sortNo} ${img.fileName}: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  // 4. セット構成・連携先別の価格
  try {
    if (src.setComponents?.length) {
      await api("PUT", `/api/products/${created.id}/set-components`, src.setComponents.map((c: any) => ({ role: c.role, componentModel: c.componentModel, qty: c.qty })));
    }
    // Amazon の価格を自動計算する商品は、Amazon の価格を送らない(計算した値が入ることを確かめる)
    const prices = (src.channelPrices ?? []).filter((c: any) => !(autoProduct.includes("denaPrice") && c.channel.code === "amazon"));
    if (prices.length) {
      await api("PUT", `/api/products/${created.id}/channel-prices`, prices.map((c: any) => ({ channelCode: c.channel.code, price: c.price })));
    }
  } catch (e) {
    errors.push(`セット構成・価格: ${(e as Error).message}`);
  }

  // 5. id の付け替え(元の商品は id をずらして残す)
  await prisma.$transaction([
    prisma.$executeRaw`UPDATE products SET id = id + ${ID_SHIFT} WHERE id = ${s.id}`,
    prisma.$executeRaw`UPDATE products SET id = ${s.id} WHERE id = ${created.id}`,
  ]);
  return { newId: s.id, errors };
}

// ---------- DB の値の比べ方 ----------
// 比べないカラム: 内部の番号・日時と、取込が付ける importHash(取込の変更検知用。画面で入れるものではない)
const IGNORE = new Set(["id", "productId", "createdAt", "updatedAt", "deletedAt", "variationId", "url", "setProductId", "importHash"]);
type DiffRow = { sample: Sample; table: string; key: string; column: string; before: string; after: string };

function show(v: unknown): string {
  if (v === undefined) return "(なし)";
  if (v === null) return "null";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object" && "toFixed" in (v as object)) return String(v); // Decimal
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}
function diffObj(sample: Sample, table: string, key: string, a: Record<string, unknown> | null | undefined, b: Record<string, unknown> | null | undefined, out: DiffRow[]) {
  if (!a && !b) return;
  if (!a || !b) {
    out.push({ sample, table, key, column: "(行)", before: a ? "あり" : "(なし)", after: b ? "あり" : "(なし)" });
    return;
  }
  for (const col of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (IGNORE.has(col)) continue;
    const av = a[col];
    const bv = b[col];
    let as = show(av);
    const bs = show(bv);
    if (col === "productCode" || col === "skuCode") as = as.replace(OLD_PREFIX, "");
    if (as !== bs) out.push({ sample, table, key, column: col, before: as, after: bs });
  }
}
function byKey<T>(rows: T[], key: (r: T) => string): Map<string, T> {
  return new Map(rows.map((r) => [key(r), r]));
}
function diffList<T extends Record<string, unknown>>(sample: Sample, table: string, a: T[], b: T[], key: (r: T) => string, out: DiffRow[]) {
  const am = byKey(a, key);
  const bm = byKey(b, key);
  for (const k of new Set([...am.keys(), ...bm.keys()])) diffObj(sample, table, k, am.get(k), bm.get(k), out);
}

const include = {
  lightingAttrs: true,
  fanAttrs: true,
  variations: { include: { images: true } },
  images: true,
  setComponents: true,
  categories: true,
  channelPrices: true,
  channelLinks: true,
} as const;

async function diffSample(s: Sample, out: DiffRow[]) {
  const before = await prisma.product.findUniqueOrThrow({ where: { id: s.id + ID_SHIFT }, include });
  const after = await prisma.product.findUniqueOrThrow({ where: { id: s.id }, include });
  const strip = (p: typeof before) => {
    const { lightingAttrs, fanAttrs, variations, images, setComponents, categories, channelPrices, channelLinks, ...rest } = p;
    return rest;
  };
  diffObj(s, "products", "", strip(before), strip(after), out);
  diffObj(s, "product_lighting_attrs", "", before.lightingAttrs, after.lightingAttrs, out);
  diffObj(s, "product_fan_attrs", "", before.fanAttrs, after.fanAttrs, out);
  diffList(s, "product_variations", before.variations.map(({ images, ...v }) => v), after.variations.map(({ images, ...v }) => v), (v) => `v${v.variationNo}`, out);
  const vimgs = (p: typeof before) => p.variations.flatMap((v) => v.images.map((i) => ({ ...i, variationNo: v.variationNo })));
  diffList(s, "product_variation_images", vimgs(before), vimgs(after), (i) => `v${i.variationNo} ${i.imageType}${i.sortNo}`, out);
  diffList(s, "product_images", before.images, after.images, (i) => `${i.imageType}${i.sortNo}`, out);
  diffList(s, "set_components", before.setComponents, after.setComponents, (c) => `${c.role}${c.sortNo}`, out);
  diffList(s, "product_categories", before.categories, after.categories, (c) => `${c.categoryId}`, out);
  diffList(s, "product_channel_prices", before.channelPrices, after.channelPrices, (c) => `${c.channelId}`, out);
  // 連携先の商品ID・同期状態(product_channel_links)は連携の実行で作られるもので、画面で入れるものではないので比べない
}

// ---------- 実行 ----------
await login();
const samples = await pickSamples();
const sampleLines = ["group\tproductCode\tid\terrors"];
for (const s of samples) {
  const r = await recreate(s);
  sampleLines.push(`${s.group}\t${s.productCode}\t${s.id}\t${r.errors.join(" / ")}`);
  console.log(`${s.group}\t${s.productCode}${r.errors.length ? `\t登録できなかったもの ${r.errors.length}件` : ""}`);
}
writeFileSync(path.join(OUT, "samples.tsv"), sampleLines.join("\n") + "\n");

const rows: DiffRow[] = [];
for (const s of samples) await diffSample(s, rows);
writeFileSync(
  path.join(OUT, "db_diff.tsv"),
  ["group\tproductCode\ttable\tkey\tcolumn\tbefore(取込)\tafter(画面)", ...rows.map((r) => [r.sample.group, r.sample.productCode, r.table, r.key, r.column, r.before, r.after].map((x) => x.replace(/[\t\n]/g, " ").slice(0, 200)).join("\t"))].join("\n") + "\n"
);

// カラムごとの集計(何件の見本で違ったか)
const agg = new Map<string, Set<string>>();
for (const r of rows) {
  const k = `${r.table}.${r.column}`;
  if (!agg.has(k)) agg.set(k, new Set());
  agg.get(k)!.add(r.sample.productCode);
}
writeFileSync(
  path.join(OUT, "db_diff_summary.tsv"),
  ["table.column\t違った見本の数\t見本", ...[...agg].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}\t${v.size}\t${[...v].slice(0, 5).join(",")}`)].join("\n") + "\n"
);
console.log(`見本 ${samples.length} 件 / DB の違い ${rows.length} 件(${agg.size} カラム)`);
await prisma.$disconnect();
