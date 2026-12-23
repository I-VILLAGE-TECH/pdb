#!/usr/bin/env bash
# 楽天の画像の名前を「商品ごとの名前」に切り替える流れの確認(server/src/lib/rakuten/rakutenItemImages.ts)
#   1. 正解用の DB(productdb_golden)を比較用の DB(productdb_rakutenimg)に写し、楽天の CSV を作る(before)
#   2. 全商品の画像を新しい名前で出す計画を作って登録し、名前・フォルダを確かめてから切り替える(server/test/roundtrip/rakuten-images.ts)
#   3. もう一度楽天の CSV を作り(after)、画像のパスだけが変わったかを確かめる(rakuten_image_diff.py)
# 結果: product-db/tmp/rakutenimg/(item_images.txt・item_images.json・output_check.txt)
# 実行(product-db/ で): tools/csv-compare/rakuten-image-check.sh   ※ 先に golden.sh init が必要
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIR="${RAKUTENIMG_DIR:-$ROOT/tmp/rakutenimg}"
CONTAINER="${PG_CONTAINER:-product-db-postgres}"
SRC_DB="${GOLDEN_DB:-productdb_golden}"
RI_DB="${RAKUTENIMG_DB:-productdb_rakutenimg}"
TODAY_FILE="$ROOT/tmp/golden/today.txt"
[ -f "$TODAY_FILE" ] || { echo "正解用の DB がありません。先に tools/csv-compare/golden.sh init を実行してください" >&2; exit 2; }

SRC_URL="$(grep '^DATABASE_URL=' "$ROOT/server/.env" | head -1 | cut -d= -f2- | tr -d '"')"
read -r PG_USER RI_URL < <(python3 -c '
import sys, urllib.parse as u
p = u.urlparse(sys.argv[1])
print(p.username, u.urlunparse(p._replace(path="/" + sys.argv[2])))
' "$SRC_URL" "$RI_DB")

rm -rf "$DIR"; mkdir -p "$DIR"
export_to() {
  (cd "$ROOT/server" && DATABASE_URL="$RI_URL" AMAZON_TODAY="$(cat "$TODAY_FILE")" \
    npx tsx src/scripts/export-all.ts --out "$1" --only rakuten 2>/dev/null | cut -f1,2 | grep -i error || true)
}

echo "== $SRC_DB を $RI_DB に写す"
docker exec -i "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$SRC_DB" \
  -c "DROP DATABASE IF EXISTS \"$RI_DB\"" -c "CREATE DATABASE \"$RI_DB\""
docker exec "$CONTAINER" pg_dump -U "$PG_USER" -Fc "$SRC_DB" | docker exec -i "$CONTAINER" pg_restore -U "$PG_USER" -d "$RI_DB" --no-owner --no-privileges
(cd "$ROOT/server" && DATABASE_URL="$RI_URL" npx prisma migrate deploy >/dev/null 2>&1)

echo "== 楽天の CSV(切り替える前)"
export_to "$DIR/before"

echo "== 新しい名前で画像を出して登録し、切り替える"
st=0
(cd "$ROOT/server" && DATABASE_URL="$RI_URL" RT_OUT="$DIR" npx tsx test/roundtrip/rakuten-images.ts) || st=1

echo "== 楽天の CSV(切り替えた後)"
export_to "$DIR/after"

echo "== 出力の確認(詳細: $DIR/output_check.txt)"
PYTHONDONTWRITEBYTECODE=1 python3 "$ROOT/tools/csv-compare/rakuten_image_diff.py" "$DIR/before" "$DIR/after" "$DIR/item_images.json" >"$DIR/output_check.txt" 2>&1 || st=1
head -80 "$DIR/output_check.txt"
exit $st
