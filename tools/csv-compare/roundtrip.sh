#!/usr/bin/env bash
# 画面から登録した商品でも、台帳を取り込んだ商品と同じ出力(CSV・HTML・画像の出力計画)になるかを確かめる。
#   1. 正解用の DB(productdb_golden。golden.sh init で作る)を比較用の DB(productdb_roundtrip)に写す
#   2. 今のコードで全出力を作る(取込のまま = before)
#   3. API サーバーを比較用の DB で起動し、見本の商品を画面と同じ API で登録し直す(server/test/roundtrip/recreate.ts)
#   4. もう一度全出力を作り(画面で登録し直した = after)、before と比べる
# 結果: product-db/tmp/roundtrip/
#   samples.tsv          見本の商品と、API で登録できなかったもの
#   db_diff_summary.tsv  取込と画面登録で値が違ったカラムの一覧(何件の見本で違ったか)
#   db_diff.tsv          見本ごとの値の違い
#   output_diff.txt      出力の違い(diff-outputs.sh の結果)
# 実行(product-db/ で): tools/csv-compare/roundtrip.sh   ※ 約5分。ローカルの DB と正解用の DB は変えない
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIR="${ROUNDTRIP_DIR:-$ROOT/tmp/roundtrip}"
CONTAINER="${PG_CONTAINER:-product-db-postgres}"
SRC_DB="${GOLDEN_DB:-productdb_golden}"
RT_DB="${ROUNDTRIP_DB:-productdb_roundtrip}"
PORT="${ROUNDTRIP_PORT:-18080}"
TODAY_FILE="$ROOT/tmp/golden/today.txt"
[ -f "$TODAY_FILE" ] || { echo "正解用の DB がありません。先に tools/csv-compare/golden.sh init を実行してください" >&2; exit 2; }

SRC_URL="$(grep '^DATABASE_URL=' "$ROOT/server/.env" | head -1 | cut -d= -f2- | tr -d '"')"
read -r PG_USER RT_URL < <(python3 -c '
import sys, urllib.parse as u
p = u.urlparse(sys.argv[1])
print(p.username, u.urlunparse(p._replace(path="/" + sys.argv[2])))
' "$SRC_URL" "$RT_DB")

rm -rf "$DIR"; mkdir -p "$DIR"
export_to() {
  (cd "$ROOT/server" && DATABASE_URL="$RT_URL" AMAZON_TODAY="$(cat "$TODAY_FILE")" \
    npx tsx src/scripts/export-all.ts --out "$1" 2>/dev/null | cut -f1,2 | grep -i error || true)
}

echo "== $SRC_DB を $RT_DB に写す"
docker exec -i "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$SRC_DB" \
  -c "DROP DATABASE IF EXISTS \"$RT_DB\"" -c "CREATE DATABASE \"$RT_DB\""
docker exec "$CONTAINER" pg_dump -U "$PG_USER" -Fc "$SRC_DB" | docker exec -i "$CONTAINER" pg_restore -U "$PG_USER" -d "$RT_DB" --no-owner --no-privileges
(cd "$ROOT/server" && DATABASE_URL="$RT_URL" npx prisma migrate deploy >/dev/null 2>&1)

echo "== 出力(取込のまま)"
export_to "$DIR/before"

echo "== API サーバーを起動(:$PORT)"
# 元の商品の型番を変えてから同じ型番で登録し直すため、手で入れた型番の確かめ(欠番の再利用など)は飛ばす
(cd "$ROOT/server" && DATABASE_URL="$RT_URL" PORT="$PORT" UPLOADS_DIR="$DIR/uploads" ROUNDTRIP_SKIP_CODE_CHECK=1 exec npx tsx src/index.ts >"$DIR/server.log" 2>&1) &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true; pkill -f "PORT=$PORT" 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -sf "http://localhost:$PORT/healthz" >/dev/null && break; sleep 1; done
curl -sf "http://localhost:$PORT/healthz" >/dev/null || { echo "サーバーが起動しませんでした($DIR/server.log)" >&2; exit 1; }

echo "== 見本の商品を画面と同じ API で登録し直す"
(cd "$ROOT/server" && DATABASE_URL="$RT_URL" RT_API="http://localhost:$PORT" RT_OUT="$DIR" npx tsx test/roundtrip/recreate.ts)
kill $SERVER_PID 2>/dev/null || true
lsof -ti tcp:"$PORT" | xargs kill 2>/dev/null || true

echo "== 出力(画面で登録し直したあと)"
export_to "$DIR/after"

echo "== 出力の違い(詳細: $DIR/output_diff.txt)"
st=0; "$ROOT/tools/csv-compare/diff-outputs.sh" "$DIR/before" "$DIR/after" >"$DIR/output_diff.txt" 2>&1 || st=$?
grep -vE '^ ' "$DIR/output_diff.txt" | grep -v "^認めた違いだけ" || true
echo "DB の値の違い: $DIR/db_diff_summary.tsv"
exit $st
