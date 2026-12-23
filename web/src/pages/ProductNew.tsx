import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, CATEGORY_LABEL, CF_ARRIVAL_OPTIONS, KIND_LABEL, Maker, Product, STATUS_LABEL } from "../lib/api";
import { FieldGrid, useMasterValues } from "../components/FieldGrid";
import {
  FAN_FIELDS,
  LIGHTING_FIELDS,
  PL_ROW_IMAGE_SLOTS,
  PL_ROW_SECTIONS,
  PRODUCT_SECTIONS,
  fieldsOf,
  rowImagePayload,
  toPayload,
  toState,
  type FormState,
} from "../lib/productFields";
import { AUTO_NOTE, applyCfAuto, applyPlRowAuto, cfAutoKeys, defaultCfAddon, plRowAutoKeys } from "../lib/priceAuto";

type ParentKeys = { product: string[]; lighting: string[]; imageTypes: string[] };

// 型番の採番(サーバーの lib/productCode.ts と同じ区分)
type CodeProposal = { productCode: string; skuCode: string; seqNo: number; branchNo: number | null };
const PL_MODES = [
  { value: "NEW_SERIES", label: "新しいシリーズ（通番を＋1）" },
  { value: "NEW_MODEL", label: "同じシリーズの別モデル（サイズ・灯数違い。枝番を＋1）" },
  { value: "VARIANT", label: "色違い・取付方法違い（通番・枝番はそのまま）" },
];
const PL_MOUNT_OPTIONS = [
  { value: "E", label: "E 簡易" },
  { value: "W", label: "W 電気工事" },
  { value: "D", label: "D ダクトレール" },
  { value: "B", label: "B 直付・埋込" },
];
const CF_GENRE_OPTIONS = [
  { value: "F", label: "F 単体シーリングファン" },
  { value: "E", label: "E 単体シーリングファンライト（一体型）" },
  { value: "C", label: "C 組み合わせシーリングファン" },
  { value: "B", label: "B 組み合わせシーリングファンライト" },
  { value: "L", label: "L ライト単体" },
  { value: "O", label: "O その他（延長パイプなど）" },
];

export function ProductNew() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [makers, setMakers] = useState<Maker[]>([]);
  const masterValues = useMasterValues();
  const [parentKeys, setParentKeys] = useState<ParentKeys>({ product: [], lighting: [], imageTypes: [] });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const [head, setHead] = useState({
    productCode: "",
    category: params.get("category") === "CEILING_FAN" ? "CEILING_FAN" : "PENDANT_LIGHT",
    productKind: "SINGLE",
    name: "",
    makerId: "",
    status: "ACTIVE",
  });
  const allProductFields = useMemo(() => PRODUCT_SECTIONS.flatMap((s) => s.fields), []);
  const rowFields = useMemo(() => fieldsOf(PL_ROW_SECTIONS, "PL"), []);
  // 価格の決め方の既定は値引き販売(率は手打ち。CF の加算額は種別・延長パイプから既定値を入れる)
  const [form, setForm] = useState<FormState>(() => toState(allProductFields, { priceMode: "DISCOUNT", channelPriceMode: "DIVIDE" }));
  const [addonTouched, setAddonTouched] = useState(false);
  const [lighting, setLighting] = useState<FormState>(() => toState(LIGHTING_FIELDS, null));
  const [fan, setFan] = useState<FormState>(() => toState(FAN_FIELDS, null));
  // PL の親の行(V01)。台帳と同じく、寸法・電球・定価などは行で入れ、商品の値は保存のときサーバーが行から作る
  const [row, setRow] = useState<FormState>(() => toState(rowFields, { listed: true, rowKind: "単品", priceMode: "DISCOUNT", priceAddon: 3000 }));
  const [rowImages, setRowImages] = useState<Record<string, string>>({});

  // 型番は「型番を決める項目」を入れると自動で決まる(サーバーで採番)。台帳に無い形の型番だけ手で入れる
  // 形式は商品種別で決まる(シーリングファンは CF、ペンダントライトは PL)
  const scheme: "PL" | "CF" = head.category === "CEILING_FAN" ? "CF" : "PL";
  const [manualCode, setManualCode] = useState(false);
  // otherSheet: その他別管理一覧FS の商品(型番 OPAW-0010-BK。取付方法の記号は無い)
  const [plNum, setPlNum] = useState({ mode: "NEW_SERIES", baseCode: "", mount: "E", color: "", otherSheet: false });
  const [cfNum, setCfNum] = useState({ series: "", genre: "F" });
  const [proposal, setProposal] = useState<CodeProposal | null>(null);
  const [proposalError, setProposalError] = useState("");

  function numberingPayload() {
    const makerId = head.makerId ? Number(head.makerId) : undefined;
    return scheme === "PL"
      ? {
          scheme,
          makerId,
          mode: plNum.mode,
          baseCode: plNum.mode === "NEW_SERIES" ? null : plNum.baseCode,
          ...(plNum.otherSheet ? { otherSheet: true } : { mount: plNum.mount }),
          color: plNum.color.toUpperCase(),
        }
      : { scheme, makerId, series: cfNum.series.toUpperCase(), genre: cfNum.genre };
  }

  // 型番を決める項目がそろっているか(そろうまでは候補を出さない)
  const numberingReady =
    !!head.makerId &&
    (scheme === "PL"
      ? !!plNum.color.trim() && (plNum.mode === "NEW_SERIES" || !!plNum.baseCode.trim())
      : /^[A-Za-z]$/.test(cfNum.series));

  // 項目を入れたら型番の候補を出す(入力の途中で何度も呼ばないよう少し待つ)
  useEffect(() => {
    setProposal(null);
    setProposalError("");
    if (manualCode || !numberingReady) return;
    const t = setTimeout(() => {
      api<CodeProposal>("/api/products/code-proposal", { method: "POST", body: JSON.stringify(numberingPayload()) })
        .then(setProposal)
        .catch((err) => setProposalError(err instanceof Error ? err.message : String(err)));
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualCode, numberingReady, scheme, head.makerId, plNum, cfNum]);

  // 型番を決める項目は、商品の項目としても保存する(台帳の同じ列)
  function codeFieldsPayload(): Record<string, unknown> {
    return scheme === "PL"
      ? plNum.otherSheet
        ? { colorCode: plNum.color.trim().toUpperCase() || null, otherSheet: true }
        : { colorCode: plNum.color.trim().toUpperCase() || null, genreCode: plNum.mount }
      : { seriesCode: cfNum.series.trim().toUpperCase() || null, genreCode: cfNum.genre };
  }

  const isLighting = head.category === "PENDANT_LIGHT" || head.category === "CEILING_LIGHT";
  const isFan = head.category === "CEILING_FAN";

  // CF の加算額の既定値: モーターを含む商品は 3450、延長パイプは長さで 500〜1500(資料 09 §2-6)。手で直したら変えない
  useEffect(() => {
    if (scheme !== "CF" || addonTouched) return;
    setForm((s) => applyCfAuto({ ...s, priceAddon: String(defaultCfAddon(cfNum.genre, fan.extensionPipe)) }));
  }, [scheme, addonTouched, cfNum.genre, fan.extensionPipe]);

  useEffect(() => {
    api<Maker[]>("/api/makers").then(setMakers).catch(() => {});
    api<ParentKeys>("/api/products/pl-parent-keys").then(setParentKeys).catch(() => {});
  }, []);

  const isPl = scheme === "PL";
  // PL で親の行から作る商品の値は、商品の欄には出さない(親の行の欄で入れる)
  const parentProduct = useMemo(() => new Set(isPl ? [...parentKeys.product, "name"] : []), [isPl, parentKeys]);
  const parentLighting = useMemo(() => new Set(isPl ? [...parentKeys.lighting, "tags.color", "tags.shape"] : []), [isPl, parentKeys]);
  const sections = PRODUCT_SECTIONS.map((s) => ({
    ...s,
    fields: s.fields.filter((f) => (!f.book || f.book === scheme) && !parentProduct.has(f.key) && !(isFan && f.key === "statusNote")),
  })).filter((s) => s.fields.length > 0);
  const lightingFields = LIGHTING_FIELDS.filter((f) => !parentLighting.has(f.key));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      // 自動のときは登録の時点でもう一度採番する(その間にほかの人が登録していても重ならない)
      const useNumbering = !manualCode;
      if (useNumbering && !proposal) {
        throw new Error(proposalError || "型番を決める項目(メーカー・" + (scheme === "PL" ? "型番用カラーなど" : "シリーズ記号など") + ")を入れてください");
      }
      if (!useNumbering && !head.productCode.trim()) throw new Error("型番を入れてください");
      // 親の行は製品識別で決まる(現行マクロと同じ)。新規登録の1行目は 単品 か 親バリエーション
      if (isPl && row.rowKind !== "単品" && row.rowKind !== "親バリエーション") {
        throw new Error("親の行の製品識別［P］は「単品」か「親バリエーション」にしてください");
      }
      const payload: Record<string, unknown> = {
        ...(useNumbering ? { numbering: numberingPayload() } : { productCode: head.productCode.trim() }),
        ...codeFieldsPayload(),
        category: head.category,
        productKind: head.productKind,
        // PL の商品名は親の行(イメージ名・掲載用型番)から作る。登録のときは仮に入れ、行の保存で置き換わる
        name: isPl ? String(row.rowName || row.rowDisplayModel || "").trim() || "（型番）" : head.name,
        makerId: head.makerId ? Number(head.makerId) : null,
        status: head.status,
        ...toPayload(sections.flatMap((s) => s.fields), form),
      };
      if (isLighting) payload.lightingAttrs = { ...toPayload(lightingFields, lighting), ...(isPl ? {} : { installationCode: plNum.mount }) };
      if (isFan) payload.fanAttrs = toPayload(FAN_FIELDS, fan);
      const created = await api<{ id: number; productCode: string }>("/api/products", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (isPl) await saveParentRow(created);
      if (useNumbering && created.productCode !== proposal?.productCode) {
        window.alert(`入力中にほかの商品が登録されたため、型番は ${created.productCode} で登録しました。`);
      }
      navigate(`/products/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      window.scrollTo({ top: 0 });
    } finally {
      setSaving(false);
    }
  }

  // 登録のときに作られた V01(親の行)に行の値・画像を入れる。サーバーが取込と同じ変換で商品の値を作る
  async function saveParentRow(created: { id: number; productCode: string }) {
    const product = await api<Product>(`/api/products/${created.id}`);
    const v1 = product.variations.find((v) => v.isRepresentative) ?? product.variations[0];
    if (!v1) return;
    const body = toPayload(rowFields, { ...row, installEdw: row.installEdw || (plNum.otherSheet ? "" : plNum.mount) });
    if (body.skuCode == null) delete body.skuCode;
    body.stockQty = 0;
    body.imageName = rowImages.MAIN1?.trim() || null;
    await api(`/api/products/${created.id}/variations/${v1.id}`, { method: "PUT", body: JSON.stringify(body) });
    await api(`/api/products/${created.id}/variations/${v1.id}/images`, { method: "PUT", body: JSON.stringify(rowImagePayload(rowImages)) });
    // イメージ名・掲載用型番が空なら、台帳と同じく商品名は型番
    if (!body.rowName && !body.rowDisplayModel) {
      await api(`/api/products/${created.id}`, { method: "PUT", body: JSON.stringify({ name: created.productCode }) });
    }
  }

  function cancel() {
    navigate(-1);
  }

  return (
    <div>
      <h2>商品登録</h2>
      {error && <div className="error">{error}</div>}
      <form onSubmit={submit}>
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>型番を決める項目 *</h3>
          <div className="form-grid">
            <div>
              <label>商品種別 *</label>
              <select value={head.category} onChange={(e) => setHead({ ...head, category: e.target.value })}>
                {Object.entries(CATEGORY_LABEL)
                  .filter(([k]) => k === "PENDANT_LIGHT" || k === "CEILING_FAN") // 新規登録はペンダントライトとシーリングファンだけ
                  .map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
              </select>
            </div>
            <div>
              <label>メーカー *</label>
              <select value={head.makerId} onChange={(e) => setHead({ ...head, makerId: e.target.value })}>
                <option value="">未選択</option>
                {makers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nameJp}（{m.makerCode}）
                  </option>
                ))}
              </select>
            </div>
            {scheme === "PL" ? (
              <>
                <div style={{ gridColumn: "span 2" }}>
                  <label>登録の種類</label>
                  <select value={plNum.mode} onChange={(e) => setPlNum({ ...plNum, mode: e.target.value })}>
                    {PL_MODES.map((m) => (
                      <option key={m.value} value={m.value}>{m.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label>一覧</label>
                  <label className="checkbox-filter">
                    <input
                      type="checkbox"
                      checked={plNum.otherSheet}
                      onChange={(e) => setPlNum({ ...plNum, otherSheet: e.target.checked })}
                    />
                    その他別管理一覧FS の商品（型番 OPAW-0010-BK）
                  </label>
                </div>
                {plNum.mode !== "NEW_SERIES" && (
                  <div>
                    <label>元にする型番（同じシリーズ）*</label>
                    <input
                      value={plNum.baseCode}
                      placeholder={plNum.otherSheet ? "例: OPAW-0010-BK" : "例: OD-0080D-CL"}
                      onChange={(e) => setPlNum({ ...plNum, baseCode: e.target.value })}
                    />
                  </div>
                )}
                {!plNum.otherSheet && (
                  <div>
                    <label>取付方法</label>
                    <select value={plNum.mount} onChange={(e) => setPlNum({ ...plNum, mount: e.target.value })}>
                      {PL_MOUNT_OPTIONS.map((m) => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label>型番用カラー *</label>
                  <input value={plNum.color} list="master-colorCode-num" placeholder="例: WH" onChange={(e) => setPlNum({ ...plNum, color: e.target.value })} />
                  <datalist id="master-colorCode-num">
                    {(masterValues["color_code"] ?? []).map((v) => (
                      <option key={v} value={v} />
                    ))}
                  </datalist>
                </div>
              </>
            ) : (
              <>
                <div>
                  <label>シリーズ記号（英字1文字）*</label>
                  <input value={cfNum.series} maxLength={1} placeholder="例: C" onChange={(e) => setCfNum({ ...cfNum, series: e.target.value })} />
                </div>
                <div style={{ gridColumn: "span 2" }}>
                  <label>ジャンル</label>
                  <select value={cfNum.genre} onChange={(e) => setCfNum({ ...cfNum, genre: e.target.value })}>
                    {CF_GENRE_OPTIONS.map((g) => (
                      <option key={g.value} value={g.value}>{g.label}</option>
                    ))}
                  </select>
                </div>
              </>
            )}
            {(() => {
              // PL・CF で別の記号を持つメーカー(オーデリック OD/O など)は、種別に合う方を選ぶ
              const m = makers.find((x) => String(x.id) === head.makerId);
              const wrong =
                m && makers.some((x) => x.id !== m.id && x.nameJp === m.nameJp) &&
                (scheme === "PL" ? m.makerCode.length !== 2 : m.makerCode.length !== 1);
              return wrong ? (
                <div style={{ gridColumn: "1 / -1" }} className="error">
                  {scheme === "PL" ? "ペンダントライトでは2文字" : "シーリングファンでは1文字"}の記号のメーカーを選んでください（今は {m.nameJp}（{m.makerCode}））
                </div>
              ) : null;
            })()}
          </div>
          <div className="code-result">
            <div>
              <div className="muted">型番</div>
              {manualCode ? (
                <input
                  required
                  value={head.productCode}
                  onChange={(e) => setHead({ ...head, productCode: e.target.value })}
                  placeholder="例: OD-0010E-CL / OCB039"
                />
              ) : (
                <div className="code-result-value">{proposal?.productCode ?? "—"}</div>
              )}
            </div>
            <div className="muted">
              {manualCode
                ? "入れた型番で登録します（使われている型番・番号の抜け・欠番の再利用は登録できません。台帳の形でない型番は管理者だけ）"
                : proposalError
                  ? <span className="error-text">{proposalError}</span>
                  : proposal
                    ? `代表SKU: ${proposal.skuCode}`
                    : "上の項目を入れると型番が決まります"}
            </div>
            <label className="checkbox-filter" style={{ marginLeft: "auto" }}>
              <input type="checkbox" checked={manualCode} onChange={(e) => setManualCode(e.target.checked)} />
              型番を手入力する
            </label>
          </div>
        </div>

        <div className="panel">
          <h3 style={{ marginTop: 0 }}>商品識別 *</h3>
          <div className="form-grid">
            <div>
              <label>商品区分 *</label>
              <select
                value={head.productKind}
                onChange={(e) => setHead({ ...head, productKind: e.target.value })}
              >
                {Object.entries(KIND_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            {!isPl && (
              <div style={{ gridColumn: "span 2" }}>
                <label>商品名 *</label>
                <input required value={head.name} onChange={(e) => setHead({ ...head, name: e.target.value })} />
              </div>
            )}
            <div>
              <label>ステータス</label>
              {isFan ? (
                // CF は台帳 C 列「入荷予定」の値から選ぶ(状態はサーバーが C 列の値から決める)
                <select
                  value={String(form.statusNote ?? "")}
                  onChange={(e) => setForm({ ...form, statusNote: e.target.value })}
                >
                  {CF_ARRIVAL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  value={head.status}
                  onChange={(e) => setHead({ ...head, status: e.target.value })}
                >
                  {Object.entries(STATUS_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        </div>

        {isPl && (
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>親の行（V01・台帳の1行目）</h3>
            <div className="muted" style={{ marginBottom: 8 }}>
              商品名（イメージ名、空なら掲載用型番・型番）・寸法・電球・定価などは、この行の値から作られます
            </div>
            {PL_ROW_SECTIONS.map((section) => (
              <div key={section.title} style={{ marginBottom: 12 }}>
                <h4 style={{ margin: "8px 0" }}>{section.title}</h4>
                <FieldGrid
                  fields={section.fields.filter((f) => f.key !== "skuCode")}
                  state={row}
                  onChange={(k, v) => setRow((s) => applyPlRowAuto({ ...s, [k]: v }))}
                  readOnly={plRowAutoKeys(row)}
                  readOnlyNote={AUTO_NOTE}
                  idPrefix="row"
                />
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
                      <input value={rowImages[key] ?? ""} onChange={(e) => setRowImages((s) => ({ ...s, [key]: e.target.value }))} />
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {sections.map((section) => (
          <div className="panel" key={section.title}>
            <h3 style={{ marginTop: 0 }}>{section.title}</h3>
            <FieldGrid
              fields={section.fields}
              state={form}
              onChange={(k, v) => {
                if (k === "priceAddon") setAddonTouched(true);
                setForm((s) => (isPl ? { ...s, [k]: v } : applyCfAuto({ ...s, [k]: v })));
              }}
              readOnly={isPl ? undefined : cfAutoKeys(form)}
              readOnlyNote={AUTO_NOTE}
              idPrefix="p"
            />
          </div>
        ))}

        {isLighting && (
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>照明属性</h3>
            <FieldGrid fields={lightingFields} state={lighting} onChange={(k, v) => setLighting((s) => ({ ...s, [k]: v }))} idPrefix="l" />
          </div>
        )}

        {isFan && (
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>ファン属性</h3>
            <FieldGrid fields={FAN_FIELDS} state={fan} onChange={(k, v) => setFan((s) => ({ ...s, [k]: v }))} idPrefix="fan" />
          </div>
        )}

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? "登録中…" : "登録する"}
          </button>
          <button type="button" onClick={cancel}>
            キャンセル
          </button>
          <span className="muted">登録時に代表SKU（PL 形式は V01、CF 形式は v1）が自動作成されます</span>
        </div>
      </form>
    </div>
  );
}
