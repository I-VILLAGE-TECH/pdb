// データ不備で出力を止めるときのエラー。errors は「商品コード: 内容」の一覧(画面に表示する)
export class ExportDataError extends Error {
  status = 400;
  constructor(message: string, readonly errors: string[]) {
    super(message);
  }
}
