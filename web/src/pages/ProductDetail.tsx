import { useCallback, useEffect, useMemo, useState } from "react";
import { LoadingStatus } from "../components/Loading";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  api,
  CATEGORY_LABEL,
  DIFF_LABEL,
  KIND_LABEL,
  Product,
  STATUS_LABEL,
  CF_ARRIVAL_OPTIONS,
  cfArrivalLabel,
  Variation,
  yen,
} from "../lib/api";
import { Modal } from "../components/filters";
import { FieldGrid } from "../components/FieldGrid";
import { RowEditor } from "../components/RowEditor";
import { FAN_FIELDS, LIGHTING_FIELDS, PRODUCT_SECTIONS, fieldsOf, toPayload, toState, type FormState } from "../lib/productFields";
import { AUTO_NOTE, applyCfAuto, cfAutoKeys } from "../lib/priceAuto";
import { productListUrl } from "../lib/listReturn";

const IMAGE_TYPE_OPTIONS: Array<[string, string]> = [
  ["MAIN", "メイン画像"],
  ["IMAGE", "イメージ画像"],
  ["SIZE", "サイズ画像"],
  ["FUNCTION", "機能画像"],
  ["FEATURE", "特徴画像"],
  ["REMOTE", "リモコン画像"],
  ["ACCESSORY", "付属品画像"],
  ["LIST", "一覧画像"],
  ["BANNER", "バナー"],
  ["AD", "広告画像"],
  ["ORIGINAL", "製品画像(オリジナル)"],
];

// セット構成の役割(CF: 台帳の セット型番 ファン〜オプション / PL: 組み合わせ電球・組み合わせ製品)
const ROLE_OPTIONS: Array<[string, string]> = [
  ["FAN", "ファン"],
  ["LIGHT", "照明"],
  ["PIPE", "パイプ"],
  ["FLANGE", "フランジ"],
  ["REMOTE", "リモコン"],
  ["BLADE", "羽根"],
  ["OPTION", "オプション"],
  ["BULB", "電球"],
  ["PRODUCT", "組み合わせ製品"],
];

type ParentKeys = { product: string[]; lighting: string[]; imageTypes: string[] };
const PARENT_NOTE = "親の行から";

export function ProductDetail() {
  const [openedAt] = useState(() => Date.now());
  const { id } = useParams();
  const navigate = useNavigate();
  const [product, setProduct] = useState<Product | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [parentKeys, setParentKeys] = useState<ParentKeys>({ product: [], lighting: [], imageTypes: [] });

  const load = useCallback(() => {
    api<Product>(`/api/products/${id}`)
      .then(setProduct)
      .catch((e) => setError(e.message));
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    api<ParentKeys>("/api/products/pl-parent-keys").then(setParentKeys).catch(() => {});
  }, []);

  const isCf = product?.category === "CEILING_FAN" && !isPlCode(product.productCode);
  const isPl = product ? isPlCode(product.productCode) : false;
  const book: "PL" | "CF" = isPl ? "PL" : "CF";
  const productFields = useMemo(() => fieldsOf(PRODUCT_SECTIONS, book), [book]);
  // PL の商品の値のうち、親の行(代表のバリエーション)から作るもの(台帳と同じく行で入力する)
  const lockedProduct = useMemo(() => new Set(isPl ? [...parentKeys.product, "name"] : []), [isPl, parentKeys]);
  const lockedLighting = useMemo(() => new Set(isPl ? [...parentKeys.lighting, "tags.color", "tags.shape"] : []), [isPl, parentKeys]);
  const parentImageTypes = useMemo(() => new Set(isPl ? parentKeys.imageTypes : []), [isPl, parentKeys]);

  // ---- 商品の編集 ----
  const [editing, setEditing] = useState(false);
  const [head, setHead] = useState({ name: "", status: "", statusNote: "" });
  const [form, setForm] = useState<FormState>({});
  const [lighting, setLighting] = useState<FormState>({});
  const [fan, setFan] = useState<FormState>({});
  const [suppliers, setSuppliers] = useState<string[]>([]);
  useEffect(() => {
    api<Array<{ value: string }>>("/api/masters?type=supplier&activeOnly=1")
      .then((items) => setSuppliers(items.map((i) => i.value)))
      .catch(() => {});
  }, []);

  // 表示用(編集していないときは今の値を出す)
  const viewForm = useMemo(() => (product ? toState(productFields, product) : {}), [product, productFields]);
  const viewLighting = useMemo(() => toState(LIGHTING_FIELDS, product?.lightingAttrs), [product]);
  const viewFan = useMemo(() => toState(FAN_FIELDS, product?.fanAttrs), [product]);
  const allKeys = (fields: Array<{ key: string }>) => new Set(fields.map((f) => f.key));

  function startEdit() {
    if (!product) return;
    setHead({ name: product.name ?? "", status: product.status, statusNote: product.statusNote ?? "" });
    setForm(viewForm);
    setLighting(viewLighting);
    setFan(viewFan);
    setEditing(true);
  }

  async function save() {
    if (!product) return;
    setSaving(true);
    setError("");
    try {
      const editable = (fields: typeof productFields, locked: Set<string>) => fields.filter((f) => !locked.has(f.key));
      const payload: Record<string, unknown> = {
        ...toPayload(
          editable(productFields, lockedProduct).filter((f) => !(isCf && f.key === "statusNote")),
          form,
          product
        ),
        ...(isPl ? {} : { name: head.name }),
        // CF は C 列「入荷予定」を送る(状態はサーバーが C 列の値から決める)
        ...(isCf ? { statusNote: head.statusNote || null } : { status: head.status }),
      };
      if (product.lightingAttrs || isPl) payload.lightingAttrs = toPayload(editable(LIGHTING_FIELDS, lockedLighting), lighting, product.lightingAttrs);
      if (product.fanAttrs || isCf) payload.fanAttrs = toPayload(FAN_FIELDS, fan, product.fanAttrs);
      await api(`/api/products/${id}`, { method: "PUT", body: JSON.stringify(payload) });
      setEditing(false);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      window.scrollTo({ top: 0 });
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!confirm("この商品を削除（非表示）にしますか？")) return;
    await api(`/api/products/${id}`, { method: "DELETE" });
    navigate(productListUrl());
  }

  // ---- バリエーション(台帳の行) ----
  const [rowModal, setRowModal] = useState<{ variation: Variation | null } | null>(null);

  async function removeVariation(v: { id: number; skuCode: string }) {
    if (!confirm(`バリエーション ${v.skuCode} を削除しますか？`)) return;
    setError("");
    try {
      await api(`/api/products/${id}/variations/${v.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function updateStock(variationId: number, stockQty: number) {
    try {
      await api(`/api/products/${id}/variations/${variationId}/stock`, { method: "PATCH", body: JSON.stringify({ stockQty }) });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  // ---- セット構成 ----
  const [setRows, setSetRows] = useState<Array<{ role: string; componentModel: string; qty: string }> | null>(null);
  async function saveSetComponents() {
    if (!setRows) return;
    setError("");
    try {
      const items = setRows
        .filter((r) => r.componentModel.trim() !== "")
        .map((r) => ({ role: r.role, componentModel: r.componentModel.trim(), qty: Number(r.qty) || 1 }));
      await api(`/api/products/${id}/set-components`, { method: "PUT", body: JSON.stringify(items) });
      setSetRows(null);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  // ---- 連携先別の価格 ----
  const [channels, setChannels] = useState<Array<{ code: string; name: string }>>([]);
  const [prices, setPrices] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    api<Array<{ code: string; name: string }>>("/api/channels").then(setChannels).catch(() => {});
  }, []);
  async function savePrices() {
    if (!prices) return;
    setError("");
    try {
      const items = Object.entries(prices)
        .filter(([, v]) => v.trim() !== "")
        .map(([channelCode, v]) => ({ channelCode, price: Number(v) }));
      await api(`/api/products/${id}/channel-prices`, { method: "PUT", body: JSON.stringify(items) });
      setPrices(null);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  // ---- 画像 ----
  const [imageType, setImageType] = useState("MAIN");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imageSortNo, setImageSortNo] = useState("");
  const [uploading, setUploading] = useState(false);
  type ImageForm = { id: number | null; imageType: string; sortNo: string; fileName: string; linkUrl: string; title: string; altText: string };
  const [imageModal, setImageModal] = useState<ImageForm | null>(null);
  const imageTypeOptions = IMAGE_TYPE_OPTIONS.filter(([k]) => !parentImageTypes.has(k));

  async function uploadImage(e: React.FormEvent) {
    e.preventDefault();
    if (!imageFile) return;
    setUploading(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", imageFile);
      fd.append("imageType", imageType);
      if (imageSortNo) fd.append("sortNo", imageSortNo);
      const res = await fetch(`/api/products/${id}/images`, { method: "POST", credentials: "same-origin", body: fd });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
      }
      setImageFile(null);
      setImageSortNo("");
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  }

  async function saveImage(e: React.FormEvent) {
    e.preventDefault();
    if (!imageModal) return;
    setError("");
    try {
      const body = {
        imageType: imageModal.imageType,
        ...(imageModal.sortNo ? { sortNo: Number(imageModal.sortNo) } : {}),
        fileName: imageModal.fileName.trim(),
        linkUrl: imageModal.linkUrl || null,
        title: imageModal.title || null,
        altText: imageModal.altText || null,
      };
      if (imageModal.id) await api(`/api/products/${id}/images/${imageModal.id}`, { method: "PUT", body: JSON.stringify(body) });
      else await api(`/api/products/${id}/images/by-name`, { method: "POST", body: JSON.stringify(body) });
      setImageModal(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function removeImage(imageId: number, fileName: string) {
    if (!confirm(`画像「${fileName}」を削除しますか？`)) return;
    setError("");
    try {
      await api(`/api/products/${id}/images/${imageId}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (error && !product) return <div className="error">{error}</div>;
  if (!product) return <LoadingStatus message="商品を読み込んでいます" startedAt={openedAt} />;

  const fState = editing ? form : viewForm;
  const lState = editing ? lighting : viewLighting;
  const fanState = editing ? fan : viewFan;
  const sectionsForBook = PRODUCT_SECTIONS.map((s) => ({ ...s, fields: s.fields.filter((f) => !f.book || f.book === book) })).filter(
    (s) => s.fields.length > 0
  );
  const nextNo = Math.max(0, ...product.variations.map((v) => v.variationNo)) + 1;

  return (
    <div>
      <div className="toolbar">
        <Link to={productListUrl()}>← 商品一覧</Link>
        <h2 style={{ margin: 0 }}>
          {product.productCode}
          <span className="muted" style={{ fontSize: 14, marginLeft: 12 }}>
            {CATEGORY_LABEL[product.category]} / {KIND_LABEL[product.productKind]}
          </span>
        </h2>
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          {editing ? (
            <>
              <button onClick={() => setEditing(false)}>キャンセル</button>
              <button className="primary" onClick={save} disabled={saving}>
                {saving ? "保存中…" : "保存"}
              </button>
            </>
          ) : (
            <>
              <button onClick={startEdit}>編集</button>
              <button className="danger" onClick={remove}>
                削除
              </button>
            </>
          )}
        </div>
      </div>

      {error && <div className="error">{error}</div>}

      <div className="panel">
        <div className="form-grid">
          <div style={{ gridColumn: "span 2" }}>
            <label>商品名{isPl && `（${PARENT_NOTE}）`}</label>
            <input
              value={editing ? head.name : product.name}
              readOnly={!editing || isPl}
              onChange={(e) => setHead({ ...head, name: e.target.value })}
            />
          </div>
          <div>
            <label>ステータス</label>
            {editing ? (
              isCf ? (
                // CF は台帳 C 列「入荷予定」の値から選ぶ(一覧に無い文言はそのまま残せるように選択肢に足す)
                <select value={head.statusNote} onChange={(e) => setHead({ ...head, statusNote: e.target.value })}>
                  {CF_ARRIVAL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                  {head.statusNote && !CF_ARRIVAL_OPTIONS.some((o) => o.value === head.statusNote) && (
                    <option value={head.statusNote}>{head.statusNote}（台帳の文言）</option>
                  )}
                </select>
              ) : (
                <select value={head.status} onChange={(e) => setHead({ ...head, status: e.target.value })}>
                  {Object.entries(STATUS_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              )
            ) : (
              <input
                readOnly
                value={
                  isCf
                    ? `${cfArrivalLabel(product.statusNote)}（${STATUS_LABEL[product.status] ?? product.status}）`
                    : (STATUS_LABEL[product.status] ?? product.status)
                }
              />
            )}
          </div>
          <div>
            <label>メーカー</label>
            <input readOnly value={product.maker ? `${product.maker.nameJp}（${product.maker.makerCode}）` : "-"} />
          </div>
        </div>
      </div>

      {sectionsForBook.map((section) => (
        <div className="panel" key={section.title}>
          <h3 style={{ marginTop: 0 }}>{section.title}</h3>
          <FieldGrid
            fields={section.fields.filter((f) => !(isCf && f.key === "statusNote"))}
            state={fState}
            onChange={(k, v) => setForm((s) => (isPl ? { ...s, [k]: v } : applyCfAuto({ ...s, [k]: v })))}
            readOnly={editing ? (isPl ? lockedProduct : cfAutoKeys(form)) : allKeys(section.fields)}
            readOnlyNote={editing ? (isPl ? PARENT_NOTE : AUTO_NOTE) : undefined}
            idPrefix="p"
          />
          {section.title === "価格" && editing && (
            <datalist id="supplier-master">
              {suppliers.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          )}
        </div>
      ))}

      {(product.lightingAttrs || isPl) && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>照明属性</h3>
          <FieldGrid
            fields={LIGHTING_FIELDS}
            state={lState}
            onChange={(k, v) => setLighting((s) => ({ ...s, [k]: v }))}
            readOnly={editing ? lockedLighting : allKeys(LIGHTING_FIELDS)}
            readOnlyNote={editing ? PARENT_NOTE : undefined}
            idPrefix="l"
          />
        </div>
      )}

      {(product.fanAttrs || isCf) && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>ファン属性</h3>
          <FieldGrid
            fields={FAN_FIELDS}
            state={fanState}
            onChange={(k, v) => setFan((s) => ({ ...s, [k]: v }))}
            readOnly={editing ? undefined : allKeys(FAN_FIELDS)}
            idPrefix="fan"
          />
        </div>
      )}

      <div className="toolbar" style={{ marginTop: 24, marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>
          {isPl ? `台帳の行（${product.variations.length} 行）` : `バリエーション（子SKU ${product.variations.length} 件）`}
        </h3>
        <button onClick={() => setRowModal({ variation: null })}>＋ {isPl ? "行を追加" : "バリエーション追加"}</button>
      </div>
      <table>
        <thead>
          <tr>
            <th>枝番</th>
            <th>SKU</th>
            {isPl ? (
              <>
                <th>登録</th>
                <th>製品識別</th>
                <th>掲載用型番</th>
                <th>メーカー型番</th>
                <th>電球色</th>
                <th>定価(税抜)</th>
              </>
            ) : (
              <>
                <th>軸</th>
                <th>選択肢</th>
                <th>型番</th>
                <th>JAN</th>
                <th>価格</th>
              </>
            )}
            <th>在庫</th>
            <th style={{ width: 130 }}>操作</th>
          </tr>
        </thead>
        <tbody>
          {product.variations.map((v) => (
            <tr key={v.id}>
              <td className="num">{v.variationNo}</td>
              <td>
                {v.skuCode}
                {v.isRepresentative && <span className="badge" style={{ marginLeft: 6 }}>{isPl ? "親の行" : "代表"}</span>}
              </td>
              {isPl ? (
                <>
                  <td>{v.listed ? "○" : ""}</td>
                  <td>{v.rowKind ?? "-"}</td>
                  <td>{v.rowDisplayModel ?? "-"}</td>
                  <td>{v.modelNumber ?? "-"}</td>
                  <td>{v.bulbColor ?? "-"}</td>
                  <td className="num">{v.listPriceExTax == null ? "-" : yen(v.listPriceExTax)}</td>
                </>
              ) : (
                <>
                  <td>{v.axisName ?? "-"}</td>
                  <td>{v.optionValue ?? "-"}</td>
                  <td>{v.modelNumber ?? "-"}</td>
                  <td>{v.janCode ?? "-"}</td>
                  <td className="num">{yen(v.price)}</td>
                </>
              )}
              <td style={{ width: 110 }}>
                <input
                  type="number"
                  min={0}
                  defaultValue={v.stockQty}
                  style={{ width: 80 }}
                  onBlur={(e) => {
                    const qty = Number(e.target.value);
                    if (qty !== v.stockQty) updateStock(v.id, qty);
                  }}
                />
              </td>
              <td style={{ display: "flex", gap: 6 }}>
                <button onClick={() => setRowModal({ variation: v })}>編集</button>
                <button
                  className="danger"
                  disabled={product.variations.length <= 1}
                  title={product.variations.length <= 1 ? "最後の1件は削除できません" : ""}
                  onClick={() => removeVariation(v)}
                >
                  削除
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {rowModal && (
        <RowEditor
          productId={product.id}
          productCode={product.productCode}
          isPl={isPl}
          variation={rowModal.variation}
          nextNo={nextNo}
          defaults={{ axisName: product.variations[0]?.axisName ?? null, rowKind: isPl ? "子バリエーション" : null }}
          onClose={() => setRowModal(null)}
          onSaved={() => {
            setRowModal(null);
            load();
          }}
        />
      )}

      <div className="toolbar" style={{ marginTop: 24, marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>セット構成（{product.setComponents?.length ?? 0}）</h3>
        {setRows ? (
          <>
            <button onClick={() => setSetRows([...setRows, { role: isPl ? "BULB" : "FAN", componentModel: "", qty: "1" }])}>＋ 行を追加</button>
            <button onClick={() => setSetRows(null)}>キャンセル</button>
            <button className="primary" onClick={saveSetComponents}>
              保存
            </button>
          </>
        ) : (
          <button
            onClick={() =>
              setSetRows((product.setComponents ?? []).map((c) => ({ role: c.role, componentModel: c.componentModel, qty: String(c.qty) })))
            }
          >
            編集
          </button>
        )}
      </div>
      {setRows ? (
        <table>
          <thead>
            <tr>
              <th>役割</th>
              <th>型番</th>
              <th>数量</th>
              <th style={{ width: 80 }}></th>
            </tr>
          </thead>
          <tbody>
            {setRows.map((r, i) => (
              <tr key={i}>
                <td>
                  <select value={r.role} onChange={(e) => setSetRows(setRows.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))}>
                    {ROLE_OPTIONS.map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input value={r.componentModel} onChange={(e) => setSetRows(setRows.map((x, j) => (j === i ? { ...x, componentModel: e.target.value } : x)))} />
                </td>
                <td>
                  <input type="number" min={1} style={{ width: 70 }} value={r.qty} onChange={(e) => setSetRows(setRows.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
                </td>
                <td>
                  <button className="danger" onClick={() => setSetRows(setRows.filter((_, j) => j !== i))}>
                    削除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : product.setComponents && product.setComponents.length > 0 ? (
        <table>
          <thead>
            <tr>
              <th>役割</th>
              <th>型番</th>
              <th>引当先商品</th>
              <th>数量</th>
            </tr>
          </thead>
          <tbody>
            {product.setComponents.map((c) => (
              <tr key={c.id}>
                <td>
                  <span className="badge gray">{ROLE_OPTIONS.find(([k]) => k === c.role)?.[1] ?? c.role}</span>
                </td>
                <td>{c.componentModel}</td>
                <td>
                  {c.componentProduct ? (
                    <Link to={`/products/${c.componentProduct.id}`}>
                      {c.componentProduct.productCode} {c.componentProduct.name}
                    </Link>
                  ) : (
                    <span className="muted">未引当</span>
                  )}
                </td>
                <td className="num">{c.qty}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="muted">なし</div>
      )}

      <div className="toolbar" style={{ marginTop: 24, marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>連携先別の価格</h3>
        {prices ? (
          <>
            <button onClick={() => setPrices(null)}>キャンセル</button>
            <button className="primary" onClick={savePrices}>
              保存
            </button>
          </>
        ) : (
          <button onClick={() => setPrices(Object.fromEntries((product.channelPrices ?? []).map((c) => [c.channel.code, String(c.price)])))}>編集</button>
        )}
      </div>
      <div className="form-grid">
        {channels.map((c) => {
          const current = product.channelPrices?.find((p) => p.channel.code === c.code)?.price;
          return (
            <div key={c.code}>
              <label>{c.name}</label>
              <input
                type="number"
                readOnly={!prices}
                value={prices ? (prices[c.code] ?? "") : current == null ? "" : String(current)}
                onChange={(e) => setPrices({ ...prices, [c.code]: e.target.value })}
              />
            </div>
          );
        })}
      </div>

      <h3>画像（{product.images.length}）</h3>
      <div className="panel">
        <form onSubmit={uploadImage} className="toolbar" style={{ marginBottom: 0 }}>
          <select value={imageType} onChange={(e) => setImageType(e.target.value)}>
            {imageTypeOptions.map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <input type="number" min={1} placeholder="番号(省略で次)" style={{ width: 120 }} value={imageSortNo} onChange={(e) => setImageSortNo(e.target.value)} />
          <input type="file" accept="image/*" onChange={(e) => setImageFile(e.target.files?.[0] ?? null)} />
          <button type="submit" className="primary" disabled={!imageFile || uploading}>
            {uploading ? "アップロード中…" : "アップロード"}
          </button>
          <button
            type="button"
            onClick={() => setImageModal({ id: null, imageType: imageTypeOptions[0]?.[0] ?? "IMAGE", sortNo: "", fileName: "", linkUrl: "", title: "", altText: "" })}
          >
            ファイル名で登録
          </button>
        </form>
        {isPl && <div className="muted" style={{ marginTop: 6 }}>メイン・イメージ・サイズ・機能の画像は、台帳の行（親の行）の画像から作られます</div>}
      </div>
      {product.images.length === 0 ? (
        <div className="muted">画像なし</div>
      ) : (
        <div className="image-grid">
          {product.images.map((img) => {
            const fromParent = parentImageTypes.has(img.imageType);
            return (
              <div key={img.id} className="image-card">
                {img.url ? (
                  <a href={img.url} target="_blank" rel="noreferrer">
                    <img src={img.url} alt={img.fileName} loading="lazy" />
                  </a>
                ) : (
                  <div className="image-placeholder" title="現行システムの画像（ファイル名のみ）">
                    未アップロード
                  </div>
                )}
                <div className="image-meta">
                  <span className="badge gray">
                    {img.imageType}
                    {img.sortNo}
                  </span>
                  {fromParent ? (
                    <span className="muted">{PARENT_NOTE}</span>
                  ) : (
                    <>
                      <button
                        onClick={() =>
                          setImageModal({
                            id: img.id,
                            imageType: img.imageType,
                            sortNo: String(img.sortNo),
                            fileName: img.fileName,
                            linkUrl: img.linkUrl ?? "",
                            title: img.title ?? "",
                            altText: img.altText ?? "",
                          })
                        }
                      >
                        編集
                      </button>
                      <button className="danger" onClick={() => removeImage(img.id, img.fileName)}>
                        削除
                      </button>
                    </>
                  )}
                </div>
                <div className="image-name" title={img.fileName}>
                  {img.fileName}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {imageModal && (
        <Modal title={imageModal.id ? "画像の編集" : "画像をファイル名で登録"} onClose={() => setImageModal(null)}>
          <form onSubmit={saveImage}>
            <div className="form-grid">
              <div>
                <label>種別</label>
                <select value={imageModal.imageType} onChange={(e) => setImageModal({ ...imageModal, imageType: e.target.value })}>
                  {imageTypeOptions.map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label>番号（M01 の 1 など。省略で次の番号）</label>
                <input type="number" min={1} value={imageModal.sortNo} onChange={(e) => setImageModal({ ...imageModal, sortNo: e.target.value })} />
              </div>
              <div style={{ gridColumn: "span 2" }}>
                <label>ファイル名</label>
                <input required value={imageModal.fileName} onChange={(e) => setImageModal({ ...imageModal, fileName: e.target.value })} />
              </div>
              {imageModal.imageType === "BANNER" && (
                <>
                  <div style={{ gridColumn: "span 2" }}>
                    <label>バナーのリンク</label>
                    <input value={imageModal.linkUrl} onChange={(e) => setImageModal({ ...imageModal, linkUrl: e.target.value })} />
                  </div>
                  <div style={{ gridColumn: "span 2" }}>
                    <label>バナーのタイトル</label>
                    <input value={imageModal.title} onChange={(e) => setImageModal({ ...imageModal, title: e.target.value })} />
                  </div>
                </>
              )}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
              <button type="button" onClick={() => setImageModal(null)}>
                キャンセル
              </button>
              <button type="submit" className="primary">
                {imageModal.id ? "保存" : "登録する"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {product.channelLinks && product.channelLinks.length > 0 && (
        <>
          <h3>連携状態</h3>
          <table>
            <thead>
              <tr>
                <th>連携先</th>
                <th>差分</th>
                <th>登録状態</th>
                <th>最終送信</th>
              </tr>
            </thead>
            <tbody>
              {product.channelLinks.map((l) => (
                <tr key={l.id}>
                  <td>{l.channel.name}</td>
                  <td>{DIFF_LABEL[l.diffStatus] ?? l.diffStatus}</td>
                  <td>{l.linkStatus}</td>
                  <td>{l.lastSentAt ? new Date(l.lastSentAt).toLocaleString("ja-JP") : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

// PL ブックの商品コードは「XX-9999…」(ハイフンあり)、CF ブックは「XXX999」
function isPlCode(code: string): boolean {
  return /^[A-Z]+-\d/.test(code);
}
