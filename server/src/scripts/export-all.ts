// すべての出力(CSV・HTML・画像の出力計画)を1つのフォルダへ書き出すCLI。
// 出力の作り方を変えたときに、変える前と後の結果が一致するかを比べるために使う(tools/csv-compare/compare-all.sh)
// 実行: npx tsx src/scripts/export-all.ts --out <出力フォルダ> [--only <名前の一部>]
//   画面のダウンロードと同じ生成処理を、絞り込みなし(論理削除以外の全商品)で呼ぶ。文字コードは比較しやすいよう UTF-8
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "../lib/prisma.js";
import { filterQuery, generateRows, buildCsvText } from "../routes/exports.js";
import { MALL_FILE_SPECS, buildMallFile } from "../lib/mallCsv.js";
import { FS_SUB_FILE_TYPES } from "../lib/fsSubCsv.js";
import { FS_CF_ONLY_FILE_TYPES } from "../lib/fsCfSubCsv.js";
import { RAKUTEN_FILE_TYPES, generateRakutenCsv } from "../lib/rakuten/rakutenExport.js";
import { YAHOO_PL_FILE_TYPES, generateYahooPlCsv } from "../lib/yahoo/yahooPlExport.js";
import { HTML_TYPES, generateHtml, type HtmlType } from "../lib/html/index.js";
import { IMAGE_OUTPUT_KINDS, planImageOutput, type ImageOutputKind } from "../lib/imageOutputs.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const out = arg("out");
const only = arg("only");
if (!out) {
  console.error("usage: export-all.ts --out <dir> [--only <名前の一部>]");
  process.exit(1);
}
mkdirSync(out, { recursive: true });

const live = await prisma.product.findMany({ where: { deletedAt: null }, select: { productCode: true }, orderBy: { id: "asc" } });
const codesOf = (book: "PL" | "CF") => live.map((p) => p.productCode).filter((c) => /^[A-Z]+-\d/.test(c) === (book === "PL"));
const channels = await prisma.channel.findMany({ orderBy: { id: "asc" } });

const summary: string[] = [];
async function run(name: string, fn: () => Promise<string>) {
  if (only && !name.includes(only)) return;
  const started = Date.now();
  try {
    const note = await fn();
    summary.push(`${name}\t${note}\t${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (e) {
    // 出力が止まること(データ不備のエラー)も結果の一部なので、内容を書き残して比べる
    const err = e as Error & { errors?: string[] };
    writeFileSync(path.join(out!, `${name}.error.txt`), [err.message, ...(err.errors ?? [])].join("\n") + "\n");
    summary.push(`${name}\tERROR ${err.message}`);
  }
  console.log(summary[summary.length - 1]);
}

// 1. 連携先ごとの商品CSV・サブCSV(エクスポート画面の CSV)
const fsTypes = ["products", ...FS_SUB_FILE_TYPES, ...FS_CF_ONLY_FILE_TYPES];
for (const ch of channels) {
  if (ch.code === "rakuten") continue; // 楽天は下の専用処理
  const types = ch.code === "futureshop" ? fsTypes : ["products", ...MALL_FILE_SPECS.filter((s) => s.channel === ch.code).map((s) => s.fileType)];
  for (const book of ["PL", "CF"] as const) {
    for (const fileType of types) {
      const spec = MALL_FILE_SPECS.find((s) => s.channel === ch.code && s.fileType === fileType);
      if (spec && spec.book !== "ANY" && spec.book !== book) continue;
      await run(`${ch.code}__${fileType}__${book}`, async () => {
        const result = await generateRows(filterQuery.parse({ channelId: ch.id, productCodes: codesOf(book), fileType }));
        const file = path.join(out, `${ch.code}__${fileType}__${book}.csv`);
        if ("mallSpec" in result && result.mallSpec) writeFileSync(file, buildMallFile(result.mallSpec, result.rows));
        else writeFileSync(file, buildCsvText(result.header, result.rows));
        return `${result.rows.length} rows`;
      });
    }
  }
}

// 2. 楽天・Yahoo PL(台帳の行から作る出力)
for (const spec of RAKUTEN_FILE_TYPES) {
  await run(spec.key, async () => {
    const r = await generateRakutenCsv(spec.key, {}, { persist: false, encoding: "utf8" });
    writeFileSync(path.join(out, `${spec.key}.csv`), r.body ?? "");
    writeFileSync(path.join(out, `${spec.key}.messages.txt`), [...r.errors, "--- warnings", ...r.warnings].join("\n") + "\n");
    return `${r.total} rows / errors ${r.errors.length}`;
  });
}
for (const spec of YAHOO_PL_FILE_TYPES) {
  await run(spec.key, async () => {
    const r = await generateYahooPlCsv(spec.key, {}, { encoding: "utf8" });
    writeFileSync(path.join(out, `${spec.key}.csv`), r.body ?? "");
    writeFileSync(path.join(out, `${spec.key}.messages.txt`), [...r.errors, "--- warnings", ...r.warnings].join("\n") + "\n");
    return `${r.total} rows / errors ${r.errors.length}`;
  });
}

// 3. HTML
for (const type of Object.keys(HTML_TYPES) as HtmlType[]) {
  await run(`html__${type}`, async () => {
    const r = await generateHtml(type, {});
    for (const f of r.files) {
      const dir = path.join(out, `html__${type}`, f.folder);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, f.name), f.body);
    }
    writeFileSync(path.join(out, `html__${type}.messages.txt`), [`skipped ${r.skipped}`, ...r.errors].join("\n") + "\n");
    return `${r.files.length} files / skipped ${r.skipped} / errors ${r.errors.length}`;
  });
}

// 4. 画像出力(どの元画像をどの名前で出すかの計画。元画像はすべてある前提で作る)
const allStored = { has: () => true } as unknown as Set<string>;
for (const kind of Object.keys(IMAGE_OUTPUT_KINDS) as ImageOutputKind[]) {
  await run(`images__${kind}`, async () => {
    const plan = await planImageOutput(kind, { includeDiscontinued: true }, allStored);
    writeFileSync(path.join(out, `images__${kind}.json`), JSON.stringify(plan, null, 1) + "\n");
    return "ok";
  });
}

writeFileSync(path.join(out, "_summary.tsv"), summary.join("\n") + "\n");
await prisma.$disconnect();
