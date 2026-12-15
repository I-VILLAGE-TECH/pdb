// テスト用の小さな台帳ブックを作る。見出しは取込の列検査(excelExtract.ts の *_HEADER_ANCHORS)を通る語を置く
import * as XLSX from "xlsx";
import { CF_HEADER_ANCHORS, PL_HEADER_ANCHORS } from "../../src/lib/excelExtract.js";

export type Cells = Record<number, unknown>; // 列番号(0始まり) → 値

const WIDTH = 170;

export function row(cells: Cells): unknown[] {
  const r: unknown[] = Array(WIDTH).fill(null);
  for (const [col, v] of Object.entries(cells)) r[Number(col)] = v;
  return r;
}

function header(anchors: Array<[number, string]>): unknown[] {
  return row(Object.fromEntries(anchors.map(([col, kw]) => [col, kw])));
}

function sheet(rows: unknown[][]): XLSX.WorkSheet {
  return XLSX.utils.aoa_to_sheet(rows, { cellDates: true });
}

function toBuffer(wb: XLSX.WorkBook): Buffer {
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx", cellDates: true }) as Buffer;
}

/** PL のブック。1行目A列がシートのモード、3行目が見出し、4行目からデータ */
export function plBook(opts: { mode?: string; rows: Cells[]; other?: { mode?: string; rows: Cells[] } }): Buffer {
  const wb = XLSX.utils.book_new();
  const make = (name: string, mode: string | undefined, rows: Cells[]) =>
    XLSX.utils.book_append_sheet(wb, sheet([row({ 0: mode ?? "Variationモード" }), row({}), header(PL_HEADER_ANCHORS[name]), ...rows.map(row)]), name);
  make("ペンダントライト一覧", opts.mode, opts.rows);
  if (opts.other) make("その他別管理一覧FS", opts.other.mode, opts.other.rows);
  return toBuffer(wb);
}

/** CF のブック。1行目が見出し、2行目からデータ。Amazon の ASIN 一覧シートは1行目が見出し */
export function cfBook(opts: { rows: Cells[]; asinIv?: Cells[]; asinSd?: Cells[]; headerOverride?: Cells }): Buffer {
  const wb = XLSX.utils.book_new();
  const head = header(CF_HEADER_ANCHORS);
  for (const [col, v] of Object.entries(opts.headerOverride ?? {})) head[Number(col)] = v;
  XLSX.utils.book_append_sheet(wb, sheet([head, ...opts.rows.map(row)]), "シーリングファンデータ");
  if (opts.asinIv) XLSX.utils.book_append_sheet(wb, sheet([row({ 0: "SKU" }), ...opts.asinIv.map(row)]), "Amazon(IV-ASIN)");
  if (opts.asinSd) XLSX.utils.book_append_sheet(wb, sheet([row({ 0: "SKU" }), ...opts.asinSd.map(row)]), "Amazon(SD-ASIN)");
  return toBuffer(wb);
}
