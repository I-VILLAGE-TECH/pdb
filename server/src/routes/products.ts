import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import multer from "multer";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { contentTypeFor, removeFile, saveFile } from "../lib/storage.js";
import { withImageUrls } from "../lib/imageAssets.js";
import { ledgerFilterShape, ledgerFilterWhere } from "../lib/ledgerFilters.js";
import { CF_ARRIVAL_VALUES, cfArrivalLabel, cfStatusFromArrival } from "../lib/cfArrival.js";
import {
  CF_GENRES,
  NumberingError,
  PL_MOUNTS,
  manualCodeError,
  manualCodeKind,
  proposeCode,
  skuCodeOf,
  usedCodePrefix,
  type CodeProposal,
  type Numbering,
} from "../lib/productCode.js";
import { calcCf, calcPlRow, type ChannelPriceMode, type PriceMode } from "../lib/priceCalc.js";
import { PL_PARENT_IMAGE_TYPES, plParentDerivedKeys, plParentIndex, plProductPatchFromParentRow, plRowKindError } from "../lib/plParentRow.js";

export const productsRouter = Router();

const categoryEnum = z.enum(["PENDANT_LIGHT", "CEILING_LIGHT", "CEILING_FAN", "OTHER"]);
const statusEnum = z.enum([
  "ACTIVE",
  "HIDDEN",
  "DISCONTINUED",
  "DISCONTINUED_IN_STOCK",
  "BACKORDER",
  "RESERVE",
]);
const kindEnum = z.enum(["SINGLE", "VARIATION_PARENT", "SET", "COMPONENT"]);

const listQuery = z.object({
  q: z.string().optional(), // 商品コード/商品名/型番/JAN 部分一致
  category: categoryEnum.optional(),
  status: statusEnum.optional(),
  kind: kindEnum.optional(),
  makerId: z.coerce.number().int().optional(),
  // ---- カラムごとの絞り込み（POST /search のボディで受ける） ----
  productCode: z.string().optional(), // 部分一致
  importJobId: z.string().optional(), // この Excel取込で新規・内容の変更があった商品(import_job_changes)
  name: z.string().optional(),
  modelNumber: z.string().optional(),
  janCode: z.string().optional(),
  categories: z.array(categoryEnum).optional(),
  statuses: z.array(statusEnum).optional(),
  kinds: z.array(kindEnum).optional(),
  makerIds: z.array(z.number().int()).optional(),
  suppliers: z.array(z.string()).optional(),
  bodyColors: z.array(z.string()).optional(),
  colorCodes: z.array(z.string()).optional(), // 型番用カラー(PL)
  colorCategories: z.array(z.string()).optional(), // カテゴリ(カラー)(PL)
  // CF の状態(C列 入荷予定)。"__BLANK__" は空(通常発送)、"__OTHER__" は CF_ARRIVAL_VALUES 以外の文言
  arrivals: z.array(z.string()).optional(),
  ...ledgerFilterShape, // メモ・入力者・作業日などの台帳の作業管理列
  installationTypes: z.array(z.string()).optional(),
  bulbColors: z.array(z.string()).optional(),
  bulbBases: z.array(z.string()).optional(),
  tatamis: z.array(z.string()).optional(),
  motorTypes: z.array(z.string()).optional(),
  bladeCounts: z.array(z.number().int()).optional(),
  bladeColors: z.array(z.string()).optional(),
  priceMin: z.number().optional(), // 販売価格(totalPrice)
  priceMax: z.number().optional(),
  costMin: z.number().optional(),
  costMax: z.number().optional(),
  listPriceMin: z.number().optional(),
  listPriceMax: z.number().optional(),
  updatedFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // 更新日時（この日以降）
  updatedTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // 更新日時（この日まで・当日含む）
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(200).default(50),
  sort: z
    .enum([
      "updatedAt",
      "productCode",
      "name",
      "totalPrice",
      "category",
      "status",
      "productKind",
      "maker",
    ])
    .default("updatedAt"),
  order: z.enum(["asc", "desc"]).default("desc"),
});

function buildOrderBy(
  sort: z.infer<typeof listQuery>["sort"],
  order: "asc" | "desc"
): Prisma.ProductOrderByWithRelationInput[] {
  // メーカーは関連テーブルの名前でソート。第2キーに商品コードを固定して順序を安定させる
  const primary: Prisma.ProductOrderByWithRelationInput =
    sort === "maker" ? { maker: { nameJp: order } } : { [sort]: order };
  return [primary, { productCode: "asc" }];
}

// 商品一覧の絞り込み条件。CSV出力(routes/exports.ts)も同じ条件を使う
export const productFilterSchema = listQuery.extend({
  // マーク付きのみ出力（クライアントのローカルストレージから商品コードを受け取る）
  productCodes: z.array(z.string().min(1)).max(20000).optional(),
  // CSV出力の対象データで「出力」のチェックを外した商品(出力から外す)
  excludeCodes: z.array(z.string().min(1)).max(20000).optional(),
});
const exportFilter = productFilterSchema;
export type ProductFilter = z.infer<typeof productFilterSchema>;

const ARRIVAL_BLANK = "__BLANK__";
const ARRIVAL_OTHER = "__OTHER__";

// CF の状態(C列)の絞り込み。空は null と "" の両方
function arrivalWhere(arrivals: string[] | undefined): Prisma.ProductWhereInput[] {
  if (!arrivals) return [];
  const known = CF_ARRIVAL_VALUES.filter((v) => v !== "") as string[];
  const or: Prisma.ProductWhereInput[] = [];
  const picked = arrivals.filter((a) => a !== ARRIVAL_BLANK && a !== ARRIVAL_OTHER);
  if (picked.length > 0) or.push({ statusNote: { in: picked } });
  if (arrivals.includes(ARRIVAL_BLANK)) or.push({ statusNote: null }, { statusNote: "" });
  if (arrivals.includes(ARRIVAL_OTHER)) {
    or.push({ AND: [{ statusNote: { not: null } }, { statusNote: { notIn: ["", ...known] } }] });
  }
  return [{ OR: or }];
}

export function buildListWhere(q: ProductFilter): Prisma.ProductWhereInput {
  // 照明系拡張・ファン系拡張のカラム絞り込みは1:1リレーションにまとめる
  const lightingWhere: Prisma.ProductLightingAttrsWhereInput = {
    ...(q.installationTypes && { installationType: { in: q.installationTypes } }),
    ...(q.bulbColors && { bulbColor: { in: q.bulbColors } }),
    ...(q.bulbBases && { bulbBase: { in: q.bulbBases } }),
    ...(q.tatamis && { tatami: { in: q.tatamis } }),
  };
  const fanWhere: Prisma.ProductFanAttrsWhereInput = {
    ...(q.motorTypes && { motorType: { in: q.motorTypes } }),
    ...(q.bladeCounts && { bladeCount: { in: q.bladeCounts } }),
    ...(q.bladeColors && { bladeColor1: { in: q.bladeColors } }),
  };
  const range = (min?: number, max?: number) =>
    min != null || max != null
      ? { ...(min != null && { gte: min }), ...(max != null && { lte: max }) }
      : undefined;
  const priceRange = range(q.priceMin, q.priceMax);
  const costRange = range(q.costMin, q.costMax);
  const listPriceRange = range(q.listPriceMin, q.listPriceMax);

  return {
    deletedAt: null,
    ...(q.category && { category: q.category }),
    ...(q.status && { status: q.status }),
    ...(q.kind && { productKind: q.kind }),
    ...(q.makerId && { makerId: q.makerId }),
    // カラムごとの絞り込み
    ...(q.productCode && { productCode: { contains: q.productCode, mode: "insensitive" as const } }),
    ...(q.name && { name: { contains: q.name, mode: "insensitive" as const } }),
    ...(q.modelNumber && { modelNumber: { contains: q.modelNumber, mode: "insensitive" as const } }),
    ...(q.janCode && { janCode: { contains: q.janCode } }),
    ...(q.categories && { category: { in: q.categories } }),
    ...(q.statuses && { status: { in: q.statuses } }),
    ...(q.kinds && { productKind: { in: q.kinds } }),
    ...(q.makerIds && { makerId: { in: q.makerIds } }),
    ...(q.suppliers && { supplier: { in: q.suppliers } }),
    ...(q.bodyColors && { bodyColor: { in: q.bodyColors } }),
    ...(q.colorCodes && { colorCode: { in: q.colorCodes } }),
    ...(q.colorCategories && { colorCategory: { in: q.colorCategories } }),
    // ★のみ(productCodes)・出力から外した商品(excludeCodes)は、商品コードの部分一致(productCode)とぶつからないよう AND に入れる
    AND: [
      ...(q.productCodes ? [{ productCode: { in: q.productCodes } }] : []),
      ...(q.excludeCodes?.length ? [{ productCode: { notIn: q.excludeCodes } }] : []),
      ...(q.importJobId ? [{ importChanges: { some: { jobId: q.importJobId } } }] : []),
      ...ledgerFilterWhere(q),
      ...arrivalWhere(q.arrivals),
    ],
    ...(Object.keys(lightingWhere).length > 0 && { lightingAttrs: lightingWhere }),
    ...(Object.keys(fanWhere).length > 0 && { fanAttrs: fanWhere }),
    ...(priceRange && { totalPrice: priceRange }),
    ...(costRange && { cost: costRange }),
    ...(listPriceRange && { listPriceExTax: listPriceRange }),
    ...((q.updatedFrom || q.updatedTo) && {
      updatedAt: {
        ...(q.updatedFrom && { gte: new Date(`${q.updatedFrom}T00:00:00+09:00`) }),
        // 終了日は当日いっぱいを含める（翌日0時 JST 未満）
        ...(q.updatedTo && {
          lt: new Date(new Date(`${q.updatedTo}T00:00:00+09:00`).getTime() + 24 * 60 * 60 * 1000),
        }),
      },
    }),
    ...(q.q && {
      OR: [
        { productCode: { contains: q.q, mode: "insensitive" } },
        { name: { contains: q.q, mode: "insensitive" } },
        { modelNumber: { contains: q.q, mode: "insensitive" } },
        { janCode: { contains: q.q } },
        { variations: { some: { skuCode: { contains: q.q, mode: "insensitive" } } } },
      ],
    }),
  };
}

// 一覧（フィルタ＋ページング）
// GET / はクエリ、POST /search はボディ（productCodes=マーク絞り込みはPOSTで受ける）
async function handleList(req: Request, res: Response, next: NextFunction) {
  try {
    const q = exportFilter.parse(req.method === "POST" ? req.body : req.query);
    const where = buildListWhere(q);
    const [total, items] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        include: {
          maker: true,
          lightingAttrs: true, // 種別ページの固有列表示用
          fanAttrs: true,
          variations: { orderBy: { variationNo: "asc" } },
          images: { where: { imageType: "MAIN" }, orderBy: { sortNo: "asc" }, take: 1 },
        },
        orderBy: buildOrderBy(q.sort, q.order),
        skip: (q.page - 1) * q.perPage,
        take: q.perPage,
      }),
    ]);
    res.json({ total, page: q.page, perPage: q.perPage, items });
  } catch (e) {
    next(e);
  }
}
productsRouter.get("/", handleList);
productsRouter.post("/search", handleList);

// 一覧の見出しの★(一括マーク)用: 絞り込み条件に合う商品コードを全件返す(ページングなし)
productsRouter.post("/search/codes", async (req, res, next) => {
  try {
    const q = exportFilter.parse(req.body);
    const rows = await prisma.product.findMany({
      where: buildListWhere(q),
      select: { productCode: true },
      orderBy: { productCode: "asc" },
    });
    res.json({ codes: rows.map((r) => r.productCode) });
  } catch (e) {
    next(e);
  }
});

// CSV出力（一覧と同じフィルタ条件で全件）
const CATEGORY_JA: Record<string, string> = {
  PENDANT_LIGHT: "ペンダントライト",
  CEILING_LIGHT: "シーリングライト",
  CEILING_FAN: "シーリングファン",
  OTHER: "その他",
};
const STATUS_JA: Record<string, string> = {
  ACTIVE: "販売中",
  HIDDEN: "非公開",
  DISCONTINUED: "生産終了",
  DISCONTINUED_IN_STOCK: "終了・在庫有",
  BACKORDER: "入荷待ち",
  RESERVE: "予約",
};
const KIND_JA: Record<string, string> = {
  SINGLE: "単品",
  VARIATION_PARENT: "バリエーション親",
  SET: "セット",
  COMPONENT: "構成部材",
};

function csvField(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function handleExport(req: Request, res: Response, next: NextFunction) {
  try {
    const q = exportFilter.parse(req.method === "POST" ? req.body : req.query);
    const where = buildListWhere(q);
    const items = await prisma.product.findMany({
      where,
      include: { maker: true, variations: true },
      orderBy: buildOrderBy(q.sort, q.order),
    });

    const header = [
      "商品コード", "種別", "区分", "商品名", "メーカー", "本体型番", "JAN",
      "状態", "仕入値(税抜)", "定価(税抜)", "販売価格(税込)", "合計販売価格",
      "仕入先", "SKU数", "在庫合計", "更新日時",
    ];
    const lines = items.map((p) =>
      [
        p.productCode,
        CATEGORY_JA[p.category] ?? p.category,
        KIND_JA[p.productKind] ?? p.productKind,
        p.name,
        p.maker?.nameJp ?? "",
        p.modelNumber ?? "",
        p.janCode ?? "",
        // CF は C 列「入荷予定」の値(画面の状態と同じ)
        p.category === "CEILING_FAN" ? cfArrivalLabel(p.statusNote) : STATUS_JA[p.status] ?? p.status,
        p.cost ?? "",
        p.listPriceExTax ?? "",
        p.sellingPrice ?? "",
        p.totalPrice ?? "",
        p.supplier ?? "",
        p.variations.length,
        p.variations.reduce((a, v) => a + v.stockQty, 0),
        p.updatedAt.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }),
      ]
        .map(csvField)
        .join(",")
    );
    // BOM付きUTF-8（Excelでの文字化け防止）
    const csv = "\uFEFF" + [header.map(csvField).join(","), ...lines].join("\r\n") + "\r\n";

    const now = new Date();
    const stamp = now
      .toLocaleString("sv-SE", { timeZone: "Asia/Tokyo" })
      .replace(/[-: ]/g, "")
      .slice(0, 12);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="products_${stamp}.csv"`);
    res.send(csv);
  } catch (e) {
    next(e);
  }
}
productsRouter.get("/export", handleExport);
productsRouter.post("/export", handleExport);

// カラム絞り込み用の候補値（実データのdistinct）
const facetFields = z.enum([
  "supplier",
  "bodyColor",
  "colorCode",
  "colorCategory",
  "installationType",
  "bulbColor",
  "bulbBase",
  "tatami",
  "motorType",
  "bladeCount",
  "bladeColor1",
]);

// 「Excel取込で変更」の絞り込みの選択肢: 最近の完了した取込(新しい順)と、新規・内容の変更の件数
productsRouter.get("/import-jobs", async (_req, res, next) => {
  try {
    const jobs = await prisma.importJob.findMany({
      where: { status: "DONE" },
      orderBy: { startedAt: "desc" },
      take: 20,
      select: { id: true, fileName: true, bookType: true, finishedAt: true, created: true, changed: true },
    });
    res.json({ jobs });
  } catch (e) {
    next(e);
  }
});

productsRouter.get("/facets", async (req, res, next) => {
  try {
    const { field, categories } = z
      .object({
        field: facetFields,
        categories: z.string().optional(), // カンマ区切り
      })
      .parse(req.query);
    const categoryList = categories
      ? z.array(categoryEnum).parse(categories.split(","))
      : undefined;
    const productWhere = {
      deletedAt: null,
      ...(categoryList && { category: { in: categoryList } }),
    };

    let values: unknown[] = [];
    if (field === "supplier" || field === "bodyColor" || field === "colorCode" || field === "colorCategory") {
      const rows = await prisma.product.findMany({
        where: productWhere,
        distinct: [field],
        select: { [field]: true },
      });
      values = rows.map((r) => (r as Record<string, unknown>)[field]);
    } else if (["installationType", "bulbColor", "bulbBase", "tatami"].includes(field)) {
      const rows = await prisma.productLightingAttrs.findMany({
        where: { product: productWhere },
        distinct: [field as "installationType"],
        select: { [field]: true },
      });
      values = rows.map((r) => (r as Record<string, unknown>)[field]);
    } else {
      const rows = await prisma.productFanAttrs.findMany({
        where: { product: productWhere },
        distinct: [field as "motorType"],
        select: { [field]: true },
      });
      values = rows.map((r) => (r as Record<string, unknown>)[field]);
    }

    const list = [...new Set(values.filter((v) => v !== null && v !== ""))]
      .map((v) => v as string | number)
      .sort((a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "ja")))
      .slice(0, 500);
    res.json(list);
  } catch (e) {
    next(e);
  }
});

// 詳細
// PL で親の行(代表のバリエーション)から作る商品・照明属性の項目と画像の種別(画面では表示だけにする)
productsRouter.get("/pl-parent-keys", (_req, res) => {
  res.json({ ...plParentDerivedKeys(), imageTypes: PL_PARENT_IMAGE_TYPES });
});

productsRouter.get("/:id", async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const product = await prisma.product.findUnique({
      where: { id },
      include: {
        maker: true,
        lightingAttrs: true,
        fanAttrs: true,
        variations: {
          orderBy: { variationNo: "asc" },
          include: { images: { orderBy: [{ imageType: "asc" }, { sortNo: "asc" }] } }, // 行ごとの画像(PL)
        },
        images: { orderBy: [{ imageType: "asc" }, { sortNo: "asc" }] },
        setComponents: {
          include: { componentProduct: { select: { id: true, productCode: true, name: true, totalPrice: true } } },
          orderBy: { sortNo: "asc" },
        },
        categories: { include: { category: true } },
        channelPrices: { include: { channel: true } },
        channelLinks: { include: { channel: true, variation: true } },
      },
    });
    if (!product) return res.status(404).json({ error: "not found" });
    res.json({ ...product, images: await withImageUrls(product.images) });
  } catch (e) {
    next(e);
  }
});

// 照明系拡張属性（登録・更新用）
export const lightingAttrsBody = z.object({
  bulbType: z.string().nullish(),
  bulbKind: z.string().nullish(),
  initialBulbType: z.string().nullish(),
  bulbColor: z.string().nullish(),
  bulbBase: z.string().nullish(),
  mainBulbCount: z.number().int().nullish(),
  subBulb: z.string().nullish(),
  bulbReplacement: z.string().nullish(),
  bundledBulbModel: z.string().nullish(),
  brightnessLm: z.string().nullish(),
  colorTempLow: z.number().int().nullish(),
  colorTempHigh: z.number().int().nullish(),
  raValue: z.number().int().nullish(),
  wattEquivalent: z.string().nullish(),
  wattEquivalentTable: z.string().nullish(),
  dimmingMethod: z.string().nullish(),
  stepSwitching: z.boolean().optional(),
  pullSwitch: z.boolean().optional(),
  remoteIncluded: z.boolean().optional(),
  installationCode: z.string().nullish(),
  installationType: z.string().nullish(),
  inclinedCeiling: z.string().nullish(),
  highCeiling: z.boolean().optional(),
  cordStorage: z.string().nullish(),
  attachableCount: z.number().int().nullish(),
  tatami: z.string().nullish(),
  roomWholeLighting: z.boolean().optional(),
  material: z.string().nullish(),
  installImage: z.string().nullish(), // 取付画像名(FS独自コメント(5))
  // タグ(スタイル1・2/カラー/タイプ/素材1・2/形。futureshop のタグ・カテゴリ)
  tags: z.record(z.string(), z.string().nullable()).nullish(),
});

// ファン系拡張属性（登録・更新用）
export const fanAttrsBody = z.object({
  motorType: z.string().nullish(),
  bladeCount: z.number().int().nullish(),
  windSpeed: z.number().nullish(),
  windVolume: z.number().nullish(),
  rotationSpeed: z.number().int().nullish(),
  windLevels: z.number().int().nullish(),
  powerConsumptionW: z.number().nullish(),
  extensionPipe: z.string().nullish(),
  pipeVariation: z.string().nullish(),
  mountType: z.string().nullish(),
  heightToBladeMm: z.number().int().nullish(),
  lightCount: z.number().int().nullish(),
  lightKind: z.string().nullish(),
  lightColor: z.string().nullish(),
  bladeColor1: z.string().nullish(),
  bladeColor2: z.string().nullish(),
  colorCategory: z.string().nullish(),
  rhythmMode: z.boolean().optional(),
  dimming: z.string().nullish(),
  remoteIncluded: z.boolean().optional(),
  batteryType: z.string().nullish(),
  batteryCount: z.number().int().nullish(),
  brightnessLm: z.number().int().nullish(),
  wattEquivalent: z.string().nullish(),
  tatamiFrom: z.number().nullish(),
  tatamiTo: z.number().nullish(),
  angledCeiling: z.string().nullish(),
  fanGrade: z.string().nullish(),
  windVolumeLabel: z.string().nullish(), // 風量の文字(large1=大風量 など。数値の風量より優先)
  remoteType: z.string().nullish(), // リモコンの種類(あり/1ch/2ch/3ch/プルSW/壁/-)
  installVideoType: z.string().nullish(), // 取付動画の種類
  // 取付の注意書き(ローゼット/一部電気工事/ローゼット2/ボルト固定/その他/ダクトレール/備考)
  installNotes: z.record(z.string(), z.string().nullable()).nullish(),
});

// 採番の指定(型番を手入力する代わりに送る)。メーカーは makerCode か makerId のどちらか
const numberingBody = z.discriminatedUnion("scheme", [
  z.object({
    scheme: z.literal("PL"),
    makerCode: z.string().optional(),
    makerId: z.number().int().optional(),
    mode: z.enum(["NEW_SERIES", "NEW_MODEL", "VARIANT"]),
    baseCode: z.string().nullish(),
    // 一括登録で、同じ依頼の前の行で採番した型番を元にするとき(0 始まりの行番号)
    baseRef: z.number().int().min(0).nullish(),
    mount: z.enum(PL_MOUNTS).nullish(), // その他別管理一覧FS(otherSheet)では送らない
    color: z.string().min(1),
    otherSheet: z.boolean().optional(), // その他別管理一覧FS の型番(OPAW-0010-BK)で採番する
  }),
  z.object({
    scheme: z.literal("CF"),
    makerCode: z.string().optional(),
    makerId: z.number().int().optional(),
    series: z.string().min(1),
    genre: z.enum(CF_GENRES),
  }),
]);
type NumberingInput = z.infer<typeof numberingBody>;

export const productBody = z.object({
  // 型番。numbering を送るときは省略する(サーバーで採番する)
  productCode: z.string().min(1).optional(),
  numbering: numberingBody.optional(),
  category: categoryEnum,
  productKind: kindEnum.default("SINGLE"),
  name: z.string().min(1),
  makerId: z.number().int().nullish(),
  status: statusEnum.default("ACTIVE"),
  seriesCode: z.string().nullish(),
  genreCode: z.string().nullish(),
  seqNo: z.number().int().nullish(),
  summary: z.string().nullish(),
  modelNumber: z.string().nullish(),
  combinationModel: z.string().nullish(),
  janCode: z.string().nullish(),
  statusNote: z.string().nullish(),
  successorModel: z.string().nullish(),
  releaseDate: z.string().datetime().nullish().or(z.null()),
  // 価格
  cost: z.number().int().nullish(),
  costInTax: z.number().int().nullish(),
  listPriceExTax: z.number().int().nullish(),
  listPriceInTax: z.number().int().nullish(),
  isOpenPrice: z.boolean().optional(),
  sellingPriceExTax: z.number().int().nullish(),
  priceAddon: z.number().int().nullish(), // 販売価格の加算額(CF)
  // 価格の自動計算(CF。lib/priceCalc.ts)。率は手打ち
  priceMode: z.enum(["DISCOUNT", "LIST", "MANUAL"]).nullish(),
  costRate: z.number().min(0).max(10).nullish(),
  sellingRate: z.number().min(0).max(10).nullish(),
  processingFee: z.number().int().nullish(),
  channelPriceMode: z.enum(["DIVIDE", "SAME"]).nullish(),
  sellingPrice: z.number().int().nullish(),
  totalPrice: z.number().int().nullish(),
  priceControlled: z.boolean().optional(),
  taxType: z.enum(["TAX_INCLUDED", "TAX_EXCLUDED"]).optional(),
  pointRate: z.number().nullish(),
  supplier: z.string().nullish(),
  shippingEstimate: z.number().int().nullish(),
  // 寸法・共通
  widthMm: z.number().nullish(),
  depthMm: z.number().int().nullish(),
  heightMm: z.number().nullish(),
  height2Mm: z.number().int().nullish(),
  totalHeightMinMm: z.number().int().nullish(),
  totalHeightMaxMm: z.number().int().nullish(),
  weightKg: z.number().nullish(),
  warranty: z.string().nullish(),
  moneyBackDays: z.number().int().nullish(),
  countryOfOrigin: z.string().nullish(),
  goodDesignYear: z.number().int().nullish(),
  bodyColor: z.string().nullish(),
  colorCode: z.string().nullish(),
  colorCategory: z.string().nullish(),
  // 文章
  comment: z.string().nullish(),
  detail: z.string().nullish(),
  // 運用
  isNew: z.boolean().optional(),
  isRecommended: z.boolean().optional(),
  isSameDayShipping: z.boolean().optional(),
  sortNo: z.number().int().nullish(),
  shippingLeadTime: z.string().nullish(),
  fsShippingPattern: z.string().nullish(),
  relatedProducts: z.string().nullish(),
  exampleUrl: z.string().nullish(),
  memo: z.string().nullish(),
  note: z.string().nullish(),
  inputBy: z.string().nullish(),
  // 台帳の位置・表示(出力の並び順・対象に使う)
  sheetRow: z.number().int().nullish(), // 並び順(台帳の行の位置)。新規登録で省略すると同じブックの最後
  displayModelNumber: z.string().nullish(), // 掲載用型番(PL)
  registerFlag: z.string().nullish(), // 商品登録フラグ(CF。○=登録 △■●=HTMLのみ 等)
  priority: z.string().nullish(),
  arrivalText: z.string().nullish(), // 入荷待ち文言(納期バナー)
  identNo: z.number().int().nullish(), // 識別番号(1:予約 2:セール 3:入荷予定)
  nameId: z.string().nullish(), // 商品名ID(FS商品名の【】内)
  makerDisplayName: z.string().nullish(), // メーカー名セル(その他メーカーの表記)
  amazonDeleteFlag: z.string().nullish(), // ○=削除で更新 ×=出品しない
  yahooListPriceUrl: z.string().nullish(),
  reserveStartAt: z.string().datetime().nullish(), // 予約・セール開始 / 在庫切れの入荷日
  reserveEndAt: z.string().datetime().nullish(),
  otherSheet: z.boolean().optional(), // PL: その他別管理一覧FS の商品
  optionMode: z.boolean().optional(), // PL: Optionモードのシートの商品
  templateRelKey: z.string().nullish(), // PL: 直後のテンプレート行の ID(関連商品の範囲)
  // 説明文(機能詳細1〜5・サブ紹介文_個別・サブ紹介文2)と動画HTML
  descriptions: z.array(z.object({ label: z.string(), body: z.string() })).nullish(),
  videoHtmls: z.object({ fs: z.string().nullish(), yahoo: z.string().nullish(), rakuten: z.string().nullish() }).nullish(),
  flags: z.record(z.string(), z.string().nullable()).nullish(),
  // 台帳の作業管理(日付と、日付にならない原文)
  workDate: z.string().datetime().nullish(),
  newRegDate: z.string().datetime().nullish(),
  publishedDate: z.string().datetime().nullish(),
  eolDate: z.string().datetime().nullish(),
  workDateText: z.string().nullish(),
  newRegDateText: z.string().nullish(),
  publishedDateText: z.string().nullish(),
  eolDateText: z.string().nullish(),
  // 出力では使わない台帳の項目(絞り込み・確認用)
  internalKeywordsAuto: z.string().nullish(),
  internalKeywordsManual: z.string().nullish(),
  shopserveModel: z.string().nullish(),
  yahooRakutenPublished: z.string().nullish(),
  catalog: z.string().nullish(),
  denaPrice: z.number().int().nullish(),
  singleFlag: z.string().nullish(),
  seriesName: z.string().nullish(),
  // 種別拡張属性（ネスト）
  lightingAttrs: lightingAttrsBody.optional(),
  fanAttrs: fanAttrsBody.optional(),
});

// ---- 型番の採番 ----

// 採番は同時に1件ずつ(2人が同時に登録しても同じ番号にならないよう、トランザクションの間ロックする)
const NUMBERING_LOCK_KEY = 7302611;

type Tx = Prisma.TransactionClient;

function httpError(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

async function resolveNumbering(db: Tx | typeof prisma, n: NumberingInput, baseCode?: string | null): Promise<Numbering> {
  let makerCode = n.makerCode?.trim();
  if (!makerCode && n.makerId != null) {
    makerCode = (await db.maker.findUnique({ where: { id: n.makerId }, select: { makerCode: true } }))?.makerCode;
  }
  if (!makerCode) throw new NumberingError("メーカーを選んでください");
  if (n.scheme === "PL") {
    return {
      scheme: "PL",
      makerCode,
      mode: n.mode,
      baseCode: baseCode ?? n.baseCode,
      mount: n.mount,
      color: n.color,
      otherSheet: n.otherSheet,
    };
  }
  return { scheme: "CF", makerCode, series: n.series, genre: n.genre };
}

/** 使用済みの型番(論理削除した商品も含む。番号は再利用しない) */
async function usedCodes(db: Tx | typeof prisma, req: Numbering): Promise<string[]> {
  const rows = await db.product.findMany({
    where: { productCode: { startsWith: usedCodePrefix(req).toUpperCase() } },
    select: { productCode: true },
  });
  return rows.map((r) => r.productCode);
}

/** ロックを取ってから候補を作る(登録と同じトランザクションの中で呼ぶ) */
async function assignCode(tx: Tx, n: NumberingInput, baseCode?: string | null): Promise<CodeProposal & { makerId: number | null }> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(${NUMBERING_LOCK_KEY})::text`;
  const req = await resolveNumbering(tx, n, baseCode);
  const proposal = proposeCode(req, await usedCodes(tx, req));
  const maker = await tx.maker.findUnique({ where: { makerCode: req.makerCode.toUpperCase() }, select: { id: true } });
  return { ...proposal, makerId: maker?.id ?? null };
}

/** 型番の重複(一意制約違反)を、画面で分かる 409 にする */
function duplicateCodeError(e: unknown, code: string | undefined): unknown {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
    return httpError(`型番 ${code ?? ""} はすでに使われています(削除した商品を含む)`, 409);
  }
  return e;
}

// JSON のカラム(説明文・動画HTML・タグ・取付の注意書き等)は、空にするとき null ではなく DbNull を渡す(Prisma の決まり)
const JSON_FIELDS = ["descriptions", "videoHtmls", "flags", "tags", "installNotes"] as const;
function jsonNulls<T extends Record<string, unknown>>(o: T): T {
  const r: Record<string, unknown> = { ...o };
  for (const k of JSON_FIELDS) if (r[k] === null) r[k] = Prisma.DbNull;
  return r as T;
}

// 並び順(台帳の行の位置)の既定: 同じブック(PL=「XX-9999」形式 / CF)の最後。出力の並びと futureshop サブCSVの対象に使う
async function nextSheetRow(db: Tx | typeof prisma, productCode: string): Promise<number> {
  const isPl = /^[A-Z]+-\d/.test(productCode);
  const rows = await db.$queryRaw<Array<{ max: number | null }>>`
    SELECT max(sheet_row) AS max FROM products WHERE (product_code ~ '^[A-Z]+-[0-9]') = ${isPl}`;
  return (rows[0]?.max ?? 0) + 1;
}

type CreateInput = Omit<z.infer<typeof productBody>, "numbering" | "productCode"> & { productCode?: string };

/**
 * 手で入れた型番を、採番と同じ規則で確かめる(番号の抜け・欠番の再利用を防ぐ。業務回答 2026-12-17 No.6)。
 * 台帳の形(PL・その他別管理一覧FS・CF)でない型番は、管理者だけが登録できる
 */
async function assertManualCode(tx: Tx, productCode: string, makerId: number | null | undefined, isAdmin: boolean) {
  // roundtrip.sh(取込済みの商品を同じ型番で登録し直す確認)が起動したサーバーだけ、確かめない(本番では効かない)
  if (process.env.ROUNDTRIP_SKIP_CODE_CHECK === "1" && process.env.NODE_ENV !== "production") return;
  const makerCode = makerId != null ? (await tx.maker.findUnique({ where: { id: makerId }, select: { makerCode: true } }))?.makerCode : null;
  const kind = manualCodeKind(productCode, makerCode);
  if (!kind) {
    if (isAdmin) return;
    throw httpError(
      `型番 ${productCode} は台帳の形(例 OD-0010E-CL / OPAW-0010-BK / OCB039)ではありません。この形以外の型番は管理者だけが登録できます`,
      400
    );
  }
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(${NUMBERING_LOCK_KEY})::text`;
  const rows = await tx.product.findMany({ where: { productCode: { startsWith: kind.prefix } }, select: { productCode: true } });
  const err = manualCodeError(productCode, kind, rows.map((r) => r.productCode));
  if (err) throw httpError(err, 400);
}

/** 商品を1件登録する。numbering があれば採番し、無ければ productCode を規則に合うか確かめてから使う */
async function createProduct(
  input: CreateInput,
  numbering: NumberingInput | undefined,
  isAdmin: boolean,
  baseCode?: string | null
) {
  const { lightingAttrs, fanAttrs, releaseDate, ...rest } = input;
  return prisma.$transaction(async (tx) => {
    let productCode = rest.productCode?.trim().toUpperCase();
    let skuCode: string;
    let codeFields: Record<string, unknown> = {};
    if (numbering) {
      const a = await assignCode(tx, numbering, baseCode);
      productCode = a.productCode;
      skuCode = a.skuCode;
      codeFields = { ...a.fields, ...(rest.makerId == null && a.makerId != null && { makerId: a.makerId }) };
    } else {
      if (!productCode) throw httpError("型番を入れてください", 400);
      await assertManualCode(tx, productCode, rest.makerId, isAdmin);
      skuCode = skuCodeOf(productCode, 1);
    }
    const body = withCfStatus({ ...rest, ...codeFields, productCode }, rest.category, true);
    if (body.sheetRow == null) body.sheetRow = await nextSheetRow(tx, productCode);
    try {
      const created = await tx.product.create({
        data: {
          ...(jsonNulls(body) as Prisma.ProductUncheckedCreateInput),
          releaseDate: releaseDate ? new Date(releaseDate) : null,
          ...(lightingAttrs && { lightingAttrs: { create: jsonNulls(lightingAttrs) as Prisma.ProductLightingAttrsCreateWithoutProductInput } }),
          ...(fanAttrs && { fanAttrs: { create: jsonNulls(fanAttrs) as Prisma.ProductFanAttrsCreateWithoutProductInput } }),
          variations: {
            create: {
              variationNo: 1,
              skuCode,
              isRepresentative: true,
              price: body.totalPrice ?? body.sellingPrice ?? null,
            },
          },
        },
        include: { variations: true, lightingAttrs: true, fanAttrs: true },
      });
      await recalcCfPrices(tx, created.id); // 価格の自動計算(CF)
      return await tx.product.findUniqueOrThrow({
        where: { id: created.id },
        include: { variations: true, lightingAttrs: true, fanAttrs: true },
      });
    } catch (e) {
      throw duplicateCodeError(e, productCode);
    }
  });
}

// 型番の候補(保存はしない)。商品登録の画面で、型番を決める項目を入れたときに呼ぶ。登録時はもう一度採番し直す
productsRouter.post("/code-proposal", async (req, res, next) => {
  try {
    const n = numberingBody.parse(req.body);
    const r = await resolveNumbering(prisma, n);
    res.json(proposeCode(r, await usedCodes(prisma, r)));
  } catch (e) {
    next(e);
  }
});

/** 型番は一度付けたら変えない(管理者だけは打ち間違いの直しなどで変えられる) */
async function assertCodeUnchanged(req: Request, id: number, productCode: string | undefined) {
  if (productCode === undefined) return;
  const current = await prisma.product.findUnique({ where: { id }, select: { productCode: true } });
  if (current && current.productCode !== productCode && req.user?.role !== "ADMIN") {
    throw httpError("型番は変更できません(変更が必要な場合は管理者に依頼してください)", 403);
  }
}

// CF の状態(status)は C 列「入荷予定」(statusNote)から決める(要望3)。画面から送られた status は使わない。
// 更新で statusNote を送らないときは status も変えない(状態は C 列の値に合わせたまま)
function withCfStatus<T extends { status?: string; statusNote?: string | null }>(
  fields: T,
  category: string | undefined,
  isCreate: boolean
): T {
  if (category !== "CEILING_FAN") return fields;
  const { status: _ignored, ...rest } = fields;
  if (fields.statusNote === undefined && !isCreate) return rest as T;
  return { ...rest, status: cfStatusFromArrival(fields.statusNote) } as T;
}

// 一括保存（スプレッドシートUI用）: id ありは更新、id なしは新規作成
// 行ごとに結果を返す（1行の失敗で全体を止めない）
// 新規行は productCode を入れるか numbering で採番する。採番は送られた行の順に1件ずつ行うので、
// 同じメーカーの新しいシリーズが3行あれば通番は続けて3つ付く。前の行で採番した型番を元にするときは baseRef(行番号)
productsRouter.post("/bulk", async (req, res, next) => {
  try {
    const rows = z
      .array(
        productBody
          .partial()
          .extend({ id: z.number().int().optional() })
          .refine((r) => r.id != null || ((r.productCode || r.numbering) && r.name && r.category), {
            message: "新規行には 型番(productCode か numbering) / category / name が必要です",
          })
      )
      .min(1)
      .max(500)
      .parse(req.body);

    const results: Array<{ id?: number; productCode?: string; ok: boolean; error?: string }> = [];
    for (const row of rows) {
      // シート編集はフラットな商品列のみ扱う（拡張属性・発売日はここでは対象外）
      const { id, lightingAttrs: _l, fanAttrs: _f, releaseDate: _r, numbering, ...input } = row;
      try {
        if (id != null) {
          await assertCodeUnchanged(req, id, input.productCode);
          const category = (await prisma.product.findUnique({ where: { id }, select: { category: true } }))?.category;
          const fields = withCfStatus(input, input.category ?? category, false);
          const updated = await prisma.product.update({ where: { id }, data: jsonNulls(fields) as Prisma.ProductUpdateInput });
          results.push({ id, productCode: updated.productCode, ok: true });
        } else {
          let baseCode: string | null | undefined;
          if (numbering?.scheme === "PL" && numbering.baseRef != null) {
            const base = results[numbering.baseRef];
            if (numbering.baseRef >= results.length || !base?.ok) {
              throw new NumberingError(`元にする行(${numbering.baseRef + 1}行目)が登録できていないため採番できません`);
            }
            baseCode = base.productCode;
          }
          const created = await createProduct(input as CreateInput, numbering, req.user?.role === "ADMIN", baseCode);
          results.push({ id: created.id, productCode: created.productCode, ok: true });
        }
      } catch (e) {
        results.push({
          id,
          productCode: row.productCode ?? undefined,
          ok: false,
          error: e instanceof Error ? e.message.split("\n").pop() : String(e),
        });
      }
    }
    const okCount = results.filter((r) => r.ok).length;
    res.json({ ok: okCount, failed: results.length - okCount, results });
  } catch (e) {
    next(e);
  }
});

// 新規作成（代表SKUを自動作成。PL は 型番+V01、CF は 型番+v1。種別拡張属性もネストで受ける）
// numbering を送ると型番をサーバーで採番する(画面に出した候補と違う番号になることがある: その間にほかの人が登録したとき)
productsRouter.post("/", async (req, res, next) => {
  try {
    const { numbering, ...input } = productBody.parse(req.body);
    const product = await createProduct(input, numbering, req.user?.role === "ADMIN");
    res.status(201).json(product);
  } catch (e) {
    next(e);
  }
});

// 更新（種別拡張属性は upsert）
productsRouter.put("/:id", async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { lightingAttrs, fanAttrs, releaseDate, numbering: _n, ...input } = productBody
      .partial()
      .parse(req.body);
    await assertCodeUnchanged(req, id, input.productCode);
    const current = await prisma.product.findUniqueOrThrow({ where: { id }, select: { category: true } });
    const body = withCfStatus(input, input.category ?? current.category, false);
    const product = await prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id },
        data: {
          ...(jsonNulls(body) as Prisma.ProductUpdateInput),
          ...(releaseDate !== undefined && {
            releaseDate: releaseDate ? new Date(releaseDate) : null,
          }),
          ...(lightingAttrs && {
            lightingAttrs: {
              upsert: {
                create: jsonNulls(lightingAttrs) as Prisma.ProductLightingAttrsCreateWithoutProductInput,
                update: jsonNulls(lightingAttrs) as Prisma.ProductLightingAttrsUpdateWithoutProductInput,
              },
            },
          }),
          ...(fanAttrs && {
            fanAttrs: {
              upsert: {
                create: jsonNulls(fanAttrs) as Prisma.ProductFanAttrsCreateWithoutProductInput,
                update: jsonNulls(fanAttrs) as Prisma.ProductFanAttrsUpdateWithoutProductInput,
              },
            },
          }),
        },
      });
      await recalcCfPrices(tx, id); // 価格の自動計算(CF)
      return tx.product.findUniqueOrThrow({ where: { id } });
    });
    res.json(product);
  } catch (e) {
    next(e);
  }
});

// 論理削除
productsRouter.delete("/:id", async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await prisma.product.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});

// ---- バリエーション（SKU） ----

export const variationBody = z.object({
  variationNo: z.number().int().min(1),
  axisName: z.string().nullish(),
  optionValue: z.string().nullish(),
  modelNumber: z.string().nullish(),
  janCode: z.string().nullish(),
  stockQty: z.number().int().min(0).default(0),
  price: z.number().int().nullish(), // PL は AW 合計販売価格
  // PL の行ごとの価格と自動計算(lib/priceCalc.ts)。率は手打ち
  cost: z.number().int().nullish(), // AA 仕入値(税抜)
  sellingPrice: z.number().int().nullish(), // AD 販売価格(税込)
  bulbPrice: z.number().nullish(), // AI 組み合わせ電球 1 つの値段
  option1Price: z.number().int().nullish(), // AO
  option2Price: z.number().int().nullish(), // AU
  priceMode: z.enum(["DISCOUNT", "LIST", "MANUAL"]).nullish(),
  costRate: z.number().min(0).max(10).nullish(),
  sellingRate: z.number().min(0).max(10).nullish(),
  priceAddon: z.number().int().nullish(),
  isRepresentative: z.boolean().optional(),
  sortNo: z.number().int().nullish(),
  // SKU コード。追加で省略すると「型番+枝番」で付ける(台帳の SKU をそのまま使うときに送る)
  skuCode: z.string().min(1).optional(),
  additionalLeadTime: z.string().nullish(),
  // 台帳の行ごとの値(PL。楽天・Yahoo PL・SPEC HTML・futureshop PL はこの値から作る)
  listed: z.boolean().optional(), // 行の登録フラグ(A列○)
  backorder: z.boolean().optional(), // 入荷待ち
  eosFlag: z.boolean().optional(), // 販売終了
  rowKind: z.string().nullish(), // 単品/親バリエーション/子バリエーション
  itemType: z.string().nullish(), // 商品種別(PL/CL/OP…)
  arrivalText: z.string().nullish(),
  mainGroup: z.string().nullish(),
  rowDisplayModel: z.string().nullish(), // 掲載用型番
  rowName: z.string().nullish(), // イメージ名
  rowInstallType: z.string().nullish(),
  installEdw: z.string().nullish(), // 取付方法 E/D/W
  relKey: z.string().nullish(), // メーカーID+通番(関連商品の範囲)
  listPriceExTax: z.number().nullish(),
  listPriceInTax: z.number().int().nullish(),
  isOpenPrice: z.boolean().optional(),
  widthMm: z.number().nullish(),
  depthMm: z.number().nullish(),
  heightMm: z.number().nullish(),
  weightKg: z.number().nullish(),
  totalHeightMinMm: z.number().nullish(),
  totalHeightMaxMm: z.number().nullish(),
  cordLengthMm: z.number().nullish(),
  inclinedCeiling: z.number().nullish(),
  bulbReplacement: z.string().nullish(),
  mainBulbCount: z.number().int().nullish(),
  bulbBase: z.string().nullish(),
  raValue: z.number().nullish(),
  initialBulbType: z.string().nullish(),
  brightnessLm: z.number().nullish(),
  colorTempLow: z.number().nullish(),
  colorTempHigh: z.number().nullish(),
  bulbKind2: z.string().nullish(),
  bulbType: z.string().nullish(),
  bulbColor: z.string().nullish(),
  dimming: z.string().nullish(),
  stepSwitching: z.string().nullish(),
  colorCategory: z.string().nullish(),
  shape: z.string().nullish(),
  warrantyFlag: z.string().nullish(),
  comment: z.string().nullish(),
  detail: z.string().nullish(),
  functionDetail1: z.string().nullish(),
  functionDetail2: z.string().nullish(),
  functionDetail3: z.string().nullish(),
  functionDetail4: z.string().nullish(),
  functionDetail5: z.string().nullish(),
  imageName: z.string().nullish(), // メイン画像1
  opCategory: z.string().nullish(), // その他管理用カテゴリ1
});

const isPlCode = (code: string) => /^[A-Z]+-\d/.test(code);

/**
 * CF の価格を、商品の率・加算額・加工費から計算し直して保存する(lib/priceCalc.ts)。
 * 手入力の商品・PL は何もしない。Amazon の価格は連携先ごとの価格(amazon)に入れる
 */
async function recalcCfPrices(tx: Tx, productId: number) {
  const p = await tx.product.findUniqueOrThrow({ where: { id: productId } });
  if (isPlCode(p.productCode)) return;
  const { amazonPrice, ...fields } = calcCf({
    priceMode: p.priceMode as PriceMode | null,
    listPriceExTax: p.listPriceExTax,
    costRate: p.costRate,
    sellingRate: p.sellingRate,
    priceAddon: p.priceAddon,
    processingFee: p.processingFee,
    channelPriceMode: p.channelPriceMode as ChannelPriceMode | null,
    sellingPrice: p.sellingPrice, // 手入力の商品の Amazon・DeNA
  });
  if (Object.keys(fields).length > 0) await tx.product.update({ where: { id: productId }, data: fields });
  if (amazonPrice != null) {
    const ch = await tx.channel.findUnique({ where: { code: "amazon" }, select: { id: true } });
    if (ch && amazonPrice === 0) {
      // 取り込みと同じく、0 は Amazon の価格なし(販売価格 0 の部品など)
      await tx.productChannelPrice.deleteMany({ where: { productId, channelId: ch.id } });
    } else if (ch) {
      await tx.productChannelPrice.upsert({
        where: { productId_channelId: { productId, channelId: ch.id } },
        create: { productId, channelId: ch.id, price: amazonPrice },
        update: { price: amazonPrice },
      });
    }
  }
}

/** PL の行の価格を、行の率・加算額・電球・オプションから計算し直して保存する。変わった項目名を返す(親の行なら商品の値も作り直すため) */
async function recalcPlRowPrices(tx: Tx, productCode: string, variationId: number): Promise<string[]> {
  if (!isPlCode(productCode)) return [];
  const v = await tx.productVariation.findUniqueOrThrow({ where: { id: variationId } });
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
  const changed = (Object.keys(r) as Array<keyof typeof r>).filter((k) => r[k] !== v[k]);
  if (changed.length > 0) await tx.productVariation.update({ where: { id: variationId }, data: r });
  return changed;
}

// PL の親の行(代表のバリエーション)を直したら、取込と同じ変換で商品の値も作り直す(lib/plParentRow.ts)。
// changed: 直した項目(今の値と違うもの)。親の行になったときはすべての項目
async function syncPlParentRow(tx: Tx, productId: number, variationId: number, changed: Iterable<string>) {
  const product = await tx.product.findUniqueOrThrow({
    where: { id: productId },
    select: { productCode: true, otherSheet: true, lightingAttrs: { select: { tags: true } } },
  });
  if (!isPlCode(product.productCode)) return;
  const row = await tx.productVariation.findUniqueOrThrow({ where: { id: variationId } });
  if (!row.isRepresentative) return;
  const patch = plProductPatchFromParentRow(row, changed, product.productCode, product.otherSheet);
  if (Object.keys(patch.product).length > 0) {
    await tx.product.update({ where: { id: productId }, data: jsonNulls(patch.product) as Prisma.ProductUncheckedUpdateInput });
  }
  const lighting: Record<string, unknown> = { ...patch.lighting };
  if (Object.keys(patch.tags).length > 0) {
    lighting.tags = { ...((product.lightingAttrs?.tags ?? {}) as Record<string, unknown>), ...patch.tags };
  }
  if (Object.keys(lighting).length > 0) {
    await tx.productLightingAttrs.upsert({
      where: { productId },
      create: { ...(lighting as Prisma.ProductLightingAttrsUncheckedCreateInput), productId },
      update: lighting as Prisma.ProductLightingAttrsUncheckedUpdateInput,
    });
  }
}

/**
 * PL の行を追加・変更・削除したあと: 製品識別［P］で親の行を決め直す(取込と同じ決まり。lib/plParentRow.ts)。
 * - マクロが止まる組み合わせ(○の子バリエーションの行があるのに親バリエーションの行が無い など)なら 400 で止める(保存は取り消し)
 * - 親の行が変わったら、新しい親の行のすべての項目と画像から商品の値を作り直す
 * - 変わらず、直した行が親の行なら、直した項目から作る商品の値だけを作り直す
 */
async function syncPlRows(tx: Tx, productId: number, edited: { id: number; changed: Iterable<string> } | null) {
  const product = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { productCode: true } });
  if (!isPlCode(product.productCode)) return;
  const rows = await tx.productVariation.findMany({
    where: { productId },
    orderBy: [{ variationNo: "asc" }, { id: "asc" }],
    select: { id: true, rowKind: true, listed: true, isRepresentative: true },
  });
  const error = plRowKindError(rows.map((r) => ({ kind: r.rowKind, listed: r.listed })));
  if (error) throw Object.assign(new Error(error), { status: 400 });
  const i = plParentIndex(rows.map((r) => r.rowKind));
  const current = rows.find((r) => r.isRepresentative);
  const parent = i == null ? (current ?? rows[0]) : rows[i];
  if (!parent) return;
  if (parent.id !== current?.id || rows.filter((r) => r.isRepresentative).length !== 1) {
    await tx.productVariation.updateMany({ where: { productId, id: { not: parent.id } }, data: { isRepresentative: false } });
    const row = await tx.productVariation.update({ where: { id: parent.id }, data: { isRepresentative: true } });
    await syncPlParentRow(tx, productId, parent.id, Object.keys(row));
    // 親の行の画像は、商品の画像(メイン・イメージ・サイズ・機能)でもある
    const images = await tx.productVariationImage.findMany({ where: { variationId: parent.id }, select: { imageType: true, sortNo: true, fileName: true } });
    await tx.productImage.deleteMany({ where: { productId, imageType: { in: [...PL_PARENT_IMAGE_TYPES] } } });
    if (images.length > 0) await tx.productImage.createMany({ data: images.map((img) => ({ ...img, productId })) });
  } else if (edited && edited.id === parent.id) {
    await syncPlParentRow(tx, productId, edited.id, edited.changed);
  }
}

// 送られた項目のうち、今の値と違うもの
function changedKeys(before: Record<string, unknown> | null, after: Record<string, unknown>): string[] {
  return Object.keys(after).filter((k) => !before || JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
}

productsRouter.post("/:id/variations", async (req, res, next) => {
  try {
    const productId = Number(req.params.id);
    const body = variationBody.parse(req.body);
    const product = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
      include: { _count: { select: { variations: true } } },
    });
    const variation = await prisma.$transaction(async (tx) => {
      const created = await tx.productVariation.create({
        data: {
          ...body,
          productId,
          skuCode: body.skuCode ?? skuCodeOf(product.productCode, body.variationNo),
        },
      });
      const priced = await recalcPlRowPrices(tx, product.productCode, created.id); // 価格の自動計算(PL の行)
      await syncPlRows(tx, productId, { id: created.id, changed: [...Object.keys(body), ...priced] });
      return tx.productVariation.findUniqueOrThrow({ where: { id: created.id } });
    });
    // 子（バリエーション）が2件以上になったら親商品の区分を「バリエーション親」に揃える
    if (product.productKind === "SINGLE" && product._count.variations >= 1) {
      await prisma.product.update({
        where: { id: productId },
        data: { productKind: "VARIATION_PARENT" },
      });
    }
    res.status(201).json(variation);
  } catch (e) {
    next(e);
  }
});

productsRouter.put("/:id/variations/:variationId", async (req, res, next) => {
  try {
    const productId = Number(req.params.id);
    const variationId = Number(req.params.variationId);
    const body = variationBody.partial().parse(req.body);
    const { variationNo: _ignored, ...data } = body;
    const variation = await prisma.$transaction(async (tx) => {
      const before = await tx.productVariation.findUniqueOrThrow({ where: { id: variationId, productId } });
      const updated = await tx.productVariation.update({ where: { id: variationId }, data });
      const { productCode } = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { productCode: true } });
      const priced = await recalcPlRowPrices(tx, productCode, variationId); // 価格の自動計算(PL の行)
      await syncPlRows(tx, productId, { id: variationId, changed: [...changedKeys(before, data), ...priced] });
      return tx.productVariation.findUniqueOrThrow({ where: { id: updated.id } });
    });
    res.json(variation);
  } catch (e) {
    next(e);
  }
});

productsRouter.delete("/:id/variations/:variationId", async (req, res, next) => {
  try {
    const productId = Number(req.params.id);
    const count = await prisma.productVariation.count({ where: { productId } });
    // 単品も v1 を1件持つ設計のため、最後の1件は削除不可
    if (count <= 1) {
      return res.status(400).json({ error: "最後のバリエーションは削除できません（単品も代表SKUを1件持つ設計です）" });
    }
    await prisma.$transaction(async (tx) => {
      await tx.productVariation.delete({ where: { id: Number(req.params.variationId), productId } });
      await syncPlRows(tx, productId, null);
    });
    // 残り1件になったら区分を単品へ戻す
    if (count - 1 === 1) {
      await prisma.product.updateMany({
        where: { id: productId, productKind: "VARIATION_PARENT" },
        data: { productKind: "SINGLE" },
      });
    }
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});

// ---- 画像（アップロード / 削除 / メタ更新） ----

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

const IMAGE_TYPES = [
  "MAIN", "IMAGE", "SIZE", "FUNCTION", "REMOTE", "ACCESSORY", "LIST", "BANNER", "AD", "ORIGINAL", "FEATURE",
] as const;

productsRouter.post("/:id/images", imageUpload.single("file"), async (req, res, next) => {
  try {
    const productId = Number(req.params.id);
    if (!req.file) return res.status(400).json({ error: "ファイルが指定されていません" });
    const { imageType, sortNo } = z
      .object({ imageType: z.enum(IMAGE_TYPES).default("IMAGE"), sortNo: z.coerce.number().int().min(1).optional() })
      .parse(req.body);

    const originalName = Buffer.from(req.file.originalname, "latin1").toString("utf8");
    const ext = path.extname(originalName).toLowerCase();
    if (![".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif"].includes(ext)) {
      return res.status(400).json({ error: "画像ファイル（jpg/png/gif/webp/avif）を指定してください" });
    }
    await prisma.product.findUniqueOrThrow({ where: { id: productId } });

    // 種別内の次の順序番号
    const last = await prisma.productImage.findFirst({
      where: { productId, imageType },
      orderBy: { sortNo: "desc" },
    });
    const key = `images/${productId}/${randomUUID()}${ext}`;
    await saveFile(key, req.file.buffer, contentTypeFor(originalName));

    const image = await prisma.productImage.create({
      data: {
        productId,
        imageType,
        sortNo: sortNo ?? (last?.sortNo ?? 0) + 1,
        fileName: originalName,
        url: `/uploads/${key}`,
      },
    });
    res.status(201).json(image);
  } catch (e) {
    next(e);
  }
});

productsRouter.delete("/:id/images/:imageId", async (req, res, next) => {
  try {
    const image = await prisma.productImage.delete({
      where: { id: Number(req.params.imageId) },
    });
    if (image.url?.startsWith("/uploads/")) {
      await removeFile(image.url.slice("/uploads/".length));
    }
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});

// 画像をファイル名で登録する(台帳と同じく、画像の置き場にあるファイルを名前で指定する。アップロードはしない)
// 番号(sortNo)を省略すると種別内の次の番号。台帳の M01・F03 などの番号をそのまま付けるときは指定する
const imageByNameBody = z.object({
  imageType: z.enum(IMAGE_TYPES),
  sortNo: z.number().int().min(1).optional(),
  fileName: z.string().min(1),
  altText: z.string().nullish(),
  linkUrl: z.string().nullish(), // バナーのリンク
  title: z.string().nullish(), // バナーのタイトル
});
productsRouter.post("/:id/images/by-name", async (req, res, next) => {
  try {
    const productId = Number(req.params.id);
    const body = imageByNameBody.parse(req.body);
    await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    const last = await prisma.productImage.findFirst({
      where: { productId, imageType: body.imageType },
      orderBy: { sortNo: "desc" },
    });
    const image = await prisma.productImage.create({
      data: { ...body, productId, sortNo: body.sortNo ?? (last?.sortNo ?? 0) + 1 },
    });
    res.status(201).json(image);
  } catch (e) {
    next(e);
  }
});

// 画像の種別・番号・ファイル名・バナーのリンク等を直す
productsRouter.put("/:id/images/:imageId", async (req, res, next) => {
  try {
    const data = imageByNameBody.partial().parse(req.body);
    const image = await prisma.productImage.update({
      where: { id: Number(req.params.imageId), productId: Number(req.params.id) },
      data,
    });
    res.json(image);
  } catch (e) {
    next(e);
  }
});

// ---- 行ごとの画像(PL の M01〜F06)・セット構成・連携先別の価格: 一覧をまとめて置き換える ----

const variationImagesBody = z.array(
  z.object({ imageType: z.enum(["MAIN", "IMAGE", "SIZE", "FUNCTION"]), sortNo: z.number().int().min(1), fileName: z.string().min(1) })
);
productsRouter.put("/:id/variations/:variationId/images", async (req, res, next) => {
  try {
    const productId = Number(req.params.id);
    const variationId = Number(req.params.variationId);
    const images = variationImagesBody.parse(req.body);
    const row = await prisma.productVariation.findUniqueOrThrow({
      where: { id: variationId, productId },
      select: { isRepresentative: true, product: { select: { productCode: true } } },
    });
    const saved = await prisma.$transaction(async (tx) => {
      await tx.productVariationImage.deleteMany({ where: { variationId } });
      if (images.length > 0) await tx.productVariationImage.createMany({ data: images.map((i) => ({ ...i, variationId })) });
      // PL の親の行の画像は、商品の画像(メイン・イメージ・サイズ・機能)でもある(取込と同じ)
      if (row.isRepresentative && isPlCode(row.product.productCode)) {
        await tx.productImage.deleteMany({ where: { productId, imageType: { in: [...PL_PARENT_IMAGE_TYPES] } } });
        if (images.length > 0) await tx.productImage.createMany({ data: images.map((i) => ({ ...i, productId })) });
      }
      return tx.productVariationImage.findMany({ where: { variationId }, orderBy: [{ imageType: "asc" }, { sortNo: "asc" }] });
    });
    res.json(saved);
  } catch (e) {
    next(e);
  }
});

// セット構成(CF の ファン/照明/パイプ/フランジ/リモコン/羽根/オプション、PL の 電球/組み合わせ製品)。並びは送った順
const setComponentsBody = z.array(
  z.object({
    role: z.enum(["FAN", "LIGHT", "PIPE", "FLANGE", "REMOTE", "BLADE", "OPTION", "BULB", "PRODUCT"]),
    componentModel: z.string().min(1),
    qty: z.number().int().min(1).default(1),
  })
);
productsRouter.put("/:id/set-components", async (req, res, next) => {
  try {
    const setProductId = Number(req.params.id);
    const items = setComponentsBody.parse(req.body);
    await prisma.product.findUniqueOrThrow({ where: { id: setProductId } });
    const saved = await prisma.$transaction(async (tx) => {
      await tx.setComponent.deleteMany({ where: { setProductId } });
      if (items.length > 0) {
        await tx.setComponent.createMany({ data: items.map((c, i) => ({ ...c, setProductId, sortNo: i + 1 })) });
      }
      return tx.setComponent.findMany({ where: { setProductId }, orderBy: { sortNo: "asc" } });
    });
    res.json(saved);
  } catch (e) {
    next(e);
  }
});

// 連携先ごとの価格(Amazon=販売価格2 など)。送らなかった連携先の価格は消す
const channelPricesBody = z.array(z.object({ channelCode: z.string().min(1), price: z.number().int() }));
productsRouter.put("/:id/channel-prices", async (req, res, next) => {
  try {
    const productId = Number(req.params.id);
    const items = channelPricesBody.parse(req.body);
    await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    const channels = await prisma.channel.findMany({ where: { code: { in: items.map((i) => i.channelCode) } } });
    const idOf = new Map(channels.map((c) => [c.code, c.id]));
    const unknown = items.filter((i) => !idOf.has(i.channelCode)).map((i) => i.channelCode);
    if (unknown.length > 0) throw httpError(`連携先が見つかりません: ${unknown.join(", ")}`, 400);
    const saved = await prisma.$transaction(async (tx) => {
      await tx.productChannelPrice.deleteMany({ where: { productId } });
      if (items.length > 0) {
        await tx.productChannelPrice.createMany({ data: items.map((i) => ({ productId, channelId: idOf.get(i.channelCode)!, price: i.price })) });
      }
      await recalcCfPrices(tx, productId); // 自動計算する Amazon の価格は、送られた値でなく計算した値にする
      return tx.productChannelPrice.findMany({ where: { productId }, include: { channel: true } });
    });
    res.json(saved);
  } catch (e) {
    next(e);
  }
});

// 在庫のみ更新（UC③）
productsRouter.patch("/:id/variations/:variationId/stock", async (req, res, next) => {
  try {
    const { stockQty } = z.object({ stockQty: z.number().int().min(0) }).parse(req.body);
    const variation = await prisma.productVariation.update({
      where: { id: Number(req.params.variationId) },
      data: { stockQty },
    });
    // 親の updatedAt も進めて差分抽出対象にする
    await prisma.product.update({
      where: { id: variation.productId },
      data: { updatedAt: new Date() },
    });
    res.json(variation);
  } catch (e) {
    next(e);
  }
});
