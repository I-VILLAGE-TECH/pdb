#!/usr/bin/env bash
# 2つの出力フォルダ(export-all.ts の --out)を比べ、違うファイルごとに認めた違い(allowed_diff.py の説明)だけかを判定する。
# compare-all.sh と golden.sh から使う
# 実行: tools/csv-compare/diff-outputs.sh <基準のフォルダ> <比べるフォルダ>
#   終了コード: 0 = すべて一致(認めた違いを除く) / 1 = 認めていない違いがある
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASE="${1:?基準のフォルダ}"
HEAD="${2:?比べるフォルダ}"

status=0
while IFS= read -r f; do
  rel="${f#$BASE/}"
  echo "$rel"
  if [ ! -f "$HEAD/$rel" ]; then echo "  比べる側に無い"; status=1; continue; fi
  PYTHONDONTWRITEBYTECODE=1 python3 "$ROOT/tools/csv-compare/allowed_diff.py" "$f" "$HEAD/$rel" || status=1
done < <(diff -rq -x _summary.tsv "$BASE" "$HEAD" 2>&1 | sed -n 's/^Files \(.*\) and .* differ$/\1/p')
only=$(diff -rq -x _summary.tsv "$BASE" "$HEAD" | grep '^Only in' || true)
if [ -n "$only" ]; then echo "$only"; status=1; fi
if [ $status -eq 0 ]; then echo "すべて一致(認めた違いを除く)"; else echo "認めていない違いがあります"; fi
exit $status
