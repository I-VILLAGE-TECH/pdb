// 価格の自動計算の照合: 台帳の式から率を読み取り(lib/priceCalc.ts)、計算し直した価格が台帳の値と一致するかを全行で数える。
// 使い方: npx tsx src/scripts/verify-price-calc.ts <ペンダントライト一覧.xlsm> <シーリングファン一覧.xlsb>
import fs from "node:fs";
import XLSX from "xlsx";
import { calcCf, calcPlRow, parseCfPriceFormulas, parsePlPriceFormulas } from "../lib/priceCalc.js";

type Tally = { rows: number; byMode: Record<string, number>; match: Record<string, number>; diff: Record<string, number>; examples: Record<string, string[]> };
const tally = (): Tally => ({ rows: 0, byMode: {}, match: {}, diff: {}, examples: {} });
function count(t: Tally, key: string, ok: boolean, ex: string) {
  (ok ? t.match : t.diff)[key] = ((ok ? t.match : t.diff)[key] ?? 0) + 1;
  if (!ok) (t.examples[key] ??= []).length < 5 && t.examples[key].push(ex);
}
const num = (v: unknown): number | null => (typeof v === "number" ? v : v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

function sheet(file: string, name: string) {
  const wb = XLSX.read(fs.readFileSync(file), { type: "buffer", cellFormula: true, sheets: [name] });
  const ws = wb.Sheets[name];
  const range = XLSX.utils.decode_range(ws["!ref"] ?? "A1");
  const cell = (r: number, c: number) => ws[XLSX.utils.encode_cell({ r, c })];
  return { range, v: (r: number, c: number) => cell(r, c)?.v, f: (r: number, c: number) => cell(r, c)?.f as string | undefined };
}

function verifyPl(file: string) {
  const t = tally();
  const { range, v, f } = sheet(file, "ペンダントライト一覧");
  const col = XLSX.utils.decode_col;
  for (let r = 3; r <= range.e.r; r++) {
    if (!v(r, 18) || !v(r, 16)) continue; // S fazoo管理型番(ユニーク)・Q 親
    t.rows++;
    const model = v(r, 24) == null ? null : String(v(r, 24));
    const p = parsePlPriceFormulas({ ac: f(r, col("AC")), aa: f(r, col("AA")), ad: f(r, col("AD")), aw: f(r, col("AW")) }, model);
    t.byMode[p.priceMode] = (t.byMode[p.priceMode] ?? 0) + 1;
    if (p.costRate == null) t.byMode["仕入値は手入力"] = (t.byMode["仕入値は手入力"] ?? 0) + 1;
    const res = calcPlRow({
      ...p,
      listPriceExTax: num(v(r, col("AB"))),
      bulbPrice: num(v(r, col("AI"))),
      bulbCount: num(v(r, col("BI"))),
      option1Price: num(v(r, col("AO"))),
      option2Price: num(v(r, col("AU"))),
    });
    const sku = String(v(r, 18));
    for (const [key, c] of [["listPriceInTax", "AC"], ["cost", "AA"], ["sellingPrice", "AD"], ["price", "AW"]] as const) {
      const got = res[key];
      if (got === undefined) continue;
      const want = num(v(r, col(c)));
      count(t, `${c} ${key}`, want === got, `${r + 1}行 ${sku}: 台帳 ${want} 計算 ${got}`);
    }
  }
  return t;
}

function verifyCf(file: string) {
  const t = tally();
  const { range, v, f } = sheet(file, "シーリングファンデータ");
  const col = XLSX.utils.decode_col;
  for (let r = 4; r <= range.e.r; r++) {
    if (!v(r, 15)) continue; // P ID商品管理
    t.rows++;
    const p = parseCfPriceFormulas({ ao: f(r, col("AO")), ar: f(r, col("AR")), at: f(r, col("AT")), av: f(r, col("AV")) });
    t.byMode[p.priceMode] = (t.byMode[p.priceMode] ?? 0) + 1;
    if (p.costRate == null) t.byMode["仕入値は手入力"] = (t.byMode["仕入値は手入力"] ?? 0) + 1;
    if (p.channelPriceMode == null) t.byMode["Amazon・DeNA は手入力"] = (t.byMode["Amazon・DeNA は手入力"] ?? 0) + 1;
    const res = calcCf({ ...p, listPriceExTax: num(v(r, col("AN"))), sellingPrice: num(v(r, col("AU"))) });
    const code = String(v(r, 15));
    for (const [key, c] of [
      ["listPriceInTax", "AO"], ["cost", "AR"], ["costInTax", "AS"], ["sellingPriceExTax", "AT"], ["sellingPrice", "AU"], ["amazonPrice", "AV"], ["denaPrice", "AW"],
    ] as const) {
      const got = res[key];
      if (got === undefined) continue;
      const want = num(v(r, col(c)));
      count(t, `${c} ${key}`, want === got, `${r + 1}行 ${code}: 台帳 ${want} 計算 ${got}`);
    }
  }
  return t;
}

const [plFile, cfFile] = process.argv.slice(2);
if (!plFile || !cfFile) {
  console.error("使い方: npx tsx src/scripts/verify-price-calc.ts <ペンダントライト一覧.xlsm> <シーリングファン一覧.xlsb>");
  process.exit(1);
}
for (const [name, t] of [["PL", verifyPl(plFile)], ["CF", verifyCf(cfFile)]] as const) {
  console.log(`\n=== ${name} ${t.rows} 行`);
  console.log("価格の決め方:", t.byMode);
  for (const key of new Set([...Object.keys(t.match), ...Object.keys(t.diff)])) {
    console.log(`  ${key}: 一致 ${t.match[key] ?? 0} / 違う ${t.diff[key] ?? 0}`);
    for (const ex of t.examples[key] ?? []) console.log(`      ${ex}`);
  }
}
