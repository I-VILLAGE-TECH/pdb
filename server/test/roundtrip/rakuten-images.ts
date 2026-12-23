// 楽天の画像の新しい名前の確認(tools/csv-compare/rakuten-image-check.sh から呼ぶ)
// 1. 全商品の画像を「商品ごとの名前」で出す計画を作って登録する(画面の画像出力のダウンロードと同じ処理)
// 2. 名前(半角英小文字・数字・-・_、拡張子込み 20 バイト)・フォルダの枚数(2,000 枚)・重なりを確かめる
// 3. 楽天の CSV を新しい名前に切り替える
// 結果: RT_OUT/item_images.json(新しい名前と元画像・今の通し番号のパス)・item_images.txt
import { writeFileSync } from "node:fs";
import { prisma } from "../../src/lib/prisma.js";
import { loadStoredImages } from "../../src/lib/imageAssets.js";
import { planImageOutput } from "../../src/lib/imageOutputs.js";
import {
  RAKUTEN_FOLDER_LIMIT,
  RAKUTEN_NAME_MAX_BYTES,
  setRakutenImageNaming,
} from "../../src/lib/rakuten/rakutenItemImages.js";

const OUT = process.env.RT_OUT!;
const errors: string[] = [];
const lines: string[] = [];

// 名前の付け方を全件で確かめるため、既定では元画像はすべてあるものとする(一括出力の画像の計画と同じ)。
// RT_REAL_STORED=1 なら、アップロード済みの元画像だけ
const stored =
  process.env.RT_REAL_STORED === "1" ? new Set((await loadStoredImages()).keys()) : ({ has: () => true } as unknown as Set<string>);
for (const book of ["CF", "PL"] as const) {
  const plan = await planImageOutput(book === "CF" ? "rakuten_item_cf" : "rakuten_item_pl", {}, stored);
  await plan.commit?.();
  const reasons = new Map<string, number>();
  for (const i of plan.issues) reasons.set(i.reason, (reasons.get(i.reason) ?? 0) + 1);
  lines.push(`${book}: 商品 ${plan.products} / 画像 ${plan.entries.length} / 出さなかった画像 ${plan.issues.length}`);
  for (const [r, n] of reasons) lines.push(`  ${r}: ${n}`);
  for (const i of plan.issues.filter((x) => x.reason !== "元画像が未アップロード").slice(0, 10)) lines.push(`    ${i.productCode}\t${i.fileName}\t${i.reason}`);
  // 2 回目は何も出ない(登録済みの画像は出さない)
  const again = await planImageOutput(book === "CF" ? "rakuten_item_cf" : "rakuten_item_pl", {}, stored);
  if (again.entries.length > 0) errors.push(`${book}: 登録したあとも ${again.entries.length} 枚が出る`);
  // 出し直し: 登録した画像が同じ名前でもう一度出る(登録は増えない)
  const re = await planImageOutput(book === "CF" ? "rakuten_item_cf" : "rakuten_item_pl", { includeRegistered: true }, stored);
  const planned = new Set(plan.entries.map((e) => e.path));
  if (re.entries.length !== plan.entries.length || re.entries.some((e) => !planned.has(e.path))) {
    errors.push(`${book}: 出し直しの画像が登録と合わない(${re.entries.length} / ${plan.entries.length})`);
  }
  await re.commit?.();
}

const rows = await prisma.rakutenItemImage.findMany({ orderBy: [{ book: "asc" }, { folder: "asc" }, { path: "asc" }] });
const folders = new Map<string, number>();
let shortened = 0;
for (const r of rows) {
  if (Buffer.byteLength(r.renamedName) > RAKUTEN_NAME_MAX_BYTES) errors.push(`20 バイトを超える: ${r.path}`);
  if (!/^[a-z0-9_-]+\.[a-z0-9]+$/.test(r.renamedName)) errors.push(`使えない文字: ${r.path}`);
  if (!/^[a-z0-9_-]{1,20}\/[a-z0-9_-]{1,20}$/.test(r.folder)) errors.push(`フォルダ名: ${r.folder}`);
  if (!r.renamedName.startsWith(r.itemCode)) shortened++;
  folders.set(r.folder, (folders.get(r.folder) ?? 0) + 1);
}
for (const [f, n] of folders) if (n > RAKUTEN_FOLDER_LIMIT) errors.push(`${f}: ${n} 枚(${RAKUTEN_FOLDER_LIMIT} 枚を超える)`);
lines.push(`登録 ${rows.length} 枚 / ハイフンを抜いた名前 ${shortened} 枚 / フォルダ ${folders.size}`);
for (const [f, n] of folders) lines.push(`  ${f}\t${n}`);

// 今の通し番号のパス(元画像の名前から)。CSV の比べ方に使う
const legacy = await prisma.rakutenImage.findMany();
const legacyPath = new Map(legacy.map((l) => [`${l.book}\t${l.fileName}`, l.path]));
writeFileSync(
  `${OUT}/item_images.json`,
  JSON.stringify(rows.map((r) => ({ book: r.book, itemCode: r.itemCode, fileName: r.fileName, path: r.path, legacyPath: legacyPath.get(`${r.book}\t${r.fileName}`) ?? null })))
);

await setRakutenImageNaming("item");
lines.push(errors.length === 0 ? "名前・フォルダ: 問題なし" : `NG ${errors.length} 件`, ...errors.slice(0, 50));
writeFileSync(`${OUT}/item_images.txt`, lines.join("\n") + "\n");
console.log(lines.join("\n"));
await prisma.$disconnect();
process.exit(errors.length === 0 ? 0 : 1);
