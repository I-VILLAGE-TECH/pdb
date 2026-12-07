// CF(シーリングファン)の状態 = 台帳 C 列「入荷予定」の値(要望3・要望1)。
// CSV 出力(fsCf*・yahooCf・amazon)は C 列の文言(statusNote)を直接見ている。
// 画面の「状態」(products.status)は、C 列の値から決める(取込・画面保存とも同じ規則)。
//   販売中   : 空(通常発送)・即日発送・即日OFF
//   入荷待ち : 在庫切れ(通常発送)・即日切れ(即日発送)
//   予約     : 予約販売
//   生産終了 : 生産終了
import type { ProductStatus } from "@prisma/client";

export const CF_ARRIVAL_VALUES = ["", "即日発送", "在庫切れ", "即日切れ", "即日OFF", "予約販売", "生産終了"] as const;

export function cfStatusFromArrival(note: string | null | undefined): ProductStatus {
  const st = (note ?? "").trim();
  switch (st) {
    case "":
    case "即日発送":
    case "即日OFF":
      return "ACTIVE";
    case "在庫切れ":
    case "即日切れ":
      return "BACKORDER";
    case "予約販売":
      return "RESERVE";
    case "生産終了":
      return "DISCONTINUED";
  }
  // 上の一覧に無い文言(例: 掲載下げ)は、これまでの取込の判定に合わせる
  if (st.includes("生産終了") || st.includes("販売終了") || st.includes("廃番")) return "DISCONTINUED";
  if (st.includes("入荷") && !st.includes("即日")) return "BACKORDER";
  return "ACTIVE";
}

// 画面・一覧CSVでの表示名(C 列が空のときは「通常発送」)
export function cfArrivalLabel(note: string | null | undefined): string {
  const st = (note ?? "").trim();
  return st === "" ? "通常発送" : st;
}
