#!/usr/bin/env bash
# 画面から価格を変えたときの確認。価格の自動計算(server/src/lib/priceCalc.ts)が保存のたびに動き、出力に正しく出るかを確かめる。
#   1. 正解用の DB(productdb_golden)を比較用の DB(productdb_editcheck)に写し、全出力を作る(before)
#   2. API サーバーを起動し、見本の商品の定価・率・価格の決め方を画面と同じ API で変える(server/test/roundtrip/edit-prices.ts)
#      変えたあとの DB の価格が、率から計算し直した値と同じかも確かめる
#   3. もう一度全出力を作り(after)、価格を変えた商品の価格の数字だけが変わったかを確かめる(edit_diff.py)
# 結果: product-db/tmp/editcheck/(edits.json・edits.txt・output_check.txt)
# 実行(product-db/ で): tools/csv-compare/edit-check.sh   ※ 約3分。先に golden.sh init が必要
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIR="${EDITCHECK_DIR:-$ROOT/tmp/editcheck}"
CONTAINER="${PG_CONTAINER:-product-db-postgres}"
SRC_DB="${GOLDEN_DB:-productdb_golden}"
EC_DB="${EDITCHECK_DB:-productdb_editcheck}"
PORT="${EDITCHECK_PORT:-18082}"
TODAY_FILE="$ROOT/tmp/golden/today.txt"
[ -f "$TODAY_FILE" ] || { echo "正解用の DB がありません。先に tools/csv-compare/golden.sh init を実行してください" >&2; exit 2; }

SRC_URL="$(grep '^DATABASE_URL=' "$ROOT/server/.env" | head -1 | cut -d= -f2- | tr -d '"')"
read -r PG_USER EC_URL < <(python3 -c '
import sys, urllib.parse as u
p = u.urlparse(sys.argv[1])
print(p.username, u.urlunparse(p._replace(path="/" + sys.argv[2])))
' "$SRC_URL" "$EC_DB")

rm -rf "$DIR"; mkdir -p "$DIR"
export_to() {
  (cd "$ROOT/server" && DATABASE_URL="$EC_URL" AMAZON_TODAY="$(cat "$TODAY_FILE")" \
    npx tsx src/scripts/export-all.ts --out "$1" 2>/dev/null | cut -f1,2 | grep -i error || true)
}

echo "== $SRC_DB を $EC_DB に写す"
docker exec -i "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$SRC_DB" \
  -c "DROP DATABASE IF EXISTS \"$EC_DB\"" -c "CREATE DATABASE \"$EC_DB\""
docker exec "$CONTAINER" pg_dump -U "$PG_USER" -Fc "$SRC_DB" | docker exec -i "$CONTAINER" pg_restore -U "$PG_USER" -d "$EC_DB" --no-owner --no-privileges
(cd "$ROOT/server" && DATABASE_URL="$EC_URL" npx prisma migrate deploy >/dev/null 2>&1)

echo "== 出力(変える前)"
export_to "$DIR/before"

echo "== API サーバーを起動(:$PORT)"
(cd "$ROOT/server" && DATABASE_URL="$EC_URL" PORT="$PORT" UPLOADS_DIR="$DIR/uploads" exec npx tsx src/index.ts >"$DIR/server.log" 2>&1) &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true; lsof -ti tcp:"$PORT" | xargs kill 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -sf "http://localhost:$PORT/healthz" >/dev/null && break; sleep 1; done
curl -sf "http://localhost:$PORT/healthz" >/dev/null || { echo "サーバーが起動しませんでした($DIR/server.log)" >&2; exit 1; }

echo "== 見本の商品の価格を画面と同じ API で変える"
st=0
(cd "$ROOT/server" && DATABASE_URL="$EC_URL" RT_API="http://localhost:$PORT" RT_OUT="$DIR" npx tsx test/roundtrip/edit-prices.ts) | tee "$DIR/edits.txt" || st=1
kill $SERVER_PID 2>/dev/null || true
lsof -ti tcp:"$PORT" | xargs kill 2>/dev/null || true

echo "== 出力(変えたあと)"
export_to "$DIR/after"

echo "== 出力の確認(詳細: $DIR/output_check.txt)"
PYTHONDONTWRITEBYTECODE=1 python3 "$ROOT/tools/csv-compare/edit_diff.py" "$DIR/before" "$DIR/after" "$DIR/edits.json" >"$DIR/output_check.txt" 2>&1 || st=1
cat "$DIR/output_check.txt" | head -60
exit $st
