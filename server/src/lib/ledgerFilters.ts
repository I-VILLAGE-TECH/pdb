// 台帳の作業管理列(メモ・手書き欄・入力者・作業日 等)の絞り込み。商品一覧(routes/products.ts)と
// CSV出力(routes/exports.ts)で同じ条件を使う(業務確認 No.14: 既存台帳で EK〜EO 列・メモ列にフィルタをかけていた運用の置き換え)
import { z } from "zod";
import type { Prisma } from "@prisma/client";

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const LEDGER_DATE_FIELDS = ["workDate", "newRegDate", "publishedDate", "eolDate"] as const;
export type LedgerDateField = (typeof LEDGER_DATE_FIELDS)[number];

export const ledgerFilterShape = {
  memoQ: z.string().optional(), // メモの部分一致(空白区切りはすべて含む)
  noteQ: z.string().optional(), // 手書き欄・備考の部分一致(空白区切りはすべて含む)
  inputBy: z.string().optional(), // 入力者の部分一致
  workDateFrom: ymd.optional(),
  workDateTo: ymd.optional(),
  newRegDateFrom: ymd.optional(),
  newRegDateTo: ymd.optional(),
  publishedDateFrom: ymd.optional(),
  publishedDateTo: ymd.optional(),
  eolDateFrom: ymd.optional(),
  eolDateTo: ymd.optional(),
};

type LedgerFilter = { [K in keyof typeof ledgerFilterShape]?: string };

// 日付列(DATE)の範囲。終了日は当日を含む
function dateRange(from?: string, to?: string): Prisma.DateTimeNullableFilter | undefined {
  if (!from && !to) return undefined;
  return {
    ...(from && { gte: new Date(`${from}T00:00:00Z`) }),
    ...(to && { lte: new Date(`${to}T00:00:00Z`) }),
  };
}

// 空白(全角含む)区切りの語。すべて含むもの(AND)で絞り込む
function words(q?: string): string[] {
  return (q ?? "").split(/[\s　]+/).filter(Boolean);
}

// AND 条件の配列で返す(呼び出し側の OR(キーワード検索)とぶつからないよう AND に入れる)
export function ledgerFilterWhere(f: LedgerFilter): Prisma.ProductWhereInput[] {
  const and: Prisma.ProductWhereInput[] = [];
  for (const word of words(f.memoQ)) and.push({ memo: { contains: word, mode: "insensitive" } });
  for (const word of words(f.noteQ)) and.push({ note: { contains: word, mode: "insensitive" } });
  if (f.inputBy) and.push({ inputBy: { contains: f.inputBy, mode: "insensitive" } });
  for (const field of LEDGER_DATE_FIELDS) {
    const r = dateRange(f[`${field}From`], f[`${field}To`]);
    if (r) and.push({ [field]: r });
  }
  return and;
}
