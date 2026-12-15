#!/usr/bin/env python3
"""基準と作業中の出力ファイルの違いが「認めた違い」だけかを判定する(compare-all.sh から呼ぶ)。

認めた違い(出力を台帳セルの写しから通常のカラムへ切り替えたときに、正しくなる方向の違い。2026-12-15 了承):
  1. 計算誤差の桁: 台帳の計算式の結果(10.200000000000001 等)が、カラムでは 10.2 になる
  2. 前後の空白: 台帳のセルの前後の空白(「日本電興 」等)が、カラムでは落ちる
セル(または行)の中の文字を、この2つで正規化してから比べる。正規化しても違えば認めていない違いとして例を出す。
HTML はセルの値が行をまたぐ(セル末尾の改行で行がずれる)ため、ファイル全体でタグの前後の空白・改行を除いて比べる。

実行: allowed_diff.py <基準のファイル> <作業中のファイル>
終了コード: 0 = 一致または認めた違いだけ / 1 = 認めていない違いあり
"""
import csv
import io
import re
import sys

# 小数部が10桁以上の数(計算誤差の出た浮動小数点)。15桁目あたりの誤差を落とした値に直す
FLOAT_ARTIFACT = re.compile(r"\d+\.\d{10,}")


def js_number(x: float) -> str:
    # JavaScript の数値の文字列化と同じ形(整数なら小数点を付けない)
    return str(int(x)) if x == int(x) else repr(x)


def normalize(text: str) -> str:
    text = FLOAT_ARTIFACT.sub(lambda m: js_number(round(float(m.group(0)), 10)), text)
    return text.strip()


def rows_of(path: str):
    data = open(path, "rb").read().decode("utf-8", errors="replace")
    if path.endswith(".csv"):
        return list(csv.reader(io.StringIO(data)))
    return [[line] for line in data.splitlines()]


# HTML: タグの前後の空白・改行(セルの値の前後の空白にあたる)を除く
TAG_SPACE = re.compile(r"\s*(<[^>]*>)\s*")


def html_equal(base_path: str, head_path: str) -> bool:
    def norm(path: str) -> str:
        text = open(path, "rb").read().decode("utf-8", errors="replace")
        text = FLOAT_ARTIFACT.sub(lambda m: js_number(round(float(m.group(0)), 10)), text)
        return TAG_SPACE.sub(r"\1", text).strip()

    return norm(base_path) == norm(head_path)


def main() -> int:
    base_path, head_path = sys.argv[1], sys.argv[2]
    if base_path.endswith(".html") and html_equal(base_path, head_path):
        print("  認めた違いだけ(HTML: 計算誤差の桁・タグの前後の空白)")
        return 0
    base, head = rows_of(base_path), rows_of(head_path)
    if len(base) != len(head):
        print(f"  行数が違う: 基準 {len(base)} / 作業中 {len(head)}")
        return 1
    header = base[0] if base else []
    allowed = 0
    bad = []
    for i, (b, h) in enumerate(zip(base, head)):
        if b == h:
            continue
        if len(b) != len(h):
            bad.append(f"{i + 1}行目: 列数が違う")
            continue
        for j, (x, y) in enumerate(zip(b, h)):
            if x == y:
                continue
            if normalize(x) == normalize(y):
                allowed += 1
            else:
                col = header[j] if j < len(header) else str(j + 1)
                bad.append(f"{i + 1}行目 {col}: {x[:80]!r} -> {y[:80]!r}")
    if bad:
        print(f"  認めていない違い {len(bad)} 件(認めた違い {allowed} セル)")
        for line in bad[:10]:
            print("   ", line)
        return 1
    print(f"  認めた違いだけ({allowed} セル: 計算誤差の桁・前後の空白)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
