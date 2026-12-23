// 商品一覧へ戻る先(要望 No.15)。一覧の絞り込み・並び・ページは URL に持つので、最後に見た一覧の URL を
// ブラウザのセッション(タブを閉じるまで)に覚えておき、商品詳細などの「商品一覧」リンクで戻る
const KEY = "productList:lastUrl";

export function saveProductListUrl(url: string): void {
  try {
    sessionStorage.setItem(KEY, url);
  } catch {
    // 保存できなくても一覧は使える
  }
}

export function productListUrl(): string {
  try {
    return sessionStorage.getItem(KEY) ?? "/products";
  } catch {
    return "/products";
  }
}
