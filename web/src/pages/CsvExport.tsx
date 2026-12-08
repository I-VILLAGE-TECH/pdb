// CSV出力。商品一覧(pages/ProductList.tsx)の「CSV出力」で開く。
// - useCsvExport: 出力先・ファイル種別・件数・プレビュー・ダウンロードの状態
// - CsvExportSettings: 一覧の上に出す「出力先とファイル」
// - CsvExportBar: 一覧の下(画面下に固定)の出力バーと、プレビュー・作成中のモーダル
// 対象は商品一覧の絞り込みそのもの。一覧の「出力」チェックを外した商品は出力から外す(excludeCodes)
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { LoadingStatus, ProgressBar, Spinner } from "../components/Loading";
import type { TabKey } from "./ProductList";

type Channel = {
  id: number;
  code: string;
  name: string;
  charset: string;
  stockSyncMode: string;
  active: boolean;
  splitRows: number | null;
  _count?: { fieldMaps: number };
};

type Preview = {
  channel: { code: string; name: string; charset: string };
  header: string[];
  rows: string[][];
  total: number;
  splitRows: number | null;
};

const MASTER = "master"; // 汎用（マスタ形式）

// POSTでCSVを受け取ってダウンロード（マーク一覧はURLに載らないためPOST）
async function downloadByPost(url: string, body: Record<string, unknown>) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; errors?: string[] };
    // データ不備で止めた場合は一覧(先頭50件)も表示する
    const list = err.errors ?? [];
    throw new Error(
      [err.error ?? `HTTP ${res.status}`, ...list.slice(0, 50), ...(list.length > 50 ? [`ほか ${list.length - 50} 件`] : [])].join("\n")
    );
  }
  await saveBlobResponse(res);
}

// レスポンスをファイル保存(Content-Dispositionのfilename*を優先)
async function saveBlobResponse(res: Response) {
  const blob = await res.blob();
  const cd = res.headers.get("Content-Disposition") ?? "";
  const star = /filename\*=UTF-8''([^;]+)/.exec(cd)?.[1];
  const filename = star ? decodeURIComponent(star) : (/filename="([^"]+)"/.exec(cd)?.[1] ?? "export.csv");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

type ExportJobStatus = {
  startedAt?: number;
  status: "RUNNING" | "DONE" | "ERROR";
  phase: string;
  processed: number;
  total: number;
  filename?: string;
  error?: string;
};

// futureshopのファイル種別(現行Excelのボタンと同じ粒度。セットはZIPでまとめて出力)
// PLブック(ペンダントライト一覧)とCFブック(シーリングファン一覧)でボタン構成が異なる
const FS_FILE_TYPES_PL = [
  // PLのオプション(FS_goodsOptionPrice)は現在使っていないため出さない(業務確認 No.19)
  { key: "products", label: "商品CSV(FS_ccGoods)" },
  { key: "variation_set_new", label: "バリエーション NewItem(PL・4ファイル)" },
  { key: "variation_set_update", label: "バリエーション Update(PL・4ファイル)" },
  { key: "category", label: "グループひもづけ(PL・カテゴリCSV)" },
];
const FS_FILE_TYPES_CF = [
  { key: "products", label: "商品CSV(FS_ccGoods)" },
  { key: "comment16", label: "独自コメント16のみ更新(CF・商品CSV形式)" },
  { key: "category", label: "グループひもづけ(CF・カテゴリCSV)" },
  { key: "option_set", label: "オプション(CF・取付工事 基本+選択肢の2ファイル)" },
  { key: "tag", label: "商品タグ(CF)" },
  { key: "variation_set_new", label: "バリエーション NewItem(CF・3ファイル)" },
  { key: "variation_set_update", label: "バリエーション Update(CF・3ファイル)" },
  { key: "image_alt", label: "商品画像ALT(CF)" },
];

type MallFileType = { key: string; label: string; book: string; isSet: boolean };

export function useCsvExport(
  active: boolean,
  tab: TabKey,
  condition: Record<string, unknown>,
  excluded: Set<string>
) {
  const [channels, setChannels] = useState<Channel[]>([]);
  // 出力先・ファイル種別は、商品詳細を開いて戻っても残るようブラウザのセッションに保存する
  const [target, setTargetState] = useState<string>(() => sessionStorage.getItem("csvExportTarget") ?? MASTER);
  const [fileType, setFileType] = useState(() => sessionStorage.getItem("csvExportFileType") ?? "products");
  useEffect(() => {
    sessionStorage.setItem("csvExportTarget", target);
    sessionStorage.setItem("csvExportFileType", fileType);
  }, [target, fileType]);
  const [mallTypes, setMallTypes] = useState<MallFileType[]>([]);
  const [count, setCount] = useState<{ total: number; excluded: number } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [exportJob, setExportJob] = useState<ExportJobStatus | null>(null);
  const [htmlStartedAt, setHtmlStartedAt] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!active || channels.length > 0) return;
    api<Channel[]>("/api/channels")
      .then((cs) => setChannels(cs.filter((c) => c.active)))
      .catch((e) => setError(e.message));
  }, [active, channels.length]);

  const selectedChannel = channels.find((c) => String(c.id) === target);
  const isFutureshop = selectedChannel?.code === "futureshop";

  // futureshop以外の連携先のファイル種別(サーバの lib/mallCsv.ts の定義。現行マクロのボタン相当)
  useEffect(() => {
    setMallTypes([]);
    if (target === MASTER || !selectedChannel || selectedChannel.code === "futureshop") return;
    api<{ fileTypes: MallFileType[] }>(`/api/exports/file-types?channelId=${target}`)
      .then((r) => setMallTypes(r.fileTypes))
      .catch((e) => setError(e.message));
  }, [target, selectedChannel]);

  // タブのブック(PL/CF)で選べるファイル種別
  const tabBook = tab === "CEILING_FAN" ? "CF" : "PL";
  const mallTypesForTab = mallTypes.filter((t) => t.book === tabBook || t.book === "ANY");
  const fileTypes = isFutureshop
    ? tab === "CEILING_FAN" ? FS_FILE_TYPES_CF : FS_FILE_TYPES_PL
    : [{ key: "products", label: "列定義どおり(SKU単位)" }, ...mallTypesForTab.map((t) => ({ key: t.key, label: t.label }))];
  const showFileTypes = target !== MASTER && (isFutureshop || mallTypesForTab.length > 0);
  // タブを変えて選べなくなった種別(CF専用のタグ等)は商品CSVに戻す
  // (連携先の一覧・他連携先の種別を読み込む前は判定しない)
  const typesReady = target === MASTER || (!!selectedChannel && (isFutureshop || mallTypes.length > 0));
  useEffect(() => {
    if (!typesReady) return;
    if (!fileTypes.some((t) => t.key === fileType)) setFileType("products");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, target, mallTypes, typesReady]);
  // ZIPでまとめるセット出力はプレビュー対象外(単一CSVのサブ種別はプレビュー可)
  const isSetType =
    ["option_set", "variation_set_new", "variation_set_update"].includes(fileType) ||
    mallTypes.some((t) => t.key === fileType && t.isSet);
  const noFieldMaps = !!selectedChannel && (selectedChannel._count?.fieldMaps ?? 0) === 0;

  function setTarget(t: string) {
    setTargetState(t);
    setFileType("products"); // 種別は連携先ごとに異なる
  }

  function filterBody(): Record<string, unknown> {
    const body: Record<string, unknown> = { ...condition };
    if (excluded.size > 0) body.excludeCodes = [...excluded];
    if (fileType !== "products") body.fileType = fileType;
    return body;
  }

  // 出力対象の件数(絞り込み件数・うち対象外)。条件や対象外が変わったら少し待って数え直す
  const conditionKey = JSON.stringify(condition);
  const excludedKey = [...excluded].join("\t");
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => {
      api<{ total: number; excluded: number }>("/api/exports/count", {
        method: "POST",
        body: JSON.stringify({ ...condition, ...(excludedKey && { excludeCodes: excludedKey.split("\t") }) }),
      })
        .then(setCount)
        .catch(() => setCount(null));
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, conditionKey, excludedKey]);

  async function loadPreview() {
    if (target === MASTER) return;
    setPreviewBusy(true);
    setError("");
    try {
      setPreview(
        await api<Preview>("/api/exports/preview", {
          method: "POST",
          body: JSON.stringify({ ...filterBody(), channelId: Number(target) }),
        })
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPreviewBusy(false);
    }
  }

  async function download() {
    setError("");
    setMessage("");
    try {
      if (target === MASTER) {
        await downloadByPost("/api/products/export", filterBody());
        return;
      }
      // 連携先CSVはサーバが1リクエストで生成して返す(数秒)。生成中はダイアログを表示
      setExportJob({ status: "RUNNING", phase: "作成中", processed: 0, total: 0, startedAt: Date.now() });
      try {
        await downloadByPost("/api/exports/download", { ...filterBody(), channelId: Number(target) });
        setExportJob(null);
      } catch (e) {
        // ダイアログにエラー表示(閉じるで消す)
        setExportJob({ status: "ERROR", phase: "", processed: 0, total: 0, error: e instanceof Error ? e.message : String(e) });
      }
    } catch (e) {
      setExportJob(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  // HTML出力(現行マクロの SPEC / Original＆Spec)。タブのブックで種別が決まる。対象は CSV と同じ
  async function downloadHtml() {
    setError("");
    setMessage("");
    setHtmlStartedAt(Date.now());
    try {
      const { fileType: _ignored, ...body } = filterBody();
      const res = await fetch("/api/html-exports/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ ...body, type: tab === "CEILING_FAN" ? "cf_original_spec" : "pl_spec" }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string; errors?: string[] };
        throw new Error([err.error ?? `HTTP ${res.status}`, ...(err.errors ?? []).slice(0, 10)].join("\n"));
      }
      await saveBlobResponse(res);
      setMessage("HTML の ZIP を保存しました。データ不備で出力しなかった商品があれば、ZIP 内の errors.txt に一覧があります");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setHtmlStartedAt(null);
    }
  }

  return {
    channels,
    target,
    setTarget,
    selectedChannel,
    fileType,
    setFileType,
    fileTypes,
    showFileTypes,
    isSetType,
    noFieldMaps,
    count,
    outputCount: count ? count.total - count.excluded : null,
    preview,
    closePreview: () => setPreview(null),
    previewBusy,
    loadPreview,
    exportJob,
    closeExportJob: () => setExportJob(null),
    download,
    htmlStartedAt,
    downloadHtml,
    message,
    error,
    clearError: () => setError(""),
  };
}

export type CsvExportState = ReturnType<typeof useCsvExport>;

// 一覧の上に出す「出力先とファイル」
export function CsvExportSettings({
  ex,
  closing,
  onClose,
}: {
  ex: CsvExportState;
  closing: boolean;
  onClose: () => void;
}) {
  // 開閉アニメーション: 外側(grid)の行の高さを 0 ⇔ 中身の高さ で伸縮させる(index.css)
  return (
    <div className={`csv-export-reveal${closing ? " closing" : ""}`}>
    <div className="csv-export-reveal-inner">
    <div className="panel csv-export-settings">
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>CSV出力</h3>
        <span className="muted">
          下の一覧の絞り込みが出力の対象です。出力したくない商品は左端の「出力」のチェックを外します。
        </span>
        <button className="export-close-button" style={{ marginLeft: "auto" }} onClick={onClose}>
          ✕ CSV出力を閉じる
        </button>
      </div>
      <div className="export-targets">
        <label className={`export-target ${ex.target === MASTER ? "selected" : ""}`}>
          <input type="radio" name="target" checked={ex.target === MASTER} onChange={() => ex.setTarget(MASTER)} />
          <div>
            <div className="target-name">汎用（マスタ形式）</div>
            <div className="muted">全項目・UTF-8(BOM)・商品単位</div>
          </div>
        </label>
        {ex.channels.map((c) => (
          <label key={c.id} className={`export-target ${ex.target === String(c.id) ? "selected" : ""}`}>
            <input
              type="radio"
              name="target"
              checked={ex.target === String(c.id)}
              onChange={() => ex.setTarget(String(c.id))}
            />
            <div>
              <div className="target-name">{c.name}</div>
              <div className="muted">
                {c.charset === "SHIFT_JIS" ? "Shift_JIS" : "UTF-8"}・
                {c.stockSyncMode === "QUANTITY"
                  ? "在庫数量"
                  : c.stockSyncMode === "AVAILABILITY"
                    ? "在庫あり/なし"
                    : "在庫なし"}
                ・{c._count?.fieldMaps ?? 0}列・SKU単位
              </div>
            </div>
          </label>
        ))}
      </div>
      {ex.showFileTypes && (
        <div className="field" style={{ marginTop: 12, marginBottom: 0 }}>
          <label>ファイル種別</label>
          <select value={ex.fileType} onChange={(e) => ex.setFileType(e.target.value)}>
            {ex.fileTypes.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {ex.noFieldMaps && (
        <div className="error" style={{ marginTop: 12, marginBottom: 0 }}>
          この連携先はCSV列定義（channel_field_maps）が未登録のため出力できません。
        </div>
      )}
    </div>
    </div>
    </div>
  );
}

// 一覧の下(画面下に固定)の出力バー。プレビュー・作成中はモーダル
export function CsvExportBar({
  ex,
  tab,
  closing,
  onClose,
  excludedSize,
  onResetExcluded,
}: {
  ex: CsvExportState;
  tab: TabKey;
  closing: boolean;
  onClose: () => void;
  excludedSize: number;
  onResetExcluded: () => void;
}) {
  const { count, outputCount, preview } = ex;
  return (
    <>
      <div className={`export-actionbar${closing ? " closing" : ""}`}>
        <div className="export-count">
          <div>
            出力対象 <b>{outputCount != null ? outputCount.toLocaleString() : "…"}</b> 件
            <span className="muted">
              {" "}
              （{ex.selectedChannel?.name ?? "汎用（マスタ形式）"}
              {ex.showFileTypes && ` ・ ${ex.fileTypes.find((t) => t.key === ex.fileType)?.label ?? ex.fileType}`}）
            </span>
          </div>
          <div className="muted">
            絞り込み {count ? count.total.toLocaleString() : "…"} 件
            {count && count.excluded > 0 && <> − 出力対象外 {count.excluded.toLocaleString()} 件</>}
            {excludedSize > 0 && (
              <>
                {" ・ "}
                <button
                  className="link-button"
                  onClick={() => {
                    if (!confirm(`出力対象外にした ${excludedSize} 件をすべて出力対象に戻しますか？`)) return;
                    onResetExcluded();
                  }}
                >
                  対象外 {excludedSize.toLocaleString()} 件をすべて戻す
                </button>
              </>
            )}
          </div>
        </div>
        <div className="export-buttons">
          {ex.target !== MASTER && !ex.isSetType && (
            <button onClick={ex.loadPreview} disabled={ex.previewBusy || ex.noFieldMaps || outputCount === 0}>
              {ex.previewBusy ? (
                <>
                  <Spinner />
                  生成中…
                </>
              ) : (
                "プレビュー"
              )}
            </button>
          )}
          <button
            onClick={ex.downloadHtml}
            disabled={ex.htmlStartedAt != null || outputCount === 0}
            title={
              tab === "CEILING_FAN"
                ? "現行Excelの「Original＆Spec」相当。登録フラグ ○△■● の商品の original/・spec/ を ZIP で出力"
                : "現行Excelの「FS_Spec」相当。登録フラグ ○ の商品の spec/（ペンダントライト一覧）・spec_other/（その他別管理一覧FS）を ZIP で出力"
            }
          >
            {ex.htmlStartedAt != null ? (
              <>
                <Spinner />
                HTML作成中…
              </>
            ) : (
              "HTML（スペックページ）"
            )}
          </button>
          <button
            className="primary"
            onClick={ex.download}
            disabled={ex.exportJob !== null || ex.noFieldMaps || outputCount === 0}
          >
            CSVダウンロード
          </button>
          <span className="export-buttons-sep" />
          <button className="export-close-button" onClick={onClose}>
            ✕ 閉じる
          </button>
        </div>
        {(ex.htmlStartedAt != null || ex.message || ex.error) && (
          <div className="export-note">
            {ex.htmlStartedAt != null ? (
              <LoadingStatus message="HTMLを作成しています" startedAt={ex.htmlStartedAt} note="全件で数秒〜数十秒かかります" />
            ) : ex.error ? (
              <span className="error" style={{ whiteSpace: "pre-wrap" }}>{ex.error}</span>
            ) : (
              <span style={{ color: "#166534" }}>{ex.message}</span>
            )}
          </div>
        )}
      </div>

      {preview && (
        <div className="modal-backdrop" onClick={ex.closePreview}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 style={{ margin: 0 }}>
                プレビュー（先頭 {preview.rows.length} 行 / 全 {preview.total.toLocaleString()} 行・{preview.channel.name}）
              </h3>
              <button onClick={ex.closePreview}>閉じる</button>
            </div>
            {preview.splitRows && preview.total > preview.splitRows && (
              <p className="muted" style={{ marginTop: 0 }}>
                分割目安 {preview.splitRows} 行を超えています（{Math.ceil(preview.total / preview.splitRows)} ファイルに分けてのアップロードを推奨）
              </p>
            )}
            <div className="table-scroll preview-scroll">
              <table className="table-nowrap">
                <thead>
                  <tr>
                    {preview.header.map((h, i) => (
                      <th key={i}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row, ri) => (
                    <tr key={ri}>
                      {row.map((cell, ci) => (
                        <td key={ci} title={cell} style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis" }}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {ex.exportJob && (
        <div className="modal-backdrop">
          <div className="modal" style={{ width: 420 }}>
            <div className="modal-header">
              <h3 style={{ margin: 0 }}>CSV出力</h3>
            </div>
            {ex.exportJob.status === "ERROR" ? (
              <>
                <p className="error" style={{ whiteSpace: "pre-wrap" }}>
                  エラー: {ex.exportJob.error ?? "不明なエラー"}
                </p>
                <div style={{ textAlign: "right" }}>
                  <button onClick={ex.closeExportJob}>閉じる</button>
                </div>
              </>
            ) : (
              <>
                <ProgressBar percent={null} />
                <LoadingStatus
                  message="ファイルを作成しています"
                  startedAt={ex.exportJob.startedAt}
                  note="作成が終わると自動でダウンロードが始まります(数秒〜数十秒)"
                />
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
