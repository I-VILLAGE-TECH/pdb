# csv-compare

現行Excel(VBA)が出力したCSVと product-db が出力したCSVをセル単位で比較する(並行出力比較)。
手順全体は `documents/02_検討事項/01_全体/05_並行出力比較_テスト手順.md`。

## 流れ

```sh
cd product-db/server

# 1. 元のExcelブックをDBへ取り込む(Web画面のインポートと同じ処理。--replace でブック内に無い商品を論理削除)
npx tsx src/scripts/import-excel.ts "../tmp/ペンダントライト/ペンダントライト一覧_20260929.xlsm" --replace

# 2. product-db 側のCSVを出力(エクスポート画面と同じ生成処理。分割なしの1ファイル)
#    --type: products / category / variation_detail ... (routes/exports.ts の fileType)
#    --book: PL(「XX-9999」形式の商品コード) / CF(シーリングファン一覧)
npx tsx src/scripts/export-csv.ts --type products --book PL --out /tmp/PL_products.csv

# 3. 比較(正解側は分割ファイルをglobでまとめて指定)
python3 ../tools/csv-compare/compare.py \
  --expected '../tmp/ペンダントライト/01_FS_ccGoods商品CSV/*.csv' \
  --actual /tmp/PL_products.csv --examples 3
```

## compare.py の動き

- 分割ファイル(`_1.._N`)は連結して1つの表として扱う(各ファイルのヘッダー行は先頭のみ採用)
- 行はキー列(既定: `商品URLコード`、`--key` で変更)でまとめ、同じキーの中は出現順で突き合わせる。
  行順に意味が無いCSVは `--sort-within-key` でキー内を並べ替えてから比較
- 列はヘッダー名で対応づける(列順の違いは差分にしない。ヘッダーの不一致は先頭に表示)
- 文字コードは cp932。現行CSVの不正バイトは置換文字にして件数を表示
- 出力: キーの片側のみ件数、キー内の行数不一致、セル一致率、列ごとの差分件数と例(長いセルは最初に食い違う位置の前後)。
  `--json` で全差分を保存
- macOS のファイル名(NFD)でも glob が当たるようにしてある

## 出力の正解ファイルとの比較(golden.sh)

出力の作り方を変えたときに、すべての出力(CSV・HTML・画像の出力計画)が変わっていないかを、保存してある正解と比べる。
変える前のコードで基準を作り直す必要がないので、DB の型を変えたあとでも使える(compare-all.sh は変える前のコードで基準を作る)。

```sh
cd product-db
tools/csv-compare/golden.sh init            # 最初に1回: ローカルの DB を専用 DB に写し、今の出力を正解として保存
tools/csv-compare/golden.sh                 # 比べる(終了コード 0 = 一致、1 = 認めていない違いがある)
tools/csv-compare/golden.sh --only amazon   # 一部の出力だけ比べる
tools/csv-compare/golden.sh update          # 違いを確かめて正しいと判断したら、正解を作り直す(--only も使える)
```

server/ からは `npm run test:golden -- <コマンド>` でも実行できる。

- 専用 DB(`productdb_golden`)を使うので、ローカルの DB で取込や画面の編集をしても正解はずれない
- 比べるたびに専用 DB へマイグレーションを当てる。本番と同じく「既存のデータにマイグレーションを当てた結果」で比べられる
- Amazon の在庫は今日の日付で変わるため、今日は正解を作った日に固定する(`tmp/golden/today.txt`。AMAZON_TODAY)
- 違いの判定は compare-all.sh と同じ(diff-outputs.sh・allowed_diff.py。計算誤差の桁・前後の空白は認めた違い)
- 置き場所は `product-db/tmp/golden/`(商品データを含むため git の管理外)。1回あたり約2分

単体テスト(DB を使わない。台帳の列とカラムの対応・カラムから台帳の値の形を作る処理)は server/ で `npm test`。

## 画面から登録した商品と、取り込んだ商品の比較(roundtrip.sh)

画面から登録した商品でも、台帳を取り込んだ商品と同じ出力になるかを確かめる。

```sh
cd product-db
tools/csv-compare/roundtrip.sh   # 約4分。先に golden.sh init が必要
```

- 正解用の DB を比較用の DB(`productdb_roundtrip`)に写し、取込済みの商品から見本(PL・CF の種類ごとに2件)を選ぶ
- 見本を画面と同じ API(商品の登録・バリエーションの追加と更新・画像のアップロード)で登録し直し、前後の全出力と DB の値を比べる
  (処理は server/test/roundtrip/recreate.ts。元の商品は型番を変えて論理削除し、登録し直した商品を元の id に付け替える)
- 結果は `product-db/tmp/roundtrip/`(samples.tsv・db_diff_summary.tsv・db_diff.tsv・output_diff.txt)。違いが無くなれば終了コード 0
- 価格の決め方(値引き販売・定価販売・手入力など)ごとの見本も選ぶ。自動計算の価格は送らず、サーバーの計算で台帳と同じ値になるかを確かめる

## 画面から価格を変えたときの確認(edit-check.sh)

画面から価格の入力(定価・率・加算額・電球の値段など)を変えたとき、自動計算の結果が正しく、出力が価格の数字だけ変わるかを確かめる。

```sh
cd product-db
tools/csv-compare/edit-check.sh   # 先に golden.sh init が必要
```

- 正解用の DB を `productdb_editcheck` に写し、変える前の全出力を作る
- 見本を画面と同じ API で編集する(server/test/roundtrip/edit-prices.ts)。編集のあとの DB の価格が計算と合うかを確かめ、edits.json に残す
- 変えたあとの全出力を作り、edit_diff.py で比べる。違ってよいのは「編集した商品の行」で「変わった価格の数字(と割引率の表示)」だけ
- 結果は `product-db/tmp/editcheck/`。問題が無ければ終了コード 0

## 楽天の画像の名前の切り替えの確認(rakuten-image-check.sh)

楽天の画像を「商品ごとの名前」(server/src/lib/rakuten/rakutenItemImages.ts)に切り替えたとき、楽天の CSV・説明文の画像のパスだけが変わるかを確かめる。

```sh
cd product-db
tools/csv-compare/rakuten-image-check.sh   # 約1分。先に golden.sh init が必要
```

- 正解用の DB を `productdb_rakutenimg` に写し、楽天の CSV を作る(切り替える前)
- 全商品の画像を新しい名前で出す計画を作って登録し、名前(拡張子込み 20 バイト・使える文字)とフォルダの枚数(2,000 枚)を確かめてから切り替える(server/test/roundtrip/rakuten-images.ts)
  - 名前の付け方を全件で試すため、元画像はすべてあるものとする。`RT_REAL_STORED=1` ならアップロード済みの元画像だけ
- もう一度楽天の CSV を作り、新しいパスを同じ元画像の通し番号のパスに戻すと切り替える前と同じになるか、新しいパスがすべて登録済みかを確かめる(rakuten_image_diff.py)
- 結果は `product-db/tmp/rakutenimg/`(item_images.txt・item_images.json・output_check.txt)。問題が無ければ終了コード 0
