// 入力項目の並び(lib/productFields.ts の定義から描画する)。新規登録・詳細の編集・バリエーションの編集で共通
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { Field, FormState } from "../lib/productFields";

// 入力候補のマスタ(画面を開いている間は1回だけ読む)
let masterCache: Promise<Record<string, string[]>> | null = null;
export function useMasterValues(): Record<string, string[]> {
  const [values, setValues] = useState<Record<string, string[]>>({});
  useEffect(() => {
    masterCache ??= api<Array<{ type: string; value: string }>>("/api/masters?activeOnly=1")
      .then((items) => {
        const grouped: Record<string, string[]> = {};
        for (const i of items) (grouped[i.type] ??= []).push(i.value);
        return grouped;
      })
      .catch(() => ({}));
    let alive = true;
    masterCache.then((v) => alive && setValues(v));
    return () => {
      alive = false;
    };
  }, []);
  return values;
}

type Props = {
  fields: Field[];
  state: FormState;
  onChange: (key: string, value: string | boolean) => void;
  readOnly?: Set<string>; // 表示だけにする項目(PL の親の行から作る商品の値など)
  readOnlyNote?: string; // 表示だけの項目のラベルに付ける説明
  idPrefix?: string; // 入力候補(datalist)の id が重ならないように
};

export function FieldGrid({ fields, state, onChange, readOnly, readOnlyNote, idPrefix = "f" }: Props) {
  const masters = useMasterValues();
  return (
    <div className="form-grid">
      {fields.map((f) => {
        const locked = readOnly?.has(f.key) ?? false;
        const label = locked && readOnlyNote ? `${f.label}（${readOnlyNote}）` : f.label;
        const value = state[f.key];
        if (f.type === "checkbox") {
          return (
            <label key={f.key} className="checkbox-filter" style={{ alignSelf: "end", paddingBottom: 8 }}>
              <input type="checkbox" checked={value === true} disabled={locked} onChange={(e) => onChange(f.key, e.target.checked)} />
              {label}
            </label>
          );
        }
        if (f.type === "textarea") {
          return (
            <div key={f.key} style={{ gridColumn: "1 / -1" }}>
              <label>{label}</label>
              <textarea
                value={(value as string) ?? ""}
                readOnly={locked}
                onChange={(e) => onChange(f.key, e.target.value)}
                style={{ width: "100%", minHeight: 70 }}
              />
            </div>
          );
        }
        if (f.type === "select") {
          const options = f.options ?? [];
          const current = (value as string) ?? "";
          return (
            <div key={f.key}>
              <label>{label}</label>
              <select value={current} disabled={locked} onChange={(e) => onChange(f.key, e.target.value)}>
                {options.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
                {current !== "" && !options.some(([v]) => v === current) && <option value={current}>{current}（台帳の値）</option>}
              </select>
            </div>
          );
        }
        const listId = f.master ? `${idPrefix}-master-${f.master}` : undefined;
        return (
          <div key={f.key}>
            <label>{label}</label>
            <input
              type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"}
              step={f.type === "number" ? "any" : undefined}
              list={locked ? undefined : listId}
              value={(value as string) ?? ""}
              readOnly={locked}
              placeholder={f.placeholder}
              onChange={(e) => onChange(f.key, e.target.value)}
            />
            {listId && !locked && (
              <datalist id={listId}>
                {(masters[f.master!] ?? []).map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
            )}
          </div>
        );
      })}
    </div>
  );
}
