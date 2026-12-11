import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, CATEGORY_LABEL, CF_ARRIVAL_OPTIONS, KIND_LABEL, Maker, STATUS_LABEL } from "../lib/api";

// フィールド定義（type: text/number/date/checkbox/textarea、master: 入力候補のマスタ種別）
type Field = {
  key: string;
  label: string;
  type?: "text" | "number" | "date" | "checkbox" | "textarea";
  master?: string;
  placeholder?: string;
};

const PRODUCT_SECTIONS: Array<{ title: string; fields: Field[] }> = [
  {
    title: "基本情報",
    fields: [
      { key: "seriesCode", label: "シリーズコード" },
      { key: "genreCode", label: "ジャンルコード" },
      { key: "seqNo", label: "通番", type: "number" },
      { key: "summary", label: "商品概要" },
      { key: "modelNumber", label: "本体型番" },
      { key: "combinationModel", label: "組み合わせ型番" },
      { key: "janCode", label: "JANコード" },
      { key: "statusNote", label: "状態メモ（入荷待ち文言等）" },
      { key: "successorModel", label: "後継機種" },
      { key: "releaseDate", label: "発売日", type: "date" },
    ],
  },
  {
    title: "価格",
    fields: [
      { key: "cost", label: "仕入値(税抜)", type: "number" },
      { key: "costInTax", label: "仕入値(税込)", type: "number" },
      { key: "listPriceExTax", label: "定価(税抜)", type: "number" },
      { key: "listPriceInTax", label: "定価(税込)", type: "number" },
      { key: "isOpenPrice", label: "オープン価格", type: "checkbox" },
      { key: "sellingPriceExTax", label: "販売価格(税抜)", type: "number" },
      { key: "sellingPrice", label: "販売価格(税込)", type: "number" },
      { key: "totalPrice", label: "合計販売価格(税込)", type: "number" },
      { key: "priceControlled", label: "価格統制", type: "checkbox" },
      { key: "pointRate", label: "ポイント", type: "number" },
      { key: "supplier", label: "仕入先", master: "supplier" },
      { key: "shippingEstimate", label: "送料目安", type: "number" },
    ],
  },
  {
    title: "寸法・共通",
    fields: [
      { key: "widthMm", label: "幅(mm)", type: "number" },
      { key: "depthMm", label: "奥行(mm)", type: "number" },
      { key: "heightMm", label: "高さ(mm)", type: "number" },
      { key: "height2Mm", label: "高さ2(mm)", type: "number" },
      { key: "totalHeightMinMm", label: "全高最低(mm)", type: "number" },
      { key: "totalHeightMaxMm", label: "全高最高(mm)", type: "number" },
      { key: "weightKg", label: "重量(kg)", type: "number" },
      { key: "warranty", label: "保証期間", master: "warranty" },
      { key: "moneyBackDays", label: "返金保証(日)", type: "number" },
      { key: "countryOfOrigin", label: "生産国" },
      { key: "goodDesignYear", label: "GoodDesign受賞年", type: "number" },
      { key: "bodyColor", label: "本体カラー（PLはメーカー独自のカラー名）", master: "body_color" },
      { key: "colorCode", label: "型番用カラー（PL）", master: "color_code" },
      { key: "colorCategory", label: "カテゴリ（カラー）（PL）", master: "color_category" },
    ],
  },
  {
    title: "文章",
    fields: [
      { key: "comment", label: "商品コメント（メイン紹介文）", type: "textarea" },
      { key: "detail", label: "機能詳細（サブ紹介文）", type: "textarea" },
    ],
  },
  {
    title: "運用",
    fields: [
      { key: "isNew", label: "新着", type: "checkbox" },
      { key: "isRecommended", label: "おすすめ", type: "checkbox" },
      { key: "isSameDayShipping", label: "即日発送", type: "checkbox" },
      { key: "sortNo", label: "並び順番号", type: "number" },
      { key: "shippingLeadTime", label: "通常出荷納期" },
      { key: "fsShippingPattern", label: "FS送料パターン" },
      { key: "relatedProducts", label: "関連商品" },
      { key: "exampleUrl", label: "事例写真URL" },
      { key: "memo", label: "メモ", type: "textarea" },
      { key: "note", label: "手書き欄・備考", type: "textarea" },
      { key: "inputBy", label: "入力者" },
    ],
  },
];

const LIGHTING_FIELDS: Field[] = [
  { key: "installationCode", label: "取付方法コード(E/W/D/B)" },
  { key: "installationType", label: "取付タイプ", master: "installation_type" },
  { key: "bulbType", label: "電球タブ（非調光/調光…）" },
  { key: "bulbKind", label: "電球種類（LED/白熱球）" },
  { key: "initialBulbType", label: "初期電球種類" },
  { key: "bulbColor", label: "電球色", master: "bulb_color" },
  { key: "bulbBase", label: "口金", master: "bulb_base" },
  { key: "mainBulbCount", label: "メイン電球数", type: "number" },
  { key: "subBulb", label: "サブ電球" },
  { key: "bulbReplacement", label: "電球交換（同梱/一体型/無し）" },
  { key: "bundledBulbModel", label: "組み合わせ電球型番" },
  { key: "brightnessLm", label: "明るさ(lm)" },
  { key: "colorTempLow", label: "色温度1(K)", type: "number" },
  { key: "colorTempHigh", label: "色温度2(K)", type: "number" },
  { key: "raValue", label: "Ra値", type: "number" },
  { key: "wattEquivalent", label: "W相当" },
  { key: "wattEquivalentTable", label: "テーブルサイズ別W相当" },
  { key: "dimmingMethod", label: "調光方法" },
  { key: "stepSwitching", label: "段階切替", type: "checkbox" },
  { key: "pullSwitch", label: "プルスイッチ式", type: "checkbox" },
  { key: "remoteIncluded", label: "リモコン付属", type: "checkbox" },
  { key: "inclinedCeiling", label: "傾斜対応(n度)" },
  { key: "highCeiling", label: "高所天井向け", type: "checkbox" },
  { key: "cordStorage", label: "コード収納" },
  { key: "attachableCount", label: "取付可能数", type: "number" },
  { key: "tatami", label: "畳数" },
  { key: "roomWholeLighting", label: "部屋全体照明", type: "checkbox" },
  { key: "material", label: "素材", master: "material" },
];

const FAN_FIELDS: Field[] = [
  { key: "motorType", label: "モーター(AC/DC)", master: "motor_type" },
  { key: "bladeCount", label: "羽根枚数", type: "number" },
  { key: "windSpeed", label: "風速(m/sec)", type: "number" },
  { key: "windVolume", label: "風量(m3/min)", type: "number" },
  { key: "rotationSpeed", label: "回転数(r/min)", type: "number" },
  { key: "windLevels", label: "風量レベル", type: "number" },
  { key: "powerConsumptionW", label: "消費電力W(モーター)", type: "number" },
  { key: "extensionPipe", label: "延長パイプ" },
  { key: "pipeVariation", label: "パイプバリエーション" },
  { key: "mountType", label: "取付（直付/パイプ）" },
  { key: "heightToBladeMm", label: "羽根までの高さ(mm)", type: "number" },
  { key: "lightCount", label: "照明の数", type: "number" },
  { key: "lightKind", label: "照明の種類" },
  { key: "lightColor", label: "光色", master: "light_color" },
  { key: "bladeColor1", label: "羽の色①" },
  { key: "bladeColor2", label: "羽の色②" },
  { key: "colorCategory", label: "カラー種別" },
  { key: "rhythmMode", label: "リズム回転", type: "checkbox" },
  { key: "dimming", label: "調光（有無NG）" },
  { key: "remoteIncluded", label: "リモコン有無", type: "checkbox" },
  { key: "batteryType", label: "電池の種類" },
  { key: "batteryCount", label: "付属電池数", type: "number" },
  { key: "brightnessLm", label: "照度(lm)", type: "number" },
  { key: "wattEquivalent", label: "明るさW相当" },
  { key: "tatamiFrom", label: "畳数(から)", type: "number" },
  { key: "tatamiTo", label: "畳数(まで)", type: "number" },
  { key: "angledCeiling", label: "斜め取り付け可否" },
  { key: "fanGrade", label: "グレード" },
];

type FormState = Record<string, string | boolean>;

function initState(fields: Field[]): FormState {
  return Object.fromEntries(fields.map((f) => [f.key, f.type === "checkbox" ? false : ""]));
}

// フォーム値 → API送信値（数値変換・空はnull）
function toPayload(fields: Field[], state: FormState): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = state[f.key];
    if (f.type === "checkbox") {
      out[f.key] = v === true;
    } else if (f.type === "number") {
      out[f.key] = v === "" ? null : Number(v);
    } else if (f.type === "date") {
      out[f.key] = v === "" ? null : new Date(`${v}T00:00:00+09:00`).toISOString();
    } else {
      out[f.key] = v === "" ? null : v;
    }
  }
  return out;
}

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
  const [masterValues, setMasterValues] = useState<Record<string, string[]>>({});
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const [head, setHead] = useState({
    productCode: "",
    category: params.get("category") ?? "PENDANT_LIGHT",
    productKind: "SINGLE",
    name: "",
    makerId: "",
    status: "ACTIVE",
  });
  const allProductFields = useMemo(() => PRODUCT_SECTIONS.flatMap((s) => s.fields), []);
  const [form, setForm] = useState<FormState>(() => initState(allProductFields));
  const [lighting, setLighting] = useState<FormState>(() => initState(LIGHTING_FIELDS));
  const [fan, setFan] = useState<FormState>(() => initState(FAN_FIELDS));

  // 型番: 自動(採番) / 手入力。形式は PL(OD-0010E-CL) / CF(IAE001)。PL ブックの CF 区分の商品は PL 形式を選ぶ
  const [codeMode, setCodeMode] = useState<"auto" | "manual">("auto");
  const [scheme, setScheme] = useState<"PL" | "CF">(head.category === "CEILING_FAN" ? "CF" : "PL");
  const [plNum, setPlNum] = useState({ mode: "NEW_SERIES", baseCode: "", mount: "E", color: "" });
  const [cfNum, setCfNum] = useState({ series: "", genre: "F" });
  const [proposal, setProposal] = useState<CodeProposal | null>(null);
  const [proposalError, setProposalError] = useState("");

  function numberingPayload() {
    const makerId = head.makerId ? Number(head.makerId) : undefined;
    return scheme === "PL"
      ? { scheme, makerId, mode: plNum.mode, baseCode: plNum.mode === "NEW_SERIES" ? null : plNum.baseCode, mount: plNum.mount, color: plNum.color }
      : { scheme, makerId, series: cfNum.series, genre: cfNum.genre };
  }

  async function propose() {
    setProposalError("");
    setProposal(null);
    try {
      const p = await api<CodeProposal>("/api/products/code-proposal", {
        method: "POST",
        body: JSON.stringify(numberingPayload()),
      });
      setProposal(p);
      setHead((h) => ({ ...h, productCode: p.productCode }));
    } catch (err) {
      setProposalError(err instanceof Error ? err.message : String(err));
    }
  }

  // 採番の条件を変えたら、出した候補は使えなくなる
  function resetProposal() {
    setProposal(null);
    setProposalError("");
  }

  const isLighting = head.category === "PENDANT_LIGHT" || head.category === "CEILING_LIGHT";
  const isFan = head.category === "CEILING_FAN";

  useEffect(() => {
    api<Maker[]>("/api/makers").then(setMakers).catch(() => {});
    api<Array<{ type: string; value: string; active: boolean }>>("/api/masters?activeOnly=1")
      .then((items) => {
        const grouped: Record<string, string[]> = {};
        for (const i of items) (grouped[i.type] ??= []).push(i.value);
        setMasterValues(grouped);
      })
      .catch(() => {});
  }, []);

  function renderField(
    f: Field,
    state: FormState,
    setState: React.Dispatch<React.SetStateAction<FormState>>
  ) {
    const set = (v: string | boolean) => setState((s) => ({ ...s, [f.key]: v }));
    if (f.type === "checkbox") {
      return (
        <label key={f.key} className="checkbox-filter" style={{ alignSelf: "end", paddingBottom: 8 }}>
          <input
            type="checkbox"
            checked={state[f.key] === true}
            onChange={(e) => set(e.target.checked)}
          />
          {f.label}
        </label>
      );
    }
    if (f.type === "textarea") {
      return (
        <div key={f.key} style={{ gridColumn: "1 / -1" }}>
          <label>{f.label}</label>
          <textarea
            value={(state[f.key] as string) ?? ""}
            onChange={(e) => set(e.target.value)}
            style={{ width: "100%", minHeight: 70 }}
          />
        </div>
      );
    }
    const listId = f.master ? `master-${f.master}` : undefined;
    return (
      <div key={f.key}>
        <label>{f.label}</label>
        <input
          type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"}
          list={listId}
          value={(state[f.key] as string) ?? ""}
          placeholder={f.placeholder}
          onChange={(e) => set(e.target.value)}
        />
        {listId && (
          <datalist id={listId}>
            {(masterValues[f.master!] ?? []).map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
        )}
      </div>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      // 候補をそのまま使うときは、登録の時点でもう一度採番する(その間にほかの人が登録していても重ならない)
      const useNumbering = codeMode === "auto" && proposal != null && head.productCode === proposal.productCode;
      if (codeMode === "auto" && !useNumbering && !head.productCode.trim()) {
        throw new Error("「候補を出す」で型番を決めてください");
      }
      const payload: Record<string, unknown> = {
        ...(useNumbering ? { numbering: numberingPayload() } : { productCode: head.productCode.trim() }),
        category: head.category,
        productKind: head.productKind,
        name: head.name,
        makerId: head.makerId ? Number(head.makerId) : null,
        status: head.status,
        ...toPayload(allProductFields, form),
      };
      if (isLighting) payload.lightingAttrs = toPayload(LIGHTING_FIELDS, lighting);
      if (isFan) payload.fanAttrs = toPayload(FAN_FIELDS, fan);
      const created = await api<{ id: number; productCode: string }>("/api/products", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (useNumbering && created.productCode !== proposal?.productCode) {
        window.alert(
          `候補を出したあとにほかの商品が登録されたため、型番は ${created.productCode} で登録しました。`
        );
      }
      navigate(`/products/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      window.scrollTo({ top: 0 });
    } finally {
      setSaving(false);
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
          <h3 style={{ marginTop: 0 }}>商品識別 *</h3>
          <div className="form-grid">
            <div>
              <label>商品種別 *</label>
              <select
                value={head.category}
                onChange={(e) => {
                  setHead({ ...head, category: e.target.value });
                  setScheme(e.target.value === "CEILING_FAN" ? "CF" : "PL");
                  resetProposal();
                }}
              >
                {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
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
            <div>
              <label>メーカー</label>
              <select
                value={head.makerId}
                onChange={(e) => {
                  setHead({ ...head, makerId: e.target.value });
                  resetProposal();
                }}
              >
                <option value="">未選択</option>
                {makers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nameJp}（{m.makerCode}）
                  </option>
                ))}
              </select>
            </div>
            <div style={{ gridColumn: "span 2" }}>
              <label>商品名 *</label>
              <input
                required
                value={head.name}
                onChange={(e) => setHead({ ...head, name: e.target.value })}
              />
            </div>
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

        <div className="panel">
          <h3 style={{ marginTop: 0 }}>型番 *</h3>
          <div className="notice">
            台帳とこの画面の両方で新しい商品を登録しないでください。台帳を使っている間（第一フェーズ）は、新しい商品の登録は台帳で行います。
            ここで登録した商品は台帳に無いため Excel取込の「全入れ替え」で削除扱いになり、台帳で同じ型番が付くと Excel取込で台帳の内容に上書きされます。
          </div>
          <div style={{ display: "flex", gap: 16, marginBottom: 12 }}>
            <label className="checkbox-filter">
              <input type="radio" checked={codeMode === "auto"} onChange={() => setCodeMode("auto")} />
              自動で付ける
            </label>
            <label className="checkbox-filter">
              <input type="radio" checked={codeMode === "manual"} onChange={() => { setCodeMode("manual"); resetProposal(); }} />
              手で入力する
            </label>
          </div>
          {codeMode === "auto" && (
            <div className="form-grid">
              <div>
                <label>型番の形式</label>
                <select value={scheme} onChange={(e) => { setScheme(e.target.value as "PL" | "CF"); resetProposal(); }}>
                  <option value="PL">ペンダントライト形式（OD-0010E-CL）</option>
                  <option value="CF">シーリングファン形式（OCB039）</option>
                </select>
              </div>
              {scheme === "PL" ? (
                <>
                  <div style={{ gridColumn: "span 2" }}>
                    <label>登録の種類</label>
                    <select value={plNum.mode} onChange={(e) => { setPlNum({ ...plNum, mode: e.target.value }); resetProposal(); }}>
                      {PL_MODES.map((m) => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))}
                    </select>
                  </div>
                  {plNum.mode !== "NEW_SERIES" && (
                    <div>
                      <label>元にする型番（同じシリーズ）</label>
                      <input value={plNum.baseCode} placeholder="例: OD-0080D-CL" onChange={(e) => { setPlNum({ ...plNum, baseCode: e.target.value }); resetProposal(); }} />
                    </div>
                  )}
                  <div>
                    <label>取付方法</label>
                    <select value={plNum.mount} onChange={(e) => { setPlNum({ ...plNum, mount: e.target.value }); resetProposal(); }}>
                      {PL_MOUNT_OPTIONS.map((m) => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label>型番用カラー</label>
                    <input value={plNum.color} list="master-colorCode-num" placeholder="例: WH" onChange={(e) => { setPlNum({ ...plNum, color: e.target.value }); resetProposal(); }} />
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
                    <label>シリーズ記号（英字1文字）</label>
                    <input value={cfNum.series} maxLength={1} placeholder="例: C" onChange={(e) => { setCfNum({ ...cfNum, series: e.target.value }); resetProposal(); }} />
                  </div>
                  <div style={{ gridColumn: "span 2" }}>
                    <label>ジャンル（商品種別）</label>
                    <select value={cfNum.genre} onChange={(e) => { setCfNum({ ...cfNum, genre: e.target.value }); resetProposal(); }}>
                      {CF_GENRE_OPTIONS.map((g) => (
                        <option key={g.value} value={g.value}>{g.label}</option>
                      ))}
                    </select>
                  </div>
                </>
              )}
              {(() => {
                // PL・CF で別の記号を持つメーカー(オーデリック OD/O など)は、形式に合う方を選ぶ
                const m = makers.find((x) => String(x.id) === head.makerId);
                const wrong =
                  m && makers.some((x) => x.id !== m.id && x.nameJp === m.nameJp) &&
                  (scheme === "PL" ? m.makerCode.length !== 2 : m.makerCode.length !== 1);
                return wrong ? (
                  <div style={{ gridColumn: "1 / -1" }} className="error">
                    {scheme === "PL" ? "ペンダントライト形式では2文字" : "シーリングファン形式では1文字"}の記号のメーカーを選んでください（今は {m.nameJp}（{m.makerCode}））
                  </div>
                ) : null;
              })()}
              <div style={{ alignSelf: "end" }}>
                <button type="button" onClick={propose}>候補を出す</button>
              </div>
            </div>
          )}
          {proposalError && <div className="error">{proposalError}</div>}
          <div className="form-grid" style={{ marginTop: 12 }}>
            <div>
              <label>型番{codeMode === "auto" ? "（候補。手で直せます）" : ""}</label>
              <input
                required={codeMode === "manual"}
                value={head.productCode}
                onChange={(e) => setHead({ ...head, productCode: e.target.value })}
                placeholder={codeMode === "auto" ? "「候補を出す」で入ります" : "例: IAE001 / OD-0010E-CL"}
              />
            </div>
            {proposal && head.productCode === proposal.productCode && (
              <div style={{ alignSelf: "end" }} className="muted">
                代表SKU: {proposal.skuCode}（重複なし。登録の時点でもう一度確かめます）
              </div>
            )}
            {proposal && head.productCode !== proposal.productCode && (
              <div style={{ alignSelf: "end" }} className="muted">
                候補から変えたため、この型番で登録します（重複していれば登録できません）
              </div>
            )}
          </div>
        </div>

        {PRODUCT_SECTIONS.map((section) => (
          <div className="panel" key={section.title}>
            <h3 style={{ marginTop: 0 }}>{section.title}</h3>
            <div className="form-grid">
              {section.fields
                // CF の状態メモ(C 列)は上の「ステータス」で選ぶ
                .filter((f) => !(isFan && f.key === "statusNote"))
                .map((f) => renderField(f, form, setForm))}
            </div>
          </div>
        ))}

        {isLighting && (
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>照明属性</h3>
            <div className="form-grid">
              {LIGHTING_FIELDS.map((f) => renderField(f, lighting, setLighting))}
            </div>
          </div>
        )}

        {isFan && (
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>ファン属性</h3>
            <div className="form-grid">{FAN_FIELDS.map((f) => renderField(f, fan, setFan))}</div>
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
