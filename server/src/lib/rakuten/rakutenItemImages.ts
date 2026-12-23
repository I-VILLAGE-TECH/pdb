// 楽天の画像の新しい名前(2026-12-23 定例: 通し番号ではどの商品の画像か分からないため、Yahoo と同じく商品ごとの名前にする)
// - 名前: {商品管理番号}.jpg・{商品管理番号}_1.jpg …(Yahoo と同じ。拡張子は元画像のまま小文字)
//   楽天のファイル名は 20 バイト以内。拡張子が入るかは公開資料で確かめられなかったため、拡張子込みで 20 バイトに収める。
//   超える名前だけ商品管理番号のハイフンを抜く(od-2180e-whv01_10.jpg → od2180ewhv01_10.jpg)
// - 置き場所: 今の通し番号のフォルダ(cf_img_rakuten・pl_img_rakuten)と別の {pl|cf}_img_v2 の下に、メーカー別・2,000 枚ごとのフォルダ
//   (od1・od2 …)。上書きを避けるため、先に新しいフォルダを楽天に上げ、そのあと CSV・説明文の HTML を切り替える
// - 画像は商品・元画像ごとに 1 つ(同じ元画像でも商品が違えば別のファイル。Yahoo と同じ)。番号は初めて出したときの列の順
// - ZIP に入れたときに rakuten_item_images に登録する(今の画像リネームと同じく、ダウンロードが終わってから)
// - 楽天の CSV が新しい名前を使うのは切り替えたあと(app_settings の rakutenImageNaming)。新しい名前の無い画像は今の通し番号のまま
import type { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { CONFIG, CONFIG_RAKUTEN } from "./gasConstants.js";
import { loadLedgerRows, type RakutenBook } from "./rakutenData.js";

export const RAKUTEN_ITEM_IMAGE_TOP = { CF: "cf_img_v2", PL: "pl_img_v2" } as const;
export const RAKUTEN_FOLDER_LIMIT = 2000; // 1 フォルダの枚数(スタンダードプランの上限とされる数)
export const RAKUTEN_NAME_MAX_BYTES = 20;

const NAMING_KEY = "rakutenImageNaming";
export type RakutenImageNaming = "legacy" | "item"; // legacy = 今の通し番号 / item = 新しい名前

const VALID_NAME = /^[a-z0-9_-]+\.[a-z0-9]+$/;
// 楽天が自動で付ける名前と同じ形は使えない(img + 数字 8 桁・imgrc + 数字 10 桁)
const RESERVED_NAME = /^(img\d{8}|imgrc\d{10})\./;

/** 楽天でのファイル名。20 バイトを超えるときはハイフンを抜く。それでも超えるか、使えない文字があれば null */
export function rakutenItemImageName(itemCode: string, seq: number, ext: string): string | null {
  const make = (code: string) => `${seq === 0 ? code : `${code}_${seq}`}.${ext}`;
  for (const name of [make(itemCode), make(itemCode.replace(/-/g, ""))]) {
    if (Buffer.byteLength(name) <= RAKUTEN_NAME_MAX_BYTES && VALID_NAME.test(name) && !RESERVED_NAME.test(name)) return name;
  }
  return null;
}

/** メーカー別のフォルダ名の頭。PL は型番のハイフンの前(od)、CF は ID の先頭 2 文字(oc) */
export function rakutenMakerFolder(book: RakutenBook, itemCode: string): string {
  if (book === "PL") return itemCode.match(/^[a-z]+/)?.[0] ?? "etc";
  return /^[a-z]{2}/.test(itemCode) ? itemCode.slice(0, 2) : "etc";
}

export async function getRakutenImageNaming(): Promise<RakutenImageNaming> {
  const s = await prisma.appSetting.findUnique({ where: { key: NAMING_KEY } });
  return s?.value === "item" ? "item" : "legacy";
}

export async function setRakutenImageNaming(mode: RakutenImageNaming): Promise<void> {
  await prisma.appSetting.upsert({ where: { key: NAMING_KEY }, create: { key: NAMING_KEY, value: mode }, update: { value: mode } });
}

/**
 * 楽天の CSV 用: 商品ごとの新しい名前を、画像管理(GAS のシート)と同じ並びの行にして返す。
 * キーは「CF|PL \t 商品管理番号(小文字)」、行は [番号, 元画像の名前, フォルダ1, フォルダ2, リネーム後, ファイルパス]
 */
export async function loadRakutenItemImageRows(): Promise<Map<string, unknown[][]>> {
  const rows = await prisma.rakutenItemImage.findMany({ orderBy: [{ book: "asc" }, { itemCode: "asc" }, { seq: "asc" }] });
  const map = new Map<string, unknown[][]>();
  for (const r of rows) {
    const key = `${r.book}\t${r.itemCode}`;
    const [top, sub] = r.folder.split("/");
    const list = map.get(key) ?? [];
    list.push([r.seq, r.fileName, top, sub ?? "", r.renamedName, r.path]);
    map.set(key, list);
  }
  return map;
}

export type RakutenItemImagePlan = {
  products: number;
  entries: Array<{ path: string; source: string }>;
  issues: Array<{ productCode: string; fileName: string; reason: string }>;
  commit: () => Promise<void>;
};

/**
 * 画像の出力(新しい名前)。対象の商品のうち、新しい名前がまだ無い画像だけを出して、ダウンロードのあとに登録する。
 * includeRegistered なら、登録済みの画像も同じ名前でもう一度出す(ZIP をなくしたとき・上げ直すとき。登録は増えない)
 */
export async function planRakutenItemImages(
  book: RakutenBook,
  where: Prisma.ProductWhereInput,
  storedNames: Set<string>,
  includeRegistered = false
): Promise<RakutenItemImagePlan> {
  const existing = await prisma.rakutenItemImage.findMany({ where: { book } });
  const registeredPath = new Map(existing.map((r) => [`${r.itemCode}\t${r.fileName}`, r.path]));
  const registered = new Set(registeredPath.keys());
  const nextSeq = new Map<string, number>();
  for (const r of existing) nextSeq.set(r.itemCode, Math.max(nextSeq.get(r.itemCode) ?? 0, r.seq + 1));
  const folderCount = new Map<string, number>();
  for (const r of existing) folderCount.set(r.folder, (folderCount.get(r.folder) ?? 0) + 1);
  // 他の台帳(CF/PL)も含め、同じパスは作らない
  const usedPaths = new Set((await prisma.rakutenItemImage.findMany({ select: { path: true } })).map((r) => r.path));

  const top = RAKUTEN_ITEM_IMAGE_TOP[book];
  const pickFolder = (maker: string): string => {
    for (let k = 1; ; k++) {
      const folder = `${top}/${maker}${k}`;
      if ((folderCount.get(folder) ?? 0) < RAKUTEN_FOLDER_LIMIT) return folder;
    }
  };

  const imgPosList: number[] = book === "CF" ? CONFIG_RAKUTEN.IMG_CF_POS_LIST : CONFIG_RAKUTEN.IMG_PL_POS_LIST;
  // 今の画像リネームと同じく、CF の機能イメージ・FS 機能イメージは楽天では使わない
  const skipList: number[] = book === "CF" ? [CONFIG.CF_SHEET.LISTITEM_IMG_FEATURE1, CONFIG.CF_SHEET.LISTITEM_IMG_FS_FEATURE] : [];
  const manageIdPos: number = book === "CF" ? CONFIG.CF_SHEET.LISTITEM_PRODUCT_MANAGE_ID_POS : CONFIG.PL_SHEET.LISTITEM_PRODUCT_MANAGE_ID_POS;

  const entries: RakutenItemImagePlan["entries"] = [];
  const issues: RakutenItemImagePlan["issues"] = [];
  const toRegister: Prisma.RakutenItemImageCreateManyInput[] = [];
  const products = new Set<string>();
  const reoutput = new Set<string>();

  await loadLedgerRows(book, where, (batch) => {
    for (const r of batch) {
      products.add(r.productCode);
      const label = r.skuCode ?? r.productCode;
      const itemCode = String(r.cells[manageIdPos] ?? "").toLowerCase();
      if (!itemCode) {
        issues.push({ productCode: label, fileName: "", reason: "商品管理番号が空のため出さない" });
        continue;
      }
      for (const pos of imgPosList) {
        const imgName = String(r.cells[pos] ?? "");
        if (imgName === "" || imgName === "CUSTOM-SIZE" || skipList.includes(pos)) continue;
        const key = `${itemCode}\t${imgName}`;
        if (registered.has(key)) {
          const path = registeredPath.get(key);
          if (includeRegistered && path && !reoutput.has(path)) {
            reoutput.add(path);
            if (storedNames.has(imgName.toLowerCase())) entries.push({ path, source: imgName });
            else issues.push({ productCode: label, fileName: imgName, reason: "元画像が未アップロード(登録済みの画像)" });
          }
          continue;
        }
        if (!storedNames.has(imgName.toLowerCase())) {
          issues.push({ productCode: label, fileName: imgName, reason: "元画像が未アップロード" });
          continue;
        }
        const ext = (imgName.split(".").pop() ?? "").toLowerCase();
        const seq = nextSeq.get(itemCode) ?? 0;
        const name = rakutenItemImageName(itemCode, seq, ext);
        if (!name) {
          issues.push({ productCode: label, fileName: imgName, reason: `楽天のファイル名(半角英小文字・数字・-・_、${RAKUTEN_NAME_MAX_BYTES} バイト以内)にできない` });
          continue;
        }
        const folder = pickFolder(rakutenMakerFolder(book, itemCode));
        const path = `${folder}/${name}`;
        if (usedPaths.has(path)) {
          issues.push({ productCode: label, fileName: imgName, reason: `同じ名前の画像がすでにある(${path})` });
          continue;
        }
        registered.add(key);
        usedPaths.add(path);
        nextSeq.set(itemCode, seq + 1);
        folderCount.set(folder, (folderCount.get(folder) ?? 0) + 1);
        entries.push({ path, source: imgName });
        toRegister.push({ book, itemCode, fileName: imgName, seq, folder, renamedName: name, path });
      }
    }
  });

  return {
    products: products.size,
    entries,
    issues,
    commit: async () => {
      for (let i = 0; i < toRegister.length; i += 5000) {
        await prisma.rakutenItemImage.createMany({ data: toRegister.slice(i, i + 5000) });
      }
    },
  };
}

/** 画面用: 新しい名前の登録数とフォルダごとの枚数 */
export async function rakutenItemImageSummary() {
  const [mode, groups] = await Promise.all([
    getRakutenImageNaming(),
    prisma.rakutenItemImage.groupBy({ by: ["book", "folder"], _count: { _all: true }, orderBy: [{ book: "asc" }, { folder: "asc" }] }),
  ]);
  return {
    mode,
    folderLimit: RAKUTEN_FOLDER_LIMIT,
    folders: groups.map((g) => ({ book: g.book, folder: g.folder, count: g._count._all })),
  };
}
