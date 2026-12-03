// プラットフォーム別CSV出力
// channel_field_maps（連携先ごとの出力列定義）を解釈してSKU単位のCSVを生成する。
// 複雑変換は func: キーで本ファイルの関数へ委譲（DB設計 §5.2 / 連携同期共通設計 buildPayload に相当）
import { Router } from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import iconv from "iconv-lite";
import JSZip from "jszip";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import {
  findMallFileSpec, findMallSetSpec, buildMallFile, buildMallFiles, mallContentType, mallFileTypeOptions,
  ExportDataError, type MallFileSpec,
} from "../lib/mallCsv.js";
import {
  cfComment04, cfComment11, cfComment12, cfComment13, cfComment14, cfComment15, cfComment16, cfExternalCatchCopy,
  cfImageFileNames, setCfImageSizes,
} from "../lib/fsCfComments.js";
import {
  cfModelConcat, cfFsProductName, cfMaker, cfSortPriority, cfStockControl, cfVariationAxis,
  cfOtherServiceStatus, cfJanWide, cfPageKeywords, cfDescription, cfDescriptionLarge, cfStrikeThrough,
  cfComment17,
} from "../lib/fsCfGoods.js";
import {
  FS_SUB_FILE_TYPES,
  FS_SUB_FILE_NAMES,
  FS_SUB_SPLIT_ROWS,
  fsSubCsvHeader,
  generateFsSubCsv,
  type FsSubFileType,
} from "../lib/fsSubCsv.js";
import {
  FS_CF_ONLY_FILE_TYPES,
  FS_CF_SUB_FILE_NAMES,
  FS_CF_SUB_SPLIT_ROWS,
  CF_COMMENT16_COLUMNS,
  cfComment16Targets,
  fsCfSubCsvHeader,
  generateFsCfSubCsv,
  isCfSubFileType,
} from "../lib/fsCfSubCsv.js";
import {
  plComment02, plComment03, plComment04, plComment05, plComment06,
  plComment07, plComment08, plComment09, plRelKey, setPlRelated, type PlRelated, plPageSuffix, altBase,
} from "../lib/fsPlComments.js";
import {
  buildRakutenReport,
  rakutenCsvFileName,
  findRakutenFileType,
  generateRakutenCsv,
  RAKUTEN_FILE_TYPES,
} from "../lib/rakuten/rakutenExport.js";
import {
  findYahooPlFileType,
  generateYahooPlCsv,
  yahooPlCsvFileName,
  YAHOO_PL_FILE_TYPES,
} from "../lib/yahoo/yahooPlExport.js";

import { ledgerFilterShape, ledgerFilterWhere } from "../lib/ledgerFilters.js";
export const exportsRouter = Router();

const exportCategoryEnum = z.enum(["PENDANT_LIGHT", "CEILING_LIGHT", "CEILING_FAN", "OTHER"]);

export const filterQuery = z.object({
  channelId: z.coerce.number().int(),
  q: z.string().optional(),
  category: exportCategoryEnum.optional(),
  categories: z.array(exportCategoryEnum).optional(), // タブ切替（PLタブ=PL+CL）
  status: z
    .enum([
      "ACTIVE",
      "HIDDEN",
      "DISCONTINUED",
      "DISCONTINUED_IN_STOCK",
      "BACKORDER",
      "RESERVE",
    ])
    .optional(),
  makerId: z.coerce.number().int().optional(),
  updatedFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  updatedTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  // メモ・入力者・作業日などの台帳の作業管理列(商品一覧と同じ条件)
  ...ledgerFilterShape,
  // マーク付きのみ出力（クライアントのローカルストレージから商品コードを受け取る）
  productCodes: z.array(z.string().min(1)).max(20000).optional(),
  // ファイル種別: products(商品CSV・既定) / futureshopのサブCSV各種 /
  // Excelボタン相当のセット(option_set=オプション2種, variation_set_new/update=バリエーション4種(CFは3種)をZIPで)
  // CF固有: tag=商品タグ / image_alt=商品画像ALT / comment16=独自コメント16部分更新
  // futureshop以外の連携先は lib/mallCsv.ts の種別(連携先ごとに異なる)。連携先との組み合わせは generateRows で検証する
  fileType: z.string().regex(/^[a-z0-9_]+$/).optional(),
});

export type Filter = z.infer<typeof filterQuery>;

export function buildWhere(f: Filter): Prisma.ProductWhereInput {
  return {
    deletedAt: null,
    ...(f.productCodes && { productCode: { in: f.productCodes } }),
    ...(f.category && { category: f.category }),
    ...(f.categories && { category: { in: f.categories } }),
    ...(f.status && { status: f.status }),
    ...(f.makerId && { makerId: f.makerId }),
    AND: ledgerFilterWhere(f),
    ...((f.updatedFrom || f.updatedTo) && {
      updatedAt: {
        ...(f.updatedFrom && { gte: new Date(`${f.updatedFrom}T00:00:00+09:00`) }),
        ...(f.updatedTo && {
          lt: new Date(new Date(`${f.updatedTo}T00:00:00+09:00`).getTime() + 24 * 60 * 60 * 1000),
        }),
      },
    }),
    ...(f.q && {
      OR: [
        { productCode: { contains: f.q, mode: "insensitive" } },
        { name: { contains: f.q, mode: "insensitive" } },
        { modelNumber: { contains: f.q, mode: "insensitive" } },
        { janCode: { contains: f.q } },
        { variations: { some: { skuCode: { contains: f.q, mode: "insensitive" } } } },
      ],
    }),
  };
}

type ProductFull = Prisma.ProductGetPayload<{
  include: {
    maker: true;
    lightingAttrs: true;
    fanAttrs: true;
    variations: true;
    images: true;
    channelPrices: true;
    setComponents: true;
  };
}>;
type Variation = ProductFull["variations"][number];
type ChannelWithMaps = Prisma.ChannelGetPayload<{ include: { fieldMaps: true } }>;

// ---- source_expr の解決 ----
// - "const:xxx"            → リテラル
// - "func:xxx"             → 変換関数（下記）
// - "product.name" 等      → ドット区切りの属性参照
//   （product / variation / maker / lighting / fan が参照可）

const FUNCS: Record<
  string,
  (p: ProductFull, v: Variation, ch: ChannelWithMaps) => string | number | null
> = {
  // JAN: SKU優先、なければ商品
  jan: (p, v) => v.janCode ?? p.janCode,
  // 価格: channels.price_source に従う（channel_price=販路別価格を優先）
  price: (p, v, ch) => {
    if (ch.priceSource === "channel_price") {
      const cp = p.channelPrices.find((x) => x.channelId === ch.id);
      if (cp) return cp.price;
    }
    return v.price ?? p.totalPrice ?? p.sellingPrice;
  },
  // 在庫: channels.stock_sync_mode に従う（数量 or あり/なし）
  stock: (p, v, ch) => {
    if (ch.stockSyncMode === "AVAILABILITY") return v.stockQty > 0 ? 1 : 0;
    if (ch.stockSyncMode === "NONE") return "";
    return v.stockQty;
  },
  // バリエーション枝番の V01 形式（現行踏襲）
  variation_code: (_p, v) => `V${String(v.variationNo).padStart(2, "0")}`,
  // 表示/公開フラグ: 販売中のみ 1
  display_flag: (p) => (p.status === "ACTIVE" ? 1 : 0),
  // メイン画像ファイル名
  main_image: (p) =>
    p.images
      .filter((i) => i.imageType === "MAIN")
      .sort((a, b) => a.sortNo - b.sortNo)[0]?.fileName ?? "",
  tax_type: (p) => (p.taxType === "TAX_INCLUDED" ? "税込" : "税抜"),
  model_number: (p, v) => v.modelNumber ?? p.modelNumber,

  // ---- futureshop 商品CSV(FS_ccGoods 111列)用 ----
  // 現行VBAの再現(documents/01_調査/01_全体/04_現行VBA仕様_CSV出力.md §4.1)。
  // CF(シーリングファン)仕様を基準にし、PL(ペンダント/シーリングライト)は分岐。
  // 「TODO」の関数は並行出力比較で差分(A:未実装)として検出し順次実装する。

  // 未実装のプレースホルダ(空を出力)
  fs_todo: () => "",
  // コントロールカラム: 現行CFは台帳(FS_ControlCol)照合でn/u、PLはu固定。
  // TODO: product_channel_links の登録状態からn/u/dを判定する
  fs_control: () => "u",
  // ステータス: PL=0(掲載ON固定) / CF=空
  fs_status: (p) => (isPL(p) ? "0" : ""),
  fs_sale_from: (p) => (isPL(p) ? "" : "2012052000:00"),
  fs_sale_to: (p) => (isPL(p) ? "" : "2045040500:00"),
  fs_cool_flag: (p) => (isPL(p) ? "0" : ""),
  // PL版のみ0を出力し、CF版は空の列
  fs_pl_zero: (p) => (isPL(p) ? "0" : ""),
  // オススメ商品: CF=関連商品列に値があれば表示1+リスト(現行のSetオススメ商品*)。PLは0/空
  fs_recommend_flag: (p) => (isPL(p) ? "0" : p.relatedProducts ? "1" : ""),
  fs_recommend_list: (p) => (isPL(p) ? "" : (p.relatedProducts ?? "")),
  // 商品名: CF=現行の FS商品名(特徴語+商品名+メーカー名製シーリングファン[ライト]【商品名ID】。lib/fsCfGoods.ts)
  //         PL=「[取付タイプ] イメージ名 | [掲載用型番] メーカー名製ペンダントライト」
  fs_product_name: (p) => {
    if (!isPL(p)) return cfFsProductName(p);
    const maker = p.maker?.nameJp ?? "";
    // PL: [取付タイプ] イメージ名 | メーカー名製ペンダントライト(種別で語尾置換)
    const inst = p.lightingAttrs?.installationType;
    // VBA準拠: [取付] + (イメージ名あり→「イメージ名 | 」) + (掲載用型番が本体型番と違えば「掲載用型番 」) + メーカー名製…
    // イメージ名が空の商品は取込時に掲載用型番がnameへフォールバックしているため、name==掲載用型番なら「イメージ名なし」扱い
    const hasImageName = p.name !== p.displayModelNumber;
    const disp = p.displayModelNumber && p.displayModelNumber !== p.modelNumber ? `${p.displayModelNumber} ` : "";
    let name = `${inst ? `[${inst}] ` : ""}${hasImageName ? `${p.name} | ` : ""}${disp}${maker}${plSuffix(p)}`;
    if (plEos(p)) name = `【生産終了品】${name}`;
    return name;
  },
  // メイングループ: CF=FSカテゴリ用メーカー表記(Setメーカー名 iClass=10)。
  // PL=シートのメイングループ列(summaryに取込済み)を優先し、末尾スペース等はalias(fsGroupPl)で補正
  fs_main_group: (p) => {
    if (isPL(p)) {
      const aliases = p.maker?.aliases as Record<string, unknown> | null;
      const plGroup = aliases && typeof aliases.fsGroupPl === "string" ? aliases.fsGroupPl : null;
      return plGroup ?? p.summary ?? fsMakerGroup(p);
    }
    return cfMaker(p, 10);
  },
  // 優先度: CF=並び順番号+高さ(+生産終了10万)。
  // PL=Int(幅/50)*10000+(幅/50の小数部)*100+メーカー係数(makers.sort_level)*50(+生産終了50万)
  fs_sort_priority: (p) => {
    if (isPL(p)) {
      // 幅はセル生値(小数あり)。VBAはLong変数への代入で丸める(銀行丸め)
      const rawWidth = ((plExtra(p).sizeText ?? {}) as Record<string, unknown>).width;
      const w = rawWidth != null && rawWidth !== "" ? Number(rawWidth) : (p.widthMm ?? 0);
      const level = p.maker && p.maker.sortLevel < 100 ? p.maker.sortLevel : 0;
      const q = w / 50;
      let v = vbRound(Math.floor(q) * 10000 + (q - Math.floor(q)) * 100) + level * 50;
      if (plEos(p)) v += 500000;
      else if (plExtra(p).sheet === "other") v += 100000; // SORT_LEVEL_ETC(その他製品)
      return v;
    }
    return cfSortPriority(p);
  },
  // 本体価格: FS税設定(taxType)に従い税込/税別の販売価格を切捨て
  fs_sales_price: (p) => {
    const price = isPL(p)
      ? (p.totalPrice ?? p.sellingPrice) // PL: 合計商品価格(電球込み・税込)
      : p.taxType === "TAX_INCLUDED" ? (p.sellingPrice ?? p.totalPrice) : p.sellingPriceExTax;
    return price == null ? "" : Math.floor(price);
  },
  // 定価: オープン価格(null)または定価<=販売価格 → -1(非表示)
  fs_list_price: (p) => {
    const list = p.taxType === "TAX_INCLUDED" || isPL(p) ? p.listPriceInTax : p.listPriceExTax;
    const selling = isPL(p)
      ? (p.totalPrice ?? p.sellingPrice)
      : p.taxType === "TAX_INCLUDED" ? (p.sellingPrice ?? p.totalPrice) : p.sellingPriceExTax;
    if (list == null || list <= 0) return -1;
    if (selling != null && Math.floor(list) <= Math.floor(selling)) return -1;
    return Math.floor(list);
  },
  // 消費税: PL=1固定(常に税込) / CF=税設定で1(税込)/0(税別)
  fs_tax_setting: (p) => (isPL(p) ? "1" : p.taxType === "TAX_INCLUDED" ? "1" : "0"),
  // 送料パターン: CF=販売価格1万円以上→3(全国一律送料無料)/個別設定/既定1。PL=0固定
  fs_postage_pattern: (p) => {
    if (isPL(p)) return "0";
    const price = p.sellingPrice ?? p.totalPrice ?? 0;
    if (price >= 10000) return "3";
    return p.fsShippingPattern || "1";
  },
  // 在庫管理: PL=1固定(Variationモード運用) / CF=バリエーションあり or 生産終了→1
  // 在庫管理: PL=シートA1のモードで切替(Optionモード=生産終了のみ1 / Variationモード=1) / CF=バリエーションあり or 生産終了→1
  fs_stock_control: (p) => {
    if (!isPL(p)) return cfStockControl(p);
    return plOptionMode(p) ? (plEos(p) ? "1" : "0") : "1";
  },
  // 現在在庫数: CF=空。PL=Optionモードは0 / Variationモードは生産終了0・通常1000
  fs_current_stock: (p) => {
    if (!isPL(p)) return "";
    if (plOptionMode(p)) return "0";
    return plEos(p) ? "0" : "1000";
  },
  fs_variation_axis: (p) => (isPL(p) ? "" : cfVariationAxis(p)),
  // ステータス(他社サービス): PL=0固定(生産終了でもOFFにしない現行仕様) /
  // CF=生産終了 or 入荷待ち文言つき在庫切れ→1(掲載OFF)
  fs_other_service_status: (p) => (isPL(p) ? "0" : cfOtherServiceStatus(p)),
  // JANコード: 13桁を全角化(現行のJANコードWide)
  fs_jan_wide: (p, v) => {
    if (!isPL(p)) return cfJanWide(p);
    const jan = (v.janCode ?? p.janCode ?? "").replace(/[',\s-]/g, "");
    if (!jan) return "";
    return jan.slice(0, 13).replace(/[0-9]/g, (d) => String.fromCharCode(d.charCodeAt(0) + 0xfee0));
  },
  fs_layout_name: (p) => {
    if (!isPL(p)) return "";
    // PL: fazoo延長保証(129列○)の有無で切替(現行のレイアウト割当名関数)。その他別管理一覧はオプション品
    const base = plExtra(p).sheet === "other" ? "オプション品" : "バリエーション";
    return p.warranty === "○" ? base : `${base}(3年保証無し)`;
  },
  fs_page_name: (p) => {
    if (isPL(p)) {
      // PL(VBA準拠): ○行の型番を「型番+半角スペース」で連結し、メーカー名製ペンダントライト | {% shop.name %} を後置。
      // Shift_JISで100バイト以上なら「| {% shop.name %}」を" "に置換(直前のスペースが残り末尾2スペースになる)。
      // それでも100バイト以上なら型番部をメイン行の型番のみ(後置スペースなし)にする
      const models = p.variations
        .filter((v) => v.listed && v.modelNumber)
        .map((v) => `${v.modelNumber} `)
        .join("");
      const maker = p.maker?.nameJp ?? "";
      let base = `${maker}${plPageSuffix(p)} | {% shop.name %}`;
      if (sjisLen(models + base) >= 100) base = base.replace("| {% shop.name %}", " ");
      let head = models;
      if (sjisLen(models + base) >= 100) {
        head =
          p.variations.find((v) => v.isRepresentative)?.modelNumber ??
          p.variations.find((v) => v.modelNumber)?.modelNumber ??
          "";
      }
      return head + base;
    }
    // CF(VBA準拠): {% product.name %}｜{% shop.name %} + 型番連結(価格統制○とMinkaAire(IM)は付けない)。
    // 全角スペース→半角、半角2連→1、Shift_JIS 100バイト以上で｜{% shop.name %}→" "、なお超過は個別カット
    const models = p.priceControlled || p.maker?.makerCode === "IM" ? "" : cfModelConcat(p);
    let page = `{% product.name %}｜{% shop.name %}${models}`;
    page = page.replace(/\u3000/g, " ").replace(/  /g, " ");
    if (sjisLen(page) >= 100) page = page.replace("｜{% shop.name %}", " ");
    if (sjisLen(page) >= 100) {
      page = page.replace(" + LLD4000MLCE1 / LLD4000MVCE1 / LLD4000MNCE1", "");
      page = page.replace(" + LLD3020MLCE1 / LLD3020MVCE1 / LLD3020MNCE1", "");
    }
    return page;
  },
  fs_keywords: (p) => {
    if (isPL(p)) return `${p.productCode},${p.maker?.nameJp ?? ""},ペンダントライト`;
    return cfPageKeywords(p);
  },
  fs_description: (p) => {
    const maker = p.maker?.nameJp ?? "";
    if (isPL(p)) {
      return `${maker}製 ${p.productCode}の商品詳細ページです。ペンダントライト・ダイニング照明選びならファズーにおまかせ。専門店として選びやすく豊富な品揃え！もちろん設置方法や取り付け工事まで丁寧にサポートします。`;
    }
    return cfDescription(p);
  },
  // 商品説明(大): CF=「型番 メーカー英字 メーカー和名 商品コード」/ PL=空
  fs_description_large: (p) => (isPL(p) ? "" : cfDescriptionLarge(p)),
  // 取消線: CF=定価がオープン価格(0)なら0 / PL=1固定
  fs_strike: (p) => (isPL(p) ? "1" : cfStrikeThrough(p)),
  // 外部連携任意項目: CF=外部用キャッチコピー / PL=空
  fs_catch_copy: (p) => (isPL(p) ? "" : cfExternalCatchCopy(p)),
};

// 独自コメント(1)〜(20)。CF: 機能削除済みの枠は固定コメント、(4)(11)〜(16)(20)はHTML生成(TODO)。
// PL: (1)=メーカー・型番span、(2)〜(9)=HTML生成(TODO)、(10)〜(19)=半角スペース1文字、(20)=画像ALT文字列
const CF_FIXED_COMMENTS = new Set([1, 2, 3, 5, 6, 7, 8, 9, 10, 18, 19]);
// 現行VBAはHTMLを vbNewLine(Windows=CRLF) で組み立てる。生成側は\nで書き、出力時にCRLFへ揃える
function toCrlf(s: string): string {
  return s.replace(/\r?\n/g, "\r\n");
}
function fsComment(p: ProductFull, n: number): string {
  return isPL(p) ? toCrlf(fsCommentPl(p, n)) : fsCommentCf(p, n);
}
function fsCommentPl(p: ProductFull, n: number): string {
  if (n === 1) {
    return `<span class="pro_maker">${p.maker?.nameEn ?? ""}</span><span class="pro_fazoono">${p.productCode}</span>`;
  }
  if (n === 2) return plComment02(p);
  if (n === 3) return plComment03(p);
  if (n === 4) return plComment04(p);
  if (n === 5) return plComment05(p);
  if (n === 6) return plComment06(p);
  if (n === 7) return plComment07(p);
  if (n === 8) return plComment08(p);
  if (n === 9) return plComment09(p);
  if (n >= 10 && n <= 19) return " ";
  if (n === 20) return altBase(p); // 現行のSetImgAlt
  return "";
}
function fsCommentCf(p: ProductFull, n: number): string {
  if (CF_FIXED_COMMENTS.has(n)) {
    return `<!-- ------------独自コメント（${String(n).padStart(2, "0")}）---------- -->`;
  }
  if (n === 4) return cfComment04(p);
  if (n === 11) return cfComment11(p);
  if (n === 12) return cfComment12(p, cfModelConcat(p));
  if (n === 13) return cfComment13(p);
  if (n === 14) return cfComment14(p, cfModelConcat(p));
  if (n === 15) return cfComment15(p);
  if (n === 16) return cfComment16(p);
  if (n === 17) return cfComment17(p);
  return ""; // (4)(11)〜(16)(20): HTML生成(TODO)
}
for (let n = 1; n <= 20; n++) {
  FUNCS[`fs_comment_${n}`] = (p) => fsComment(p, n);
}

// PL系の種別語尾(現行のFS商品名: 商品種別でペンダントライト部分を置換)
const PL_ITEM_SUFFIX: Record<string, string> = {
  PL: "製ペンダントライト",
  CL: "製シーリングライト",
  LR: "製ライティングレール",
  AC: "製オプション",
  OP: "製",
  CF: "製シーリングファン",
};
function plSuffix(p: ProductFull): string {
  const itemType = (p.extra as Record<string, unknown> | null)?.itemType;
  if (typeof itemType === "string" && PL_ITEM_SUFFIX[itemType]) return PL_ITEM_SUFFIX[itemType];
  switch (p.category) {
    case "CEILING_LIGHT":
      return "製シーリングライト";
    case "CEILING_FAN":
      return "製シーリングファン";
    case "OTHER":
      return "製";
    default:
      return "製ペンダントライト";
  }
}

// PLの行単位のFS商品名(現行のFS商品名(lRow)=MakeProductName(lRow))。バリエーション詳細登録の商品名に使う。
// 取付タイプ・イメージ名・掲載用型番・生産終了は行ごとの値で組み立てる
function fsRowProductName(p: ProductFull, v: Variation): string {
  const inst = v.rowInstallType ? `[${v.rowInstallType}] ` : "";
  const imageName = v.rowName ? `${v.rowName} | ` : "";
  const disp = v.rowDisplayModel && v.rowDisplayModel !== v.modelNumber ? `${v.rowDisplayModel} ` : "";
  const name = `${inst}${imageName}${disp}${p.maker?.nameJp ?? ""}${plSuffix(p)}`;
  return v.eosFlag ? `【生産終了品】${name}` : name;
}

// FSカテゴリ・グループ用メーカー表記(例: ダルトン／DULTON)。makers.aliases.fsGroup に持つ
function fsMakerGroup(p: ProductFull): string {
  const aliases = p.maker?.aliases as Record<string, unknown> | null;
  const fsGroup = aliases && typeof aliases.fsGroup === "string" ? aliases.fsGroup : null;
  if (fsGroup) return fsGroup;
  if (!p.maker) return "";
  return p.maker.nameEn ? `${p.maker.nameJp}／${p.maker.nameEn}` : p.maker.nameJp;
}

// 現行VBAの「型番品番」相当: 組み合わせ型番 → 本体 → ファン → ライト → パイプ…の優先順で最初の型番
const MODEL_ROLE_ORDER = ["BODY", "FAN", "LIGHT", "PIPE", "FLANGE", "REMOTE", "BLADE", "OPTION"];
function fsModel(p: ProductFull): string {
  if (p.modelNumber) return p.modelNumber;
  if (p.combinationModel) return p.combinationModel;
  for (const role of MODEL_ROLE_ORDER) {
    const c = p.setComponents.find((x) => x.role === role && x.componentModel);
    if (c) return c.componentModel;
  }
  return p.variations.find((v) => v.modelNumber)?.modelNumber ?? "";
}
// フォームの商品名: CF取込では実際の商品名がsummary側に入る(nameは内部ラベル)
function fsBaseName(p: ProductFull): string {
  return isPL(p) ? p.name : (p.summary || p.name);
}

// Shift_JIS相当のバイト長(全角2バイト換算。現行VBAのLenB(StrConv(vbFromUnicode))相当)
function sjisLen(s: string): number {
  let n = 0;
  for (const ch of s) n += ch.charCodeAt(0) > 0xff ? 2 : 1;
  return n;
}

// PLブック系か(出力仕様の分岐)。PLブックの商品コードは「XX-9999…」形式で、
// ブック内のシーリングファン商品もPL版マクロの仕様で出力される(カテゴリでは判定しない)
function isPL(p: ProductFull): boolean {
  return /^[A-Z]+-\d/.test(p.productCode);
}
// VBAの数値→Long変換(CLng)の丸め: 0.5ちょうどは偶数側へ(銀行丸め)
function vbRound(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (Math.abs(d - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
}
function plExtra(p: ProductFull): Record<string, unknown> {
  return (p.extra ?? {}) as Record<string, unknown>;
}
// シートA1セルが「Optionモード」(その他別管理一覧FS)
function plOptionMode(p: ProductFull): boolean {
  return plExtra(p).sheetMode === "Optionモード";
}
// PLの生産終了判定: 現行VBAは親(代表)行のE列「販売終了」= ○ で判定する
function plEos(p: ProductFull): boolean {
  return (p.variations.find((v) => v.isRepresentative) ?? p.variations[0])?.eosFlag ?? false;
}
function isDiscontinued(p: ProductFull): boolean {
  return p.status === "DISCONTINUED" || p.status === "DISCONTINUED_IN_STOCK" || p.status === "HIDDEN";
}

function resolveExpr(
  expr: string,
  p: ProductFull,
  v: Variation,
  ch: ChannelWithMaps
): string {
  if (expr.startsWith("const:")) return expr.slice(6);
  if (expr.startsWith("func:")) {
    const fn = FUNCS[expr.slice(5)];
    if (!fn) return `#未実装:${expr}`;
    const result = fn(p, v, ch);
    return result == null ? "" : String(result);
  }
  const ctx: Record<string, unknown> = {
    product: p,
    variation: v,
    maker: p.maker,
    lighting: p.lightingAttrs,
    fan: p.fanAttrs,
  };
  let cur: unknown = ctx;
  for (const key of expr.split(".")) {
    if (cur == null || typeof cur !== "object") return "";
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur == null ? "" : String(cur);
}

function csvField(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

type ExportProgress = (phase: string, processed: number, total: number) => void;

// 楽天・Yahoo PL(台帳の行から作る GAS の移植)は対象ブックを種別(PL/CF)で決める(商品コードの形式で判定)。
// 画面のタブのカテゴリ条件は使わない
function ledgerWhere(f: Filter): Prisma.ProductWhereInput {
  const { category: _c, categories: _cs, ...rest } = f;
  return buildWhere(rest);
}

export async function generateRows(f: Filter, onProgress?: ExportProgress) {
  onProgress?.("商品データ読み込み中", 0, 0);
  const channel = await prisma.channel.findUniqueOrThrow({
    where: { id: f.channelId },
    include: { fieldMaps: { orderBy: { outputColNo: "asc" } } },
  });
  // 楽天: 現行の楽天スプレッドシート(GAS)の移植(lib/rakuten/)。台帳の行から作る。プレビューでは SKU を保存しない
  if (channel.code === "rakuten" && f.fileType && f.fileType !== "products") {
    const spec = findRakutenFileType(f.fileType);
    if (!spec) {
      throw Object.assign(new Error(`この連携先では出力できないファイル種別です: ${f.fileType}`), { status: 400 });
    }
    const rakuten = await generateRakutenCsv(spec.key, ledgerWhere(f), {
      persist: false,
      keepRows: 5, // プレビューは先頭5行。件数は rakuten.total
      onProgress: (n) => onProgress?.("生成中", n, 0),
    });
    const rows = rakuten.rows.map((r) => Array.from(r, (v) => (v == null ? "" : String(v))));
    return { channel, header: rakuten.header, rows, fileType: f.fileType, ledgerTotal: rakuten.total };
  }
  // Yahoo PL: 現行の Yahoo(PL)スプレッドシート(GAS)の移植(lib/yahoo/)。台帳の行から作る
  const yahooPl = channel.code === "yahoo" ? findYahooPlFileType(f.fileType) : undefined;
  if (yahooPl) {
    const r = await generateYahooPlCsv(yahooPl.key, ledgerWhere(f), {
      keepRows: 5,
      onProgress: (n) => onProgress?.("生成中", n, 0),
    });
    const rows = r.rows.map((row) => Array.from(row, (v) => (v == null ? "" : String(v))));
    return { channel, header: r.header, rows, fileType: f.fileType, ledgerTotal: r.total };
  }
  // futureshop以外の連携先のファイル種別(lib/mallCsv.ts)。対象ブックの商品をシート順で渡す
  if (f.fileType && f.fileType !== "products" && channel.code !== "futureshop") {
    const spec = findMallFileSpec(channel.code, f.fileType);
    if (!spec) {
      throw Object.assign(new Error(`この連携先では出力できないファイル種別です: ${f.fileType}`), { status: 400 });
    }
    const all = (await prisma.product.findMany({
      where: buildWhere(f),
      include: {
        maker: true,
        lightingAttrs: true,
        fanAttrs: true,
        variations: { orderBy: { variationNo: "asc" } },
        images: true,
        channelPrices: true,
        setComponents: true,
      },
      orderBy: [{ sheetRow: "asc" }, { id: "asc" }],
    })) as ProductFull[];
    const targets = spec.book === "ANY" ? all : all.filter((p) => isPL(p) === (spec.book === "PL"));
    onProgress?.("生成中", 0, targets.length);
    const rows = await spec.generate(targets, {
      channel,
      isPL,
      func: (name, p, v) => {
        const fn = FUNCS[name];
        const r = fn ? fn(p, v, channel) : null;
        return r == null ? "" : String(r);
      },
    });
    onProgress?.("生成中", targets.length, targets.length);
    return { channel, header: spec.header, rows, fileType: f.fileType, mallSpec: spec };
  }
  // futureshopサブCSV(PLのオプション/バリエーション各種/グループひもづけ)。行はシート順(sheetRow)
  if (f.fileType && f.fileType !== "products") {
    if (
      ![...FS_SUB_FILE_TYPES, ...FS_CF_ONLY_FILE_TYPES].includes(f.fileType as never) ||
      channel.code !== "futureshop"
    ) {
      throw Object.assign(new Error(`この連携先では出力できないファイル種別です: ${f.fileType}`), { status: 400 });
    }
    const fileType = f.fileType as FsSubFileType;
    const subProducts = (await prisma.product.findMany({
      where: buildWhere(f),
      include: {
        maker: true,
        lightingAttrs: true,
        fanAttrs: true,
        variations: { orderBy: { variationNo: "asc" } },
        images: true,
        channelPrices: true,
        setComponents: true,
      },
      orderBy: [{ sheetRow: "asc" }, { id: "asc" }],
    })) as ProductFull[];
    // CFブック(商品コードがPL形式でない)の商品が含まれていればCF版で生成(PL形式の商品は除く)。
    // ヘッダー・ファイル名・分割件数もCF用(subMeta)を返す
    const cfs = subProducts.filter((p) => !isPL(p) && p.sheetRow != null);
    const cfOnly = (FS_CF_ONLY_FILE_TYPES as readonly string[]).includes(f.fileType);
    if (cfs.length > 0 || cfOnly) {
      if (!isCfSubFileType(f.fileType)) {
        throw Object.assign(new Error("このファイル種別はシーリングファン(CF)では出力しません"), { status: 400 });
      }
      const cfType = f.fileType;
      const subMeta = { book: "CF" as const, fileBase: FS_CF_SUB_FILE_NAMES[cfType], splitRows: FS_CF_SUB_SPLIT_ROWS[cfType] };
      onProgress?.("生成中", 0, cfs.length);
      if (cfType === "comment16") {
        // 独自コメント16部分更新: 商品CSVと同じ列(CFは「商品URL」列なし)で、決まった列だけ商品CSVの列関数で値を入れる
        const maps = channel.fieldMaps.filter((m) => m.outputHeader !== "商品URL");
        const header = maps.map((m) => m.outputHeader);
        const rows = cfComment16Targets(cfs).map((p) => {
          const v = p.variations.find((x) => x.isRepresentative) ?? p.variations[0];
          return maps.map((m) =>
            CF_COMMENT16_COLUMNS.has(m.outputHeader) && v ? resolveExpr(m.sourceExpr, p, v, channel) : ""
          );
        });
        onProgress?.("生成中", cfs.length, cfs.length);
        return { channel, header, rows, fileType, subMeta };
      }
      const header = fsCfSubCsvHeader(cfType);
      const rows = generateFsCfSubCsv(cfType, cfs);
      onProgress?.("生成中", cfs.length, cfs.length);
      return { channel, header, rows, fileType, subMeta };
    }
    // PLのオプション(FS_goodsOptionPrice)は現在使っていない(業務確認 No.19)
    if (fileType === "option_basic" || fileType === "option_select") {
      throw Object.assign(new Error("ペンダントライトのオプションCSVは現在使っていないため出力しません"), { status: 400 });
    }
    const pls = subProducts.filter((p) => isPL(p) && p.sheetRow != null);
    onProgress?.("生成中", 0, pls.length);
    const header = fsSubCsvHeader(fileType);
    const rows = generateFsSubCsv(fileType, pls, fsRowProductName);
    onProgress?.("生成中", pls.length, pls.length);
    const subMeta = { book: "PL" as const, fileBase: FS_SUB_FILE_NAMES[fileType], splitRows: FS_SUB_SPLIT_ROWS[fileType] };
    return { channel, header, rows, fileType, subMeta };
  }
  if (channel.fieldMaps.length === 0) {
    throw Object.assign(new Error("この連携先の列定義（channel_field_maps）が未登録です"), {
      status: 400,
    });
  }
  const products = await prisma.product.findMany({
    where: buildWhere(f),
    include: {
      maker: true,
      lightingAttrs: true,
      fanAttrs: true,
      variations: { orderBy: { variationNo: "asc" } },
      images: true,
      channelPrices: true,
      setComponents: true,
    },
    orderBy: { productCode: "asc" },
  });

  // PLの独自コメント(8)用: 現行の関連範囲は「メーカーID+通番が同じ"シート行"の連続」。
  // 子バリエーション行もIDセルの有無で範囲の連続/断絶に効くため、行単位の仮想シートを組み立てて範囲を求める
  if (channel.code === "futureshop") {
    const allPl = await prisma.product.findMany({
      where: { deletedAt: null, sheetRow: { not: null } },
      orderBy: [{ sheetRow: "asc" }, { id: "asc" }],
      select: {
        productCode: true,
        name: true,
        category: true,
        displayModelNumber: true,
        sheetRow: true,
        extra: true,
        lightingAttrs: { select: { installationType: true } },
        images: { where: { imageType: "MAIN" }, orderBy: { sortNo: "asc" }, take: 1 },
        variations: {
          select: { variationNo: true, listed: true, eosFlag: true, relKey: true, isRepresentative: true, imageName: true },
          orderBy: { variationNo: "asc" },
        },
      },
    });
    const pls = allPl.filter((g) => /^[A-Z]+-\d/.test(g.productCode));
    const meta = new Map<string, PlRelated>();
    // img: 行のメイン画像1(関連商品の画像は範囲内で最初に掲載される行の画像)
    type SheetRow = { code: string; relKey: string; listed: boolean; eos: boolean; img: string | null };
    const sheet: SheetRow[] = [];
    const repIndex = new Map<string, number>();
    for (const g of pls) {
      meta.set(g.productCode, {
        productCode: g.productCode,
        name: g.name,
        category: g.category,
        displayModelNumber: g.displayModelNumber,
        installationType: g.lightingAttrs?.installationType ?? null,
        mainImage: g.images[0]?.fileName ?? null,
        extra: g.extra,
      });
      const vars = g.variations.length > 0 ? g.variations : [{ variationNo: 1, listed: true, eosFlag: false, relKey: null, isRepresentative: true, imageName: null }];
      for (const v of vars) {
        // 範囲展開の起点は代表行(なければ商品の先頭行)
        if (v.isRepresentative) repIndex.set(g.productCode, sheet.length);
        sheet.push({ code: g.productCode, relKey: v.relKey ?? "", listed: v.listed, eos: v.eosFlag, img: v.imageName });
      }
      if (!repIndex.has(g.productCode)) {
        repIndex.set(g.productCode, sheet.length - vars.length);
      }
      // データ行直後のIDだけ入ったテンプレート行(取込時にID値を記録)を範囲判定用に再現
      const tmplKey = (g.extra as Record<string, unknown> | null)?.plTemplateRelKey;
      if (typeof tmplKey === "string" && tmplKey) {
        sheet.push({ code: "", relKey: tmplKey, listed: false, eos: false, img: null });
      }
    }
    const map = new Map<string, PlRelated[]>();
    for (const [code, idx] of repIndex) {
      const key = sheet[idx].relKey;
      let s0 = idx;
      let e0 = idx;
      while (s0 > 0 && sheet[s0 - 1].relKey === key) s0--;
      while (e0 < sheet.length - 1 && sheet[e0 + 1].relKey === key) e0++;
      if (s0 === e0) continue; // 範囲1行 → ブロックなし
      const items: PlRelated[] = [];
      let prev = "";
      for (let i = s0; i <= e0; i++) {
        const r = sheet[i];
        if (!r.listed || r.eos) continue;
        if (r.code === prev) continue; // 掲載済み(連続行)スキップ
        prev = r.code;
        const m = meta.get(r.code);
        if (m) items.push(r.img ? { ...m, mainImage: r.img } : m);
      }
      map.set(code, items);
    }
    setPlRelated(map);
    // CFの独自コメント(13)用: 画像の縦横px(現行 CheckImageInfo)を対象商品分まとめてロード
    const cfImgNames = [...new Set(products.flatMap((p) => cfImageFileNames(p)))];
    const cfImgRows = cfImgNames.length
      ? await prisma.imageFile.findMany({ where: { fileName: { in: cfImgNames } } })
      : [];
    setCfImageSizes(new Map(cfImgRows.map((r) => [r.fileName, { width: r.width, height: r.height }])));
  }

  // futureshopの商品CSVは現行仕様どおり商品単位1行(バリエーションは別CSV群で表現)。他連携先はSKU単位
  const perProduct = channel.code === "futureshop";
  // futureshopは商品登録フラグ○の行がある商品のみ(現行の「登録フラグ○の行だけ処理」)
  const targets = perProduct ? products.filter((p) => p.variations.some((v) => v.listed)) : products;
  // CFブック版のFS_ccGoodsシートには「商品URL」列が無い(PL版のみ112列)。CF商品だけの出力では外す
  const fieldMaps =
    perProduct && targets.length > 0 && !targets.some(isPL)
      ? channel.fieldMaps.filter((m) => m.outputHeader !== "商品URL")
      : channel.fieldMaps;
  const header = fieldMaps.map((m) => m.outputHeader);
  const rows: string[][] = [];
  let done = 0;
  onProgress?.("生成中", 0, targets.length);
  for (const p of targets) {
    const targets = perProduct
      ? [p.variations.find((v) => v.isRepresentative) ?? p.variations[0]]
      : p.variations;
    for (const v of targets) {
      if (!v) continue;
      rows.push(fieldMaps.map((m) => resolveExpr(m.sourceExpr, p, v, channel)));
    }
    done++;
    if (done % 100 === 0) {
      onProgress?.("生成中", done, targets.length);
      // 進捗ポーリングに応答できるようイベントループへ譲る
      await new Promise((r) => setImmediate(r));
    }
  }
  onProgress?.("生成中", targets.length, targets.length);
  return { channel, header, rows };
}

import type { Request, Response, NextFunction } from "express";

// GET はクエリ、POST はボディ（productCodes 等の大きな条件はPOSTで受ける）
function parseFilter(req: Request): Filter {
  return filterQuery.parse(req.method === "POST" ? req.body : req.query);
}

// プレビュー（先頭N行をJSONで返す）
async function handlePreview(req: Request, res: Response, next: NextFunction) {
  try {
    const f = parseFilter(req);
    const result = await generateRows(f);
    const { channel, header, rows } = result;
    res.json({
      channel: { code: channel.code, name: channel.name, charset: channel.charset },
      header,
      rows: rows.slice(0, 5),
      total: "ledgerTotal" in result ? result.ledgerTotal : rows.length,
      // 分割目安: サブCSVは種別ごとの件数(PL/CFで異なる。subMeta)、他連携先は種別定義、商品CSVはchannels.split_rows
      splitRows: subMetaOf(result)?.splitRows ?? mallSpecOf(result)?.splitRows ?? channel.splitRows,
    });
  } catch (e) {
    next(e);
  }
}
exportsRouter.get("/preview", handlePreview);
exportsRouter.post("/preview", handlePreview);

// CSVダウンロード
async function handleCsv(req: Request, res: Response, next: NextFunction) {
  try {
    const f = parseFilter(req);
    if (findRakutenFileType(f.fileType) || findYahooPlFileType(f.fileType)) {
      // 楽天・Yahoo PL は新規 SKU の保存・エラー一覧の同梱があるため POST /download で出す
      return res.status(400).json({ error: "楽天・Yahoo PL の CSV は POST /api/exports/download で出力してください" });
    }
    const result = await generateRows(f);
    const { channel, header, rows } = result;
    const mallSpec = mallSpecOf(result);
    if (mallSpec) {
      // 他連携先: 種別定義の形式(区切り・クォート・文字コード・拡張子)。分割されるときはZIP
      const files = buildMallFiles(mallSpec, rows, timeStamp14());
      const one = files.length === 1;
      const name = one ? files[0].name : `${mallSpec.fileName(timeStamp14(), null)}.zip`;
      res.setHeader("Content-Type", one ? mallContentType(mallSpec) : "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="export.${one ? mallSpec.format.extension : "zip"}"; filename*=UTF-8''${encodeURIComponent(name)}`);
      res.send(one ? files[0].body : await zipFiles(files));
      return;
    }

    const text =
      [header.map(csvField).join(","), ...rows.map((r) => r.map(csvField).join(","))].join(
        "\r\n"
      ) + "\r\n";

    const stamp = new Date()
      .toLocaleString("sv-SE", { timeZone: "Asia/Tokyo" })
      .replace(/[-: ]/g, "")
      .slice(0, 12);
    // 日本語ファイル名はHTTPヘッダに直接入れられないためRFC5987(filename*)で渡す
    const meta = subMetaOf(result);
    const isSub = !!meta;
    const filename = meta
      ? `${meta.fileBase}_${stamp}.csv`
      : `${channel.code}_products_${stamp}.csv`;
    const asciiName = isSub ? `fs_${f.fileType}_${stamp}.csv` : filename;
    const dispo = `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`;

    if (channel.charset === "SHIFT_JIS") {
      res.setHeader("Content-Type", "text/csv; charset=Shift_JIS");
      res.setHeader("Content-Disposition", dispo);
      res.send(iconv.encode(text, "Shift_JIS"));
    } else {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", dispo);
      res.send("\uFEFF" + text);
    }
  } catch (e) {
    next(e);
  }
}
exportsRouter.get("/csv", handleCsv);
exportsRouter.post("/csv", handleCsv);

// ============ ファイル出力(1リクエストで生成して返す) ============
// Cloud Run は応答を返した後のバックグラウンド処理に CPU を割り当てないため、生成はリクエストの中で行う
// (全種とも数秒で終わる。documents/03_設計/01_全体/06_連携エンジン・インフラ設計.md)。
// ExportJob は生成処理(runExportJob)の結果の入れ物として使う
type ExportJob = {
  id: string;
  status: "RUNNING" | "DONE" | "ERROR";
  phase: string;
  processed: number;
  total: number;
  filename?: string;
  contentType?: string;
  body?: Buffer;
  error?: string;
  errors?: string[]; // データ不備の一覧(ExportDataError)
  startedAt: number;
};

// Excelボタン相当のセット出力(1ボタン=複数CSVをZIPで)
const FS_SET_TYPES: Record<string, { members: FsSubFileType[]; zipName: string }> = {
  option_set: {
    members: ["option_basic", "option_select"],
    zipName: "PL_FSオプション",
  },
  variation_set_new: {
    members: ["variation_choice_new", "variation_detail", "variation_stock", "variation_price"],
    zipName: "PL_FSバリエーション_new",
  },
  variation_set_update: {
    members: ["variation_choice_update", "variation_detail", "variation_stock", "variation_price"],
    zipName: "PL_FSバリエーション_update",
  },
};

// サブCSVの分割件数は種別ごとにFS_SUB_SPLIT_ROWS(999/カテゴリ5000)。商品CSVはchannels.split_rows=700
// CF(シーリングファン)のサブCSVはFS_CF_SUB_SPLIT_ROWS。generateRowsが返すsubMeta(ファイル名・分割件数)を使う
// CFのバリエーションセットは価格CSVなし(現行CFは選択肢登録・詳細登録・在庫の3種)。ZIP名もPL_接頭辞なし
type GenerateResult = Awaited<ReturnType<typeof generateRows>>;
function mallSpecOf(r: GenerateResult): MallFileSpec | undefined {
  return "mallSpec" in r ? r.mallSpec : undefined;
}
// 他連携先のファイル名用タイムスタンプ yyyymmddHHMMSS(JST)
function timeStamp14(): string {
  return new Date().toLocaleString("sv-SE", { timeZone: "Asia/Tokyo" }).replace(/[-: ]/g, "").slice(0, 14);
}
async function zipFiles(files: Array<{ name: string; body: Buffer }>): Promise<Buffer> {
  const zip = new JSZip();
  for (const x of files) zip.file(x.name, x.body);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
function subMetaOf(r: GenerateResult): { book: "PL" | "CF"; fileBase: string; splitRows: number } | undefined {
  return "subMeta" in r ? r.subMeta : undefined;
}

export function buildCsvText(header: string[], rows: string[][]): string {
  return (
    [header.map(csvField).join(","), ...rows.map((r) => r.map(csvField).join(","))].join("\r\n") +
    "\r\n"
  );
}
export function encodeCsv(sjis: boolean, text: string): Buffer {
  return sjis ? iconv.encode(text, "Shift_JIS") : Buffer.from("\uFEFF" + text, "utf8");
}
// 分割: limit超過時のみ分割し、各ファイルにヘッダー行を付ける(現行のSaveCopySheetFutureShopCSVと同じ)
function splitRowChunks(rows: string[][], limit: number | null | undefined): string[][][] {
  if (!limit || rows.length <= limit) return [rows];
  const chunks: string[][][] = [];
  for (let i = 0; i < rows.length; i += limit) chunks.push(rows.slice(i, i + limit));
  return chunks;
}
// 分割時はファイル名に _1.._N を付ける(単一なら無印)
function chunkFileNames(base: string, count: number): string[] {
  if (count <= 1) return [`${base}.csv`];
  return Array.from({ length: count }, (_, i) => `${base}_${i + 1}.csv`);
}

async function runExportJob(job: ExportJob, f: Filter) {
  try {
    const stamp = new Date()
      .toLocaleString("sv-SE", { timeZone: "Asia/Tokyo" })
      .replace(/[-: ]/g, "")
      .slice(0, 12);
    // 他連携先のセット(ボタン1回分の複数ファイル)・単体ファイル
    const channelCode = (await prisma.channel.findUniqueOrThrow({ where: { id: f.channelId } })).code;
    // 楽天: CSV(normal-item)。出力できなかった行・警告があれば一覧と一緒に ZIP にする。新規 SKU はここで保存する
    const rakutenSpec = channelCode === "rakuten" ? findRakutenFileType(f.fileType) : undefined;
    if (rakutenSpec) {
      const result = await generateRakutenCsv(rakutenSpec.key, ledgerWhere(f), {
        persist: true,
        encoding: "Shift_JIS",
        onProgress: (n) => {
          job.phase = "生成中";
          job.processed = n;
        },
      });
      const stamp14 = timeStamp14();
      const csv = { name: rakutenCsvFileName(stamp14), body: result.body! };
      const extra: Array<{ name: string; body: Buffer }> = [];
      if (result.errors.length) extra.push({ name: "errors.txt", body: buildRakutenReport(result.errors) });
      if (result.warnings.length) extra.push({ name: "warnings.txt", body: buildRakutenReport(result.warnings) });
      if (extra.length === 0) {
        job.body = csv.body;
        job.contentType = "text/csv; charset=Shift_JIS";
        job.filename = csv.name;
      } else {
        job.body = await zipFiles([csv, ...extra]);
        job.contentType = "application/zip";
        job.filename = `${rakutenSpec.key}_${stamp14}.zip`;
      }
      job.status = "DONE";
      job.phase = "完了";
      return;
    }
    // Yahoo PL: CSV(data_add_pl 等)。出力しなかった行・警告があれば一覧と一緒に ZIP にする
    const yahooPlSpec = channelCode === "yahoo" ? findYahooPlFileType(f.fileType) : undefined;
    if (yahooPlSpec) {
      const result = await generateYahooPlCsv(yahooPlSpec.key, ledgerWhere(f), {
        encoding: "Shift_JIS",
        onProgress: (n) => {
          job.phase = "生成中";
          job.processed = n;
        },
      });
      const stamp14 = timeStamp14();
      const csv = { name: yahooPlCsvFileName(yahooPlSpec.key, stamp14), body: result.body! };
      const extra: Array<{ name: string; body: Buffer }> = [];
      if (result.errors.length) extra.push({ name: "errors.txt", body: buildRakutenReport(result.errors) });
      if (result.warnings.length) extra.push({ name: "warnings.txt", body: buildRakutenReport(result.warnings) });
      if (extra.length === 0) {
        job.body = csv.body;
        job.contentType = "text/csv; charset=Shift_JIS";
        job.filename = csv.name;
      } else {
        job.body = await zipFiles([csv, ...extra]);
        job.contentType = "application/zip";
        job.filename = `${yahooPlSpec.key}_${stamp14}.zip`;
      }
      job.status = "DONE";
      job.phase = "完了";
      return;
    }
    const mallSet = f.fileType && channelCode !== "futureshop" ? findMallSetSpec(channelCode, f.fileType) : undefined;
    if (mallSet) {
      const stamp14 = timeStamp14();
      const files: Array<{ name: string; body: Buffer }> = [];
      for (let mi = 0; mi < mallSet.members.length; mi++) {
        const member = mallSet.members[mi];
        const result = await generateRows({ ...f, fileType: member }, (phase, processed, total) => {
          job.phase = `${member} (${mi + 1}/${mallSet.members.length}) ${phase}`;
          job.processed = processed;
          job.total = total;
        });
        const spec = mallSpecOf(result)!;
        // 行が無いファイルは作らない(現行マクロも対象行が無ければ保存しない)
        if (result.rows.length > 0) files.push(...buildMallFiles(spec, result.rows, stamp14));
        await new Promise((r) => setImmediate(r));
      }
      job.phase = "ファイル作成中";
      job.body = await zipFiles(files);
      job.contentType = "application/zip";
      job.filename = `${mallSet.zipName(stamp14)}.zip`;
      job.status = "DONE";
      job.phase = "完了";
      return;
    }
    if (f.fileType && channelCode !== "futureshop") {
      const result = await generateRows(f, (phase, processed, total) => {
        job.phase = phase;
        job.processed = processed;
        job.total = total;
      });
      const spec = mallSpecOf(result)!;
      job.phase = "ファイル作成中";
      const files = buildMallFiles(spec, result.rows, timeStamp14());
      if (files.length === 1) {
        job.body = files[0].body;
        job.contentType = mallContentType(spec);
        job.filename = files[0].name;
      } else {
        job.body = await zipFiles(files);
        job.contentType = "application/zip";
        job.filename = `${spec.fileName(timeStamp14(), null)}.zip`;
      }
      job.status = "DONE";
      job.phase = "完了";
      return;
    }
    const set = f.fileType ? FS_SET_TYPES[f.fileType] : undefined;
    if (set) {
      // セット出力: メンバーごとにCSVを生成し(999行分割込み)ZIPにまとめる(現行のExcelボタン1回分)
      const zip = new JSZip();
      let book: "PL" | "CF" | undefined;
      for (let mi = 0; mi < set.members.length; mi++) {
        const member = set.members[mi];
        if (member === "variation_price" && book === "CF") continue;
        const label = FS_SUB_FILE_NAMES[member];
        const result = await generateRows(
          { ...f, fileType: member },
          (phase, processed, total) => {
            job.phase = `${label} (${mi + 1}/${set.members.length}) ${phase}`;
            job.processed = processed;
            job.total = total;
          }
        );
        const { channel, header, rows } = result;
        const meta = subMetaOf(result);
        book = meta?.book;
        const chunks = splitRowChunks(rows, meta?.splitRows ?? FS_SUB_SPLIT_ROWS[member]);
        const names = chunkFileNames(`${meta?.fileBase ?? label}_${stamp}`, chunks.length);
        chunks.forEach((chunk, i) => {
          zip.file(names[i], encodeCsv(channel.charset === "SHIFT_JIS", buildCsvText(header, chunk)));
        });
        await new Promise((r) => setImmediate(r));
      }
      job.phase = "ファイル作成中";
      job.body = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
      job.contentType = "application/zip";
      job.filename = `${book === "CF" ? set.zipName.replace(/^PL_/, "") : set.zipName}_${stamp}.zip`;
      job.status = "DONE";
      job.phase = "完了";
      return;
    }
    const result = await generateRows(f, (phase, processed, total) => {
      job.phase = phase;
      job.processed = processed;
      job.total = total;
    });
    const { channel, header, rows } = result;
    const meta = subMetaOf(result);
    job.phase = "ファイル作成中";
    await new Promise((r) => setImmediate(r));
    const base = meta
      ? `${meta.fileBase}_${stamp}`
      : `${channel.code}_products_${stamp}`;
    // 分割件数: 商品CSV=channels.split_rows(futureshop 700) / サブCSV=種別ごと(subMeta。PL 999・カテゴリ5000、CFはタグ5000・画像ALT2000等)
    const limit = meta ? meta.splitRows : channel.splitRows;
    const chunks = splitRowChunks(rows, limit);
    const sjis = channel.charset === "SHIFT_JIS";
    if (chunks.length === 1) {
      job.contentType = sjis ? "text/csv; charset=Shift_JIS" : "text/csv; charset=utf-8";
      job.body = encodeCsv(sjis, buildCsvText(header, chunks[0]));
      job.filename = `${base}.csv`;
    } else {
      // 分割時は _1.._N のCSVをZIPで(各ファイルにヘッダー行あり)
      const zip = new JSZip();
      const names = chunkFileNames(base, chunks.length);
      for (let i = 0; i < chunks.length; i++) {
        zip.file(names[i], encodeCsv(sjis, buildCsvText(header, chunks[i])));
        await new Promise((r) => setImmediate(r));
      }
      job.body = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
      job.contentType = "application/zip";
      job.filename = `${base}.zip`;
    }
    job.status = "DONE";
    job.phase = "完了";
  } catch (e) {
    job.status = "ERROR";
    job.error = e instanceof Error ? e.message : String(e);
    if (e instanceof ExportDataError) job.errors = e.errors;
  }
}

// 連携先ごとの出力種別(futureshop以外。エクスポート画面の選択肢)
exportsRouter.get("/file-types", async (req, res, next) => {
  try {
    const channelId = z.coerce.number().int().parse(req.query.channelId);
    const channel = await prisma.channel.findUniqueOrThrow({ where: { id: channelId } });
    if (channel.code === "rakuten") {
      return res.json({
        fileTypes: RAKUTEN_FILE_TYPES.map((t) => ({ key: t.key, label: t.label, book: t.book, isSet: false })),
      });
    }
    if (channel.code === "yahoo") {
      // PL は Yahoo(PL)スプレッドシートの移植、CF は Excel マクロの移植
      const pl = YAHOO_PL_FILE_TYPES.map((t) => ({ key: t.key, label: t.label, book: "PL", isSet: false }));
      return res.json({ fileTypes: [...pl, ...mallFileTypeOptions(channel.code)] });
    }
    res.json({ fileTypes: mallFileTypeOptions(channel.code) });
  } catch (e) {
    next(e);
  }
});

// ファイル出力(分割時・セット出力時はZIP)。エクスポート画面のダウンロードボタン
exportsRouter.post("/download", async (req, res, next) => {
  try {
    const f = parseFilter(req);
    const job: ExportJob = {
      id: randomUUID(),
      status: "RUNNING",
      phase: "準備中",
      processed: 0,
      total: 0,
      startedAt: Date.now(),
    };
    await runExportJob(job, f);
    if (job.status !== "DONE" || !job.body) {
      return res.status(400).json({ error: job.error ?? "ファイルを作成できませんでした", errors: job.errors });
    }
    const ext = (job.filename ?? "").endsWith(".zip") ? "zip" : "csv";
    const ascii = /^[\x20-\x7e]+$/.test(job.filename ?? "") ? job.filename : `export.${ext}`;
    res.setHeader("Content-Type", job.contentType ?? "text/csv");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(job.filename ?? "export.csv")}`
    );
    res.send(job.body);
  } catch (e) {
    next(e);
  }
});
