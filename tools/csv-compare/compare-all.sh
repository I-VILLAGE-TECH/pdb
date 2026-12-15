#!/usr/bin/env bash
# 出力の作り方を変えたときに、変える前(基準のブランチ)と今の作業ツリーで、すべての出力が一致するかを比べる。
# 同じローカル DB を読むので、DB の中身は変えずに実行すること(取込や画面での編集をはさまない)。
# 実行: tools/csv-compare/compare-all.sh [基準のブランチ(既定 main)] [--only <名前の一部>]
#   結果: /tmp/product-db-compare/{base,head} と、差分のあるファイルの一覧
#   KEEP_BASE=1: 前回作った基準の出力(base)を使い回す。DB の型を変えるマイグレーションの前に基準だけ作っておくときに使う
#   BASE_ONLY=1: 基準の出力だけ作って終わる
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASE_REF="${1:-main}"
shift || true
# 作業用ツリーの中で解決すると HEAD などがずれるので、ここでコミットに直す
BASE_REF="$(git -C "$ROOT" rev-parse --verify "$BASE_REF^{commit}")"
WORK="${COMPARE_WORK:-/tmp/product-db-compare}"
WT="$WORK/worktree"

if [ "${KEEP_BASE:-}" = 1 ] && [ -d "$WORK/base" ]; then rm -rf "$WORK/head"; else KEEP_BASE=; rm -rf "$WORK/base" "$WORK/head"; fi
mkdir -p "$WORK"
if [ ! -d "$WT" ]; then git -C "$ROOT" worktree add --detach "$WT" "$BASE_REF" >/dev/null; fi
git -C "$WT" checkout --quiet --detach "$BASE_REF"
ln -sfn "$ROOT/server/node_modules" "$WT/server/node_modules"
cp "$ROOT/server/.env" "$WT/server/.env" 2>/dev/null || true
# 基準側に export-all.ts が無いブランチでも動くよう、今のものを使う
cp "$ROOT/server/src/scripts/export-all.ts" "$WT/server/src/scripts/export-all.ts"

if [ -z "${KEEP_BASE:-}" ]; then
  echo "== 基準 ($BASE_REF)"
  (cd "$WT/server" && npx tsx src/scripts/export-all.ts --out "$WORK/base" "$@" 2>/dev/null | cut -f1,2)
else
  echo "== 基準 (前回の出力を使う: $WORK/base)"
fi
if [ "${BASE_ONLY:-}" = 1 ]; then exit 0; fi
echo "== 作業ツリー"
(cd "$ROOT/server" && npx tsx src/scripts/export-all.ts --out "$WORK/head" "$@" 2>/dev/null | cut -f1,2)

echo "== 差分"
# 違うファイルごとに、認めた違い(allowed_diff.py の説明)だけかを判定する
status=0
while IFS= read -r f; do
  rel="${f#$WORK/base/}"
  echo "$rel"
  if [ ! -f "$WORK/head/$rel" ]; then echo "  作業中の出力に無い"; status=1; continue; fi
  python3 "$ROOT/tools/csv-compare/allowed_diff.py" "$f" "$WORK/head/$rel" || status=1
done < <(diff -rq -x _summary.tsv "$WORK/base" "$WORK/head" 2>&1 | sed -n 's/^Files \(.*\) and .* differ$/\1/p')
only=$(diff -rq -x _summary.tsv "$WORK/base" "$WORK/head" | grep '^Only in' || true)
if [ -n "$only" ]; then echo "$only"; status=1; fi
if [ $status -eq 0 ]; then echo "すべて一致(認めた違いを除く)"; else echo "認めていない違いがあります"; fi
exit $status
