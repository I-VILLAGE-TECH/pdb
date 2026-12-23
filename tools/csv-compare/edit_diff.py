#!/usr/bin/env python3
"""画面から価格を変えたあとの出力の確認(edit-check.sh から呼ぶ)。

変える前(before)と後(after)の全出力を比べ、変わった行が
  1. 価格を変えた商品(edits.json の型番・SKU を含む行、またはそのファイル)の行だけで、
  2. 変える前の行の価格の数字を、変えたあとの価格に置き換えた行と同じ(価格から出す割引率「49%OFF」の違いは認める)
であることを確かめる。説明できない違い(ほかの商品の行が変わった・価格以外も変わった)があれば終了コード 1。
変えた商品ごとに、価格の変わった行の数も出す(0 なら出力に価格が届いていない)。

実行: python3 edit_diff.py <before> <after> <edits.json>
"""
import csv
import io
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

before_dir, after_dir, edits_path = map(Path, sys.argv[1:4])
edits = [e for e in json.loads(edits_path.read_text(encoding="utf-8")) if e["productCode"] != "(見本なし)"]


def num_map(e):
    """変える前 → 後の価格の数字(同じ数字が別の値に変わるものは使わない)"""
    m = {}
    for k, old in e["before"].items():
        new = e["after"].get(k)
        if old is None or new is None or old == new:
            continue
        old, new = int(old) if float(old).is_integer() else old, int(new) if float(new).is_integer() else new
        if old in m and m[old] != new:
            m[old] = None
        else:
            m.setdefault(old, new)
    return {o: n for o, n in m.items() if n is not None}


products = []
for e in edits:
    codes = {e["productCode"].lower(), *[s.lower() for s in e["skus"]]}
    products.append((e, codes, num_map(e)))


def transform(line, m):
    for old in sorted(m, key=lambda x: -len(str(x))):
        new = m[old]
        if isinstance(old, int):
            line = re.sub(rf"(?<![\d.]){old:,}(?![\d])", f"{new:,}", line)
        line = re.sub(rf"(?<![\d.]){re.escape(str(old))}(?![\d])", str(new), line)
    return line


# 価格から計算して出す割引率の表示(楽天の商品名「49%OFF」・futureshop の独自コメント「37.0% OFF」)は、価格が変われば変わる
OFF_RE = re.compile(r"\d+(?:\.\d+)?%\s?OFF")


def norm(line):
    return OFF_RE.sub("%OFF", line)


def owners(text, fname):
    t = (text + " " + fname).lower()
    return [i for i, (_, codes, _) in enumerate(products) if any(c in t for c in codes)]


def records(rel, data):
    """CSV は1件ずつ(セルの中の改行で物理行が分かれるため)、ほかは行ごと。文字はバイトのまま比べる(latin-1)"""
    text = data.decode("latin-1")
    if rel.endswith(".csv"):
        first = text.split("\n", 1)[0]
        delim = "\t" if first.count("\t") > first.count(",") else ","
        try:
            return ["\x1f".join(r) for r in csv.reader(io.StringIO(text, newline=""), delimiter=delim)]
        except csv.Error:
            pass
    return text.splitlines()


def files(root):
    return {p.relative_to(root).as_posix(): p for p in root.rglob("*") if p.is_file() and p.name != "_summary.tsv"}


bf, af = files(before_dir), files(after_dir)
problems = []
changed_lines = Counter()
changed_files = defaultdict(set)
for rel in sorted(set(bf) | set(af)):
    if rel not in bf or rel not in af:
        own = owners("", rel)
        if not own:
            problems.append(f"{rel}: 片方にしか無い")
        continue
    b, a = bf[rel].read_bytes(), af[rel].read_bytes()
    if b == a:
        continue
    bl, al = records(rel, b), records(rel, a)
    removed = list((Counter(bl) - Counter(al)).elements())
    added = list((Counter(al) - Counter(bl)).elements())
    for line in added:
        own = owners(line, rel)
        hit = None
        for i in own:
            m = products[i][2]
            for j, r in enumerate(removed):
                if r is not None and norm(transform(r, m)) == norm(line):
                    hit = (i, j)
                    break
            if hit:
                break
        if hit:
            i, j = hit
            removed[j] = None
            changed_lines[i] += 1
            changed_files[i].add(rel.split("/")[0])
        else:
            problems.append(f"{rel}: 説明できない行(変えた商品の行でない、または価格以外も変わった): {line[:200]}")
    for r in removed:
        if r is not None:
            problems.append(f"{rel}: 消えた行: {r[:200]}")

print("変えた商品ごとの、価格が変わった出力の行")
for i, (e, _, m) in enumerate(products):
    print(f"  {e['group']}\t{e['productCode']}\t{e['how']}\t{changed_lines[i]} 行\t{', '.join(sorted(changed_files[i]))}")
    if changed_lines[i] == 0:
        problems.append(f"{e['productCode']}: 価格を変えたのに、出力の行が変わっていない")
if problems:
    print(f"\n説明できない違い {len(problems)} 件")
    for p in problems[:80]:
        print("  " + p)
    sys.exit(1)
print("\nすべて説明できる違いだけ(価格を変えた商品の、価格の数字だけが変わった)")
