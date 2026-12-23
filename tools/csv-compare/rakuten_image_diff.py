"""楽天の画像の名前を切り替える前と後の楽天 CSV を比べる(rakuten-image-check.sh から呼ぶ)

違ってよいのは画像のパスだけ:
- 切り替えた後の CSV の新しいパスを、同じ元画像の今の通し番号のパスに戻すと、切り替える前と同じになること
- 新しいパスはすべて登録済み(= 画像の ZIP に入っている)こと
- 今の通し番号のまま残ったパス(新しい名前の無い画像)は数を出す
使い方: rakuten_image_diff.py <before> <after> <item_images.json>
"""
import csv
import io
import json
import re
import sys
from pathlib import Path

before_dir, after_dir, mapping_file = map(Path, sys.argv[1:4])
items = json.load(open(mapping_file, encoding="utf-8"))
new_to_legacy = {i["path"]: i["legacyPath"] for i in items}
registered = set(new_to_legacy)

PATH = re.compile(r"(?:cf|pl)_img_(?:v2|rakuten)/[a-z0-9_-]+/[a-z0-9_.-]+")


def records(path: Path):
    text = path.read_text(encoding="utf-8", errors="replace")
    return list(csv.reader(io.StringIO(text)))


ng = []
summary = []
for after in sorted(after_dir.glob("rakuten_*.csv")):
    before = before_dir / after.name
    if not before.exists():
        ng.append(f"{after.name}: 切り替える前の出力が無い")
        continue
    b, a = records(before), records(after)
    if len(b) != len(a):
        ng.append(f"{after.name}: 行数が違う({len(b)} → {len(a)})")
        continue
    changed = new_paths = legacy_left = new_only = 0
    for i, (rb, ra) in enumerate(zip(b, a)):
        if rb == ra:
            legacy_left += sum(len([p for p in PATH.findall(c) if "_img_rakuten/" in p]) for c in ra)
            continue
        changed += 1
        restored = []
        for c in ra:
            def back(m):
                p = m.group(0)
                if p not in new_to_legacy:
                    return p
                return new_to_legacy[p] or f"<なし:{p}>"
            restored.append(PATH.sub(back, c))
        for c in ra:
            for p in PATH.findall(c):
                if "_img_v2/" in p:
                    new_paths += 1
                    if p not in registered:
                        ng.append(f"{after.name} {i + 1} 行目: 登録されていないパス {p}")
                else:
                    legacy_left += 1
        if restored != rb:
            # 今の通し番号には無く、新しい名前だけにある画像(切り替える前は「画像がアップロードされていません」で空だった)
            if any("<なし:" in c for c in restored):
                new_only += 1
                continue
            diff = [(j, x, y) for j, (x, y) in enumerate(zip(rb, restored)) if x != y][:2]
            ng.append(f"{after.name} {i + 1} 行目: 画像のパス以外も違う {diff!r:.300}")
    summary.append(f"{after.name}\t変わった行 {changed}\t新しいパス {new_paths}\t通し番号のまま {legacy_left}\t新しい名前だけの画像がある行 {new_only}")

print("\n".join(summary))
if ng:
    print(f"\nNG {len(ng)} 件")
    print("\n".join(ng[:60]))
    sys.exit(1)
print("\n画像のパスだけが変わった(新しいパスはすべて登録済み)")
