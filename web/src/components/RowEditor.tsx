// バリエーションの追加・編集。PL は台帳(ペンダントライト一覧)の1行の全項目と行ごとの画像(M01〜F06)を編集する。
// PL の親の行(代表)を保存すると、サーバーが取込と同じ変換で商品の値・画像を作り直す
import { useState } from "react";
import { api, type Variation } from "../lib/api";
import {
  CF_VARIATION_FIELDS,
  PL_ROW_IMAGE_SLOTS,
  PL_ROW_SECTIONS,
  fieldsOf,
  rowImagePayload,
  rowImageState,
  toPayload,
  toState,
  type FormState,
} from "../lib/productFields";
import { FieldGrid } from "./FieldGrid";
import { AUTO_NOTE, applyPlRowAuto, plRowAutoKeys } from "../lib/priceAuto";
import { Modal } from "./filters";

type Props = {
  productId: number;
  productCode: string;
  isPl: boolean;
  variation: Variation | null; // null は追加
  nextNo: number;
  defaults?: Partial<Variation>; // 追加のときの初期値
  onClose: () => void;
  onSaved: () => void;
};

export function RowEditor({ productId, productCode, isPl, variation, nextNo, defaults, onClose, onSaved }: Props) {
  const fields = isPl ? fieldsOf(PL_ROW_SECTIONS, "PL") : CF_VARIATION_FIELDS;
  const [state, setState] = useState<FormState>(() =>
    toState(fields, (variation ?? { listed: true, stockQty: 0, ...defaults }) as Record<string, unknown>)
  );
  const [images, setImages] = useState<Record<string, string>>(() => rowImageState(variation?.images));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const no = variation?.variationNo ?? nextNo;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const payload = toPayload(fields, state);
      if (payload.skuCode == null) delete payload.skuCode; // 追加で空なら「型番+枝番」で付ける
      payload.stockQty = (payload.stockQty as number | null) ?? 0;
      if (isPl) payload.imageName = images.MAIN1?.trim() || null; // 行のメイン画像1(台帳 CV)
      const saved = variation
        ? await api<Variation>(`/api/products/${productId}/variations/${variation.id}`, { method: "PUT", body: JSON.stringify(payload) })
        : await api<Variation>(`/api/products/${productId}/variations`, { method: "POST", body: JSON.stringify({ ...payload, variationNo: no }) });
      if (isPl) {
        await api(`/api/products/${productId}/variations/${saved.id}/images`, { method: "PUT", body: JSON.stringify(rowImagePayload(images)) });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  // PL は率・定価などを入れると価格を計算して出す(保存のときはサーバーが計算し直す)
  const set = (key: string, value: string | boolean) => setState((s) => (isPl ? applyPlRowAuto({ ...s, [key]: value }) : { ...s, [key]: value }));
  const title = variation ? `${isPl ? "台帳の行" : "バリエーション"}の編集（${variation.skuCode}）` : `${isPl ? "台帳の行" : "バリエーション"}の追加（${productCode} 枝番 ${no}）`;

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={save} style={{ maxHeight: "75vh", overflowY: "auto", minWidth: "min(1100px, 90vw)" }}>
        {error && <div className="error">{error}</div>}
        {isPl ? (
          <>
            {PL_ROW_SECTIONS.map((section) => (
              <div key={section.title} style={{ marginBottom: 12 }}>
                <h4 style={{ margin: "8px 0" }}>{section.title}</h4>
                <FieldGrid fields={section.fields} state={state} onChange={set} readOnly={plRowAutoKeys(state)} readOnlyNote={AUTO_NOTE} idPrefix="row" />
              </div>
            ))}
            <h4 style={{ margin: "8px 0" }}>行ごとの画像（ファイル名）</h4>
            <div className="form-grid">
              {PL_ROW_IMAGE_SLOTS.flatMap((slot) =>
                Array.from({ length: slot.count }, (_, i) => {
                  const key = `${slot.imageType}${i + 1}`;
                  return (
                    <div key={key}>
                      <label>
                        {slot.prefix}
                        {String(i + 1).padStart(2, "0")}
                      </label>
                      <input value={images[key] ?? ""} onChange={(e) => setImages((s) => ({ ...s, [key]: e.target.value }))} />
                    </div>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <FieldGrid fields={fields} state={state} onChange={set} idPrefix="row" />
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16, position: "sticky", bottom: 0, background: "var(--panel-bg, #fff)", paddingTop: 8 }}>
          <button type="button" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? "保存中…" : variation ? "保存" : "追加する"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
