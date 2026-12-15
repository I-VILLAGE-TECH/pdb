#!/usr/bin/env bash
# 出力の正解ファイルとの比較。すべての出力(CSV・HTML・画像の出力計画。export-all.ts)を、保存してある正解と比べる。
# compare-all.sh と違い、変える前のコードで基準を作り直さなくてよい(DB の型を変えたあとでも比べられる)。
#
# 比較には専用の DB(productdb_golden)を使う。ローカルの DB(productdb)で取込や画面の編集をしても正解はずれない。
# マイグレーションは比較のたびに専用 DB にも当てるので、本番と同じく「既存データにマイグレーションを当てた結果」で比べられる。
# Amazon の在庫は今日の日付で変わるため、今日は正解を作った日に固定する(AMAZON_TODAY)。
#
# 実行(product-db/ で。server/ からは npm run test:golden -- <コマンド>):
#   tools/csv-compare/golden.sh init     ローカルの DB を専用 DB に写し、今のコードの出力を正解として保存する(最初に1回)
#   tools/csv-compare/golden.sh          専用 DB にマイグレーションを当て、今のコードで出力して正解と比べる
#   tools/csv-compare/golden.sh update   違いを確かめて正しいと判断したら、今のコードの出力で正解を作り直す
#   --only <名前の一部> を付けると、その出力だけ作って比べる(例: --only amazon)
# 置き場所: product-db/tmp/golden/{expected,actual,today.txt}(git の管理外。商品データを含むため)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CMD="${1:-check}"
case "$CMD" in init|update|check) shift || true ;; --only) CMD=check ;; *) echo "usage: golden.sh [init|update|check] [--only <名前の一部>]" >&2; exit 2 ;; esac

DIR="${GOLDEN_DIR:-$ROOT/tmp/golden}"
CONTAINER="${PG_CONTAINER:-product-db-postgres}"
GOLDEN_DB="${GOLDEN_DB:-productdb_golden}"

# server/.env の DATABASE_URL から、接続ユーザー・元の DB 名・専用 DB の URL を作る
SRC_URL="$(grep '^DATABASE_URL=' "$ROOT/server/.env" | head -1 | cut -d= -f2- | tr -d '"')"
read -r PG_USER SRC_DB GOLDEN_URL < <(python3 -c '
import sys, urllib.parse as u
p = u.urlparse(sys.argv[1])
print(p.username, p.path.lstrip("/"), u.urlunparse(p._replace(path="/" + sys.argv[2])))
' "$SRC_URL" "$GOLDEN_DB")

psql_() { docker exec -i "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" "$@"; }

export_to() {
  local out="$1"; shift
  rm -rf "$out"
  (cd "$ROOT/server" && DATABASE_URL="$GOLDEN_URL" AMAZON_TODAY="$(cat "$DIR/today.txt")" \
    npx tsx src/scripts/export-all.ts --out "$out" "$@" 2>/dev/null | cut -f1,2)
}
migrate() {
  echo "== マイグレーション($GOLDEN_DB)"
  (cd "$ROOT/server" && DATABASE_URL="$GOLDEN_URL" npx prisma migrate deploy 2>&1 | grep -E "applied|No pending|Error" || true)
}

mkdir -p "$DIR"
case "$CMD" in
  init)
    echo "== ローカルの DB($SRC_DB)を $GOLDEN_DB に写す"
    psql_ -d "$SRC_DB" -c "DROP DATABASE IF EXISTS \"$GOLDEN_DB\"" -c "CREATE DATABASE \"$GOLDEN_DB\""
    docker exec "$CONTAINER" pg_dump -U "$PG_USER" -Fc "$SRC_DB" | docker exec -i "$CONTAINER" pg_restore -U "$PG_USER" -d "$GOLDEN_DB" --no-owner --no-privileges
    date +%F > "$DIR/today.txt"
    migrate
    echo "== 正解を作る(今日は $(cat "$DIR/today.txt") に固定)"
    export_to "$DIR/expected" "$@"
    echo "正解を保存しました: $DIR/expected"
    ;;
  update)
    [ -d "$DIR/expected" ] || { echo "正解がありません。先に golden.sh init を実行してください" >&2; exit 2; }
    migrate
    echo "== 正解を作り直す(今日は $(cat "$DIR/today.txt") に固定)"
    if [ $# -gt 0 ]; then
      # 一部だけ作り直す: その出力だけ書き出して、正解の同じ名前のものを置き換える
      tmp="$DIR/partial"; export_to "$tmp" "$@"
      for f in "$tmp"/*; do name="$(basename "$f")"; [ "$name" = _summary.tsv ] && continue; rm -rf "$DIR/expected/$name"; cp -R "$f" "$DIR/expected/$name"; done
      rm -rf "$tmp"
    else
      export_to "$DIR/expected"
    fi
    echo "正解を作り直しました: $DIR/expected"
    ;;
  check)
    [ -d "$DIR/expected" ] || { echo "正解がありません。先に golden.sh init を実行してください" >&2; exit 2; }
    migrate
    echo "== 今のコードで出力(今日は $(cat "$DIR/today.txt") に固定)"
    export_to "$DIR/actual" "$@"
    echo "== 正解との差分"
    if [ $# -gt 0 ]; then
      # 一部だけ比べる: 正解のうち、今回作った出力と同じ名前のものだけを比べる
      cmp="$DIR/expected-partial"; rm -rf "$cmp"; mkdir -p "$cmp"
      for f in "$DIR/actual"/*; do name="$(basename "$f")"; [ -e "$DIR/expected/$name" ] && cp -R "$DIR/expected/$name" "$cmp/$name"; done
      st=0; "$ROOT/tools/csv-compare/diff-outputs.sh" "$cmp" "$DIR/actual" || st=$?
      rm -rf "$cmp"; exit $st
    else
      "$ROOT/tools/csv-compare/diff-outputs.sh" "$DIR/expected" "$DIR/actual"
    fi
    ;;
esac
