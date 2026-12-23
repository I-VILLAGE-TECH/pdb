// 現行2ブック（ペンダントライト一覧.xlsm / シーリングファン一覧.xlsb）の解析
// Web画面のインポートと CLI(scripts/import-excel.ts) の両方で使う
import { parseCfPriceFormulas, parsePlPriceFormulas } from "./priceCalc.js";
import * as XLSX from "xlsx";
import { plRowColumns, plRowImages } from "./plRowColumns.js";
import { cfStatusFromArrival } from "./cfArrival.js";
import { plParentIndex, plRowKindError } from "./plParentRow.js";

// ---------- 抽出結果の型（import側と共有） ----------

export type MakerJson = {
  makerCode: string;
  nameJp: string;
  nameEn?: string | null;
  imgFolder?: string | null;
};

export type ProductJson = Record<string, unknown> & {
  productCode: string;
  category: string;
  productKind: string;
  makerCode?: string | null;
  name: string;
  lightingAttrs?: Record<string, unknown> | null;
  fanAttrs?: Record<string, unknown> | null;
  images?: Array<Record<string, unknown>>;
  variations?: Array<Record<string, unknown>>;
  setComponents?: Array<Record<string, unknown>>;
  channelPrices?: Array<{ channelCode: string; price: number }>;
};

export type ExtractResult = {
  bookType: "PL" | "CF";
  products: ProductJson[];
  makers: MakerJson[];
  // CF: Amazon の ASIN 一覧シート(ブックにあったシートだけ。取込で amazon_asins をシートごとに入れ替える)
  amazonAsins?: AmazonAsinSheet[];
};
export type AmazonAsinRow = {
  sku: string;
  productIdValue: string | null;
  productIdType: string | null;
  fulfillmentChannel: string | null;
  duplicated: boolean;
};
export type AmazonAsinSheet = { account: "IV" | "SD"; rows: AmazonAsinRow[] };

// ---------- ユーティリティ ----------

type Cell = string | number | boolean | Date | null | undefined;
type Row = Cell[];

function s(v: Cell): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  const text = String(v).trim();
  return text || null;
}

function rawS(v: unknown): string | null {
  if (v == null) return null;
  const t = String(v);
  return t.trim() ? t : null;
}
function numInt(v: Cell): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function numFloat(v: Cell): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function flag(v: Cell): boolean {
  const t = s(v);
  return t === "○" || t === "◎" || t === "Y" || t === "y" || t === "True" || t === "TRUE" || t === "あり";
}

function isoDate(v: Cell): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  const m = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(String(v));
  if (m) {
    return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}T00:00:00.000Z`;
  }
  return null;
}

// 台帳の日付列(PL EK〜EO)。日付セルは YYYY-MM-DD、先頭に日付がある文字(例: 2026/6/19★価格改定)はその日付。
// 日付以外の文字(★・△ など)や日付に付いた文字は text に原文を残す
// (日付セルは取込環境のタイムゾーンで0時になるため、12時間ずらしてから日付を取る)
function ledgerDate(v: Cell): { date: string | null; text: string | null } {
  if (v == null || v === "") return { date: null, text: null };
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return { date: null, text: null };
    return { date: new Date(v.getTime() + 12 * 3600 * 1000).toISOString().slice(0, 10), text: null };
  }
  if (typeof v === "number") {
    // 日付の書式が付いていないシリアル値(1900年起点。1955〜2119年の範囲だけ日付とみなす)
    if (v >= 20000 && v < 80000 && Number.isInteger(v)) {
      return { date: new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10), text: null };
    }
    return { date: null, text: String(v) };
  }
  const t = String(v).trim();
  if (!t) return { date: null, text: null };
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(t);
  const date = m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
  return { date, text: date && t.length === m![0].length ? null : t };
}

// ---------- 列の並びの検査 ----------
// 台帳に列が追加・移動されると、取込は列番号で読むため別の列の値が入ってしまう(業務確認 No.17)。
// 取込で使う主な列の見出しに決まった語が含まれるかを確かめ、違えば取り込まずに止める。
// 見出しは全角・半角を揃え(NFKC)、空白・改行を除いて比べる
type HeaderAnchor = [col: number, keyword: string];
export const PL_HEADER_ANCHORS: Record<string, HeaderAnchor[]> = {
  ペンダントライト一覧: [
    [0, "投入フラグ"], [4, "販売終了"], [7, "メーカID"], [13, "カラー"], [15, "製品識別"], [16, "fazoo管理型番親"],
    [18, "fazoo管理型番(ユニーク)"], [24, "メーカー型番"], [26, "仕入れ値"], [29, "販売価格"], [50, "照明幅"],
    [76, "電球色"], [80, "メーカーカラー"], [82, "代表的なイメージ"], [85, "カテゴリ(カラー)"], [91, "JANコード"],
    [99, "メイン画像"], [128, "延長保証"], [131, "商品画像フォルダ"], [135, "手書き欄"], [140, "作業日"],
    [141, "入力者"], [142, "新規登録日"], [143, "公開日"], [144, "生産終了"], [146, "備考"],
  ],
  その他別管理一覧FS: [
    [0, "投入フラグ"], [4, "販売終了"], [13, "カラー"], [16, "fazoo管理型番親"], [18, "fazoo管理型番(ユニーク"],
    [24, "メーカー型番"], [99, "メイン画像"], [131, "商品画像フォルダ"], [135, "手書き欄"], [137, "作業日"],
    [138, "入力者"], [139, "新規登録日"], [140, "公開日"], [141, "生産終了"], [145, "備考"],
  ],
};
export const CF_HEADER_ANCHORS: HeaderAnchor[] = [
  [2, "入荷予定"], [5, "作業メモ欄"], [6, "入荷待ち文言"], [9, "識別番号"], [15, "ID商品管理"], [16, "メーカー"],
  [18, "商品概要"], [20, "組み合わせ型番"], [32, "幅"], [36, "重量"], [66, "カラー種別"], [67, "本体カラー"],
  [80, "保障期間"], [86, "サブ紹介文"], [98, "通常出荷納期"], [103, "備考"], [112, "画像データ1"],
  [116, "FS用動画HTML"], [143, "事例写真リンク"],
];
const normHeader = (v: Cell) => (v == null ? "" : String(v)).normalize("NFKC").replace(/\s+/g, "");
function checkHeaders(rows: Row[], sheetName: string, headerRow: number, anchors: HeaderAnchor[]) {
  const header = rows[headerRow] ?? [];
  const bad = anchors.filter(([col, kw]) => !normHeader(header[col]).includes(kw.normalize("NFKC")));
  if (bad.length === 0) return;
  const lines = bad
    .slice(0, 5)
    .map(([col, kw]) => `${XLSX.utils.encode_col(col)}列は「${kw}」の列のはずが「${normHeader(header[col]) || "空"}」になっています`);
  throw new Error(
    `「${sheetName}」シートの列の並びが取込の想定と違うため、取り込みを止めました(列の追加・移動があった可能性があります。開発側で取込位置の修正が必要です)\n` +
      lines.join("\n") +
      (bad.length > 5 ? `\nほか ${bad.length - 5} 列` : "")
  );
}

function sheetRows(wb: XLSX.WorkBook, name: string): Row[] {
  const ws = wb.Sheets[name];
  if (!ws) throw new Error(`シート「${name}」が見つかりません`);
  return XLSX.utils.sheet_to_json<Row>(ws, { header: 1, raw: true, defval: null });
}

// 日付のセル(取込は Date、台帳セルの写し ledger_rows.cells は {"$date": ISO})。日付でなければ null
function cellDate(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (v && typeof v === "object" && typeof (v as { $date?: unknown }).$date === "string") return new Date((v as { $date: string }).$date);
  return null;
}

// セルの生値(数値/文字列の型を保持。日付はISO文字列)。Amazon など VBA の Cell.Value をそのまま文字列化する出力用
function cellRaw(v: Cell): string | number | boolean | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  return v;
}

// 台帳の行の生セル(ledger_rows に保存)。スプレッドシート・GAS は getValues の値をそのまま使うため、
// 空欄は ""、数値・文字列は型のまま、日付は JSON で持てるよう {"$date": ISO} にする(読む側で Date に戻す)
export type LedgerRowJson = { sheet: string; rowNo: number; skuCode: string | null; listed: boolean; cells: unknown[] };
function ledgerCells(row: Row): unknown[] {
  return Array.from(row, (v) => (v == null ? "" : v instanceof Date ? { $date: v.toISOString() } : v));
}

// ---------- ペンダントライト（.xlsm） ----------

const PL_SHEET = "ペンダントライト一覧";
// 同じ列構成の別管理シート(オプション・ライティングレール部材等)。FS出力は同じマクロで行う
const PL_OTHER_SHEET = "その他別管理一覧FS";
// シートで位置が違う列(0始まり)。その他別管理一覧FS は作業管理列が3列左にあり、カテゴリ(カラー)列が無い
const PL_SHEET_COLS: Record<string, { memo: number; note: number; inputBy: number; colorCategory: number | null; dates: Record<"workDate" | "newRegDate" | "publishedDate" | "eolDate", number> }> = {
  ペンダントライト一覧: {
    memo: 146, // EQ 備考
    note: 135, // EF 手書き欄
    inputBy: 141, // EL 入力者
    colorCategory: 85, // CH カテゴリ（カラー）
    dates: { workDate: 140, newRegDate: 142, publishedDate: 143, eolDate: 144 }, // EK 作業日 / EM 新規登録日 / EN 公開日 / EO 生産終了
  },
  その他別管理一覧FS: {
    memo: 145, // EP 備考
    note: 135, // EF 手書き欄
    inputBy: 138, // EI 入力者
    colorCategory: null, // CH は「カテゴリ（タイプ別）1」
    dates: { workDate: 137, newRegDate: 139, publishedDate: 140, eolDate: 141 }, // EH / EJ / EK / EL
  },
};

const PL_IMAGE_COLS: Array<[number, string, number]> = [
  [99, "MAIN", 2],
  [101, "IMAGE", 15],
  [116, "SIZE", 3],
  [119, "FUNCTION", 6],
];

function plStatus(row: Row, sheetName: string): string {
  // データ削除列はメインシートのみ(その他別管理一覧FSの同じ列は別の用途)
  if (sheetName === PL_SHEET && s(row[145])) return "HIDDEN";
  const end = s(row[4]); // 販売終了 ○終了 / △終了在庫有
  if (end === "○") return "DISCONTINUED";
  if (end === "△") return "DISCONTINUED_IN_STOCK";
  if (s(row[3])) return "BACKORDER"; // 入荷待ち
  return "ACTIVE";
}

export function extractPl(wb: XLSX.WorkBook): ExtractResult {
  const makers = new Map<string, MakerJson>();
  const groups = new Map<string, { rows: Row[]; parent: Row | null; children: Row[]; sheet: string }>();

  // データ行の直後にID(メーカー記号+通番)だけ数式で埋まったテンプレート行が続く箇所がある。
  // 現行VBAの関連商品(独自コメント(8))はこの行も範囲判定に含むため、直前の商品にそのID値を記録して再現する
  const templateFollows = new Map<string, string>();
  const sheets = [PL_SHEET, ...(wb.SheetNames.includes(PL_OTHER_SHEET) ? [PL_OTHER_SHEET] : [])];
  // シートごとのA1セル(Variationモード/Optionモード)。FS商品CSVの在庫管理・現在在庫数が切り替わる
  const sheetModes = new Map<string, string | null>();
  // 行のシート上の位置(HTML出力: 商品グループ内の行をシート順に並べる)
  const rowPos = new Map<Row, number>();
  // 価格の列(AA 仕入値・AC 定価税込・AD 販売価格・AW 合計)の式。率・加算額を読み取る(lib/priceCalc.ts)
  const priceFormulas = new Map<Row, { aa?: string; ac?: string; ad?: string; aw?: string }>();
  for (const sheetName of sheets) {
    const rows = sheetRows(wb, sheetName);
    const ws = wb.Sheets[sheetName];
    const top = XLSX.utils.decode_range(ws["!ref"] ?? "A1").s.r;
    const formulaAt = (ri: number, col: number): string | undefined => ws[XLSX.utils.encode_cell({ r: top + ri, c: col })]?.f;
    checkHeaders(rows, sheetName, 2, PL_HEADER_ANCHORS[sheetName] ?? []);
    sheetModes.set(sheetName, s(rows[0]?.[0]));
    let lastParentCode: string | null = null;
    for (let ri = 3; ri < rows.length; ri++) {
      const row: Row = [...(rows[ri] ?? [])];
      row.length = Math.max(row.length, 170);
      const sku = s(row[18]); // fazoo管理型番(ユニーク)
      const parentCode = s(row[16]); // fazoo管理型番 親
      if (!sku || !parentCode) {
        if (s(row[7]) && s(row[9]) && lastParentCode && !templateFollows.has(lastParentCode)) {
          templateFollows.set(lastParentCode, `${s(row[7])}${s(row[9])}`);
        }
        continue;
      }
      lastParentCode = parentCode;
      rowPos.set(row, ri);
      priceFormulas.set(row, { aa: formulaAt(ri, 26), ac: formulaAt(ri, 28), ad: formulaAt(ri, 29), aw: formulaAt(ri, 48) });
      const makerCode = s(row[7]);
      if (makerCode && !makers.has(makerCode)) {
        makers.set(makerCode, {
          makerCode,
          nameJp: s(row[20]) ?? makerCode,
          nameEn: s(row[21]),
          imgFolder: s(row[131]),
        });
      }
      let g = groups.get(parentCode);
      if (!g) {
        g = { rows: [], parent: null, children: [], sheet: sheetName };
        groups.set(parentCode, g);
      }
      g.rows.push(row);
    }
  }
  // 親の行は製品識別［P］で決める(plParentRow.ts の plParentIndex。画面で行を保存したときと同じ決まり)
  for (const g of groups.values()) {
    const i = plParentIndex(g.rows.map((r) => s(r[15])));
    g.parent = i == null ? null : g.rows[i];
    g.children = g.rows.filter((_, j) => j !== i);
  }

  const products: ProductJson[] = [];
  const noParent: string[] = [];
  for (const [parentCode, g] of groups) {
    // マクロ(futureshopPublic.bas SetOneDataAddCheck_fs)は投入フラグ○の行を出すときだけ親の行を探して止まる。○の行が無ければ止めない
    const kindError = plRowKindError(g.rows.map((r) => ({ kind: s(r[15]), listed: s(r[0]) === "○" })));
    if (kindError) noParent.push(`${parentCode}（${g.sheet}・${g.rows.map((r) => (rowPos.get(r) ?? 0) + 1).join("・")}行目）: ${kindError}`);
    const p = g.parent ?? g.children[0];
    if (!p) continue;
    const kind = s(p[15]);
    const allRows = [p, ...g.children];

    const categoryMap: Record<string, string> = {
      PL: "PENDANT_LIGHT",
      CL: "CEILING_LIGHT",
      CF: "CEILING_FAN",
    };
    const category = categoryMap[s(p[6]) ?? "PL"] ?? "OTHER";

    const images: Array<Record<string, unknown>> = [];
    for (const [start, imageType, count] of PL_IMAGE_COLS) {
      for (let i = 0; i < count; i++) {
        const fn = s(p[start + i]);
        if (fn) images.push({ imageType, sortNo: i + 1, fileName: fn });
      }
    }
    if (s(p[125])) {
      images.push({
        imageType: "BANNER",
        sortNo: 1,
        fileName: s(p[125]),
        linkUrl: s(p[126]),
        title: s(p[127]),
      });
    }

    const descriptions: Array<{ label: string; body: string }> = [];
    const descDefs: Array<[number, string]> = [
      [94, "機能詳細1"],
      [95, "機能詳細2"],
      [96, "機能詳細3"],
      [97, "機能詳細4"],
      [98, "機能詳細5"],
    ];
    for (const [idx, label] of descDefs) {
      const body = s(p[idx]);
      if (body) descriptions.push({ label, body });
    }

    const variations: Array<Record<string, unknown>> = [];
    for (const r of allRows) {
      const vno = numInt(r[17]) ?? variations.length + 1;
      variations.push({
        variationNo: vno,
        skuCode: s(r[18]),
        axisName: "電球",
        optionValue: s(r[154]) ?? s(r[76]),
        modelNumber: rawS(r[24]), // 末尾スペースも現行出力(ページ名等)に効くため生値
        janCode: s(r[91]),
        price: numInt(r[48]) ?? numInt(r[29]),
        // 行ごとの価格(AA〜AW)と、式から読み取った率(価格の自動計算。lib/priceCalc.ts)
        cost: numInt(r[26]), // AA 仕入値(税抜)
        sellingPrice: numInt(r[29]), // AD 販売価格(税込)
        bulbPrice: numFloat(r[34]), // AI 組み合わせ電球 1 つの値段(税抜)
        option1Price: numInt(r[40]), // AO 組み合わせ製品(1)の値段
        option2Price: numInt(r[46]), // AU 組み合わせ製品(2)の値段
        ...parsePlPriceFormulas(priceFormulas.get(r) ?? {}, r[24] == null ? null : String(r[24])),
        isRepresentative: r === p,
        sortNo: numInt(r[19]),
        detail: s(r[93]), // 行ごとの機能詳細(結合済み)。FS独自コメント(6)の電球タブ本文
        bulbColor: s(r[76]), // 行ごとの電球色(タブラベル用)
        bulbReplacement: s(r[59]), // 行ごとの電球1(タブ内アイコン用)
        eosFlag: s(r[4]) === "○", // 行の販売終了(E列)
        bulbKind2: s(r[74]), // 行の電球種類2
        bulbType: s(r[75]), // 行の電球の種類
        dimming: s(r[77]), // 行の調光方法
        relKey: `${s(r[7]) ?? ""}${s(r[9]) ?? ""}` || null, // メーカーID+通番(関連範囲判定)
        warrantyFlag: s(r[128]), // 行のfazoo延長保証
        shape: s(r[89]), // 行のカテゴリ(形)
        installEdw: s(r[12]), // 行の取付方法E/D/W
        mainBulbCount: numInt(r[60]), // 行ごとのメイン電球数(タブ内アイコン用)
        listed: s(r[0]) === "○", // 行の登録フラグ(FSページ名等の型番連結対象)
        backorder: s(r[3]) === "○", // 行の入荷待ち(FSバリエーション在庫0)
        rowName: rawS(r[82]), // 行のイメージ名(FS商品名は行単位で組み立てる)
        rowDisplayModel: rawS(r[23]), // 行の掲載用型番
        rowInstallType: s(r[14]), // 行の取付タイプ
        imageName: s(r[99]), // 行のメイン画像1(FS関連商品(独自コメント(8))は範囲内の行の画像を使う)
        ...plRowColumns(r), // 行ごとの項目(楽天・Yahoo PL の出力用)
        images: plRowImages(r), // 行ごとの画像 M01〜F06
      });
    }

    const setComponents: Array<Record<string, unknown>> = [];
    if (s(p[30])) {
      setComponents.push({ componentModel: s(p[30]), role: "BULB", qty: numInt(p[60]) ?? 1 });
    }
    for (const col of [36, 42]) {
      if (s(p[col])) setComponents.push({ componentModel: s(p[col]), role: "PRODUCT", qty: 1 });
    }

    // 作業管理列(本シート EK〜EO)。入力者以外は日付
    const cols = PL_SHEET_COLS[g.sheet] ?? PL_SHEET_COLS[PL_SHEET];
    const ledgerDates = (() => {
      const values: Record<string, string | null> = { inputBy: s(p[cols.inputBy]) };
      const texts: Record<string, string> = {};
      for (const [key, col] of Object.entries(cols.dates)) {
        const d = ledgerDate(p[col]);
        values[key] = d.date;
        if (d.text) texts[key] = d.text;
      }
      return { values, texts: Object.keys(texts).length > 0 ? texts : undefined };
    })();

    products.push({
      // 商品グループの各行(シート順)。楽天 GAS は1行=楽天の1商品として読む
      ledgerRows: [...allRows]
        .sort((a, b) => (rowPos.get(a) ?? 0) - (rowPos.get(b) ?? 0))
        .map((r) => ({
          sheet: g.sheet,
          rowNo: (rowPos.get(r) ?? 0) + 1,
          skuCode: s(r[18]),
          listed: s(r[0]) === "○",
          cells: ledgerCells(r),
        })),
      sheetRow: products.length + 1,
      productCode: parentCode,
      category,
      productKind: kind === "単品" && g.children.length === 0 ? "SINGLE" : "VARIATION_PARENT",
      makerCode: s(p[7]),
      seriesCode: s(p[10]),
      genreCode: s(p[12]),
      seqNo: numInt(p[9]),
      name: rawS(p[82]) ?? rawS(p[23]) ?? parentCode, // イメージ名は末尾スペースも現行出力に効くため生値
      summary: s(p[22]),
      modelNumber: rawS(p[24]), // 掲載用型番との一致判定(商品名)は生値同士で行う
      displayModelNumber: rawS(p[23]), // 掲載用型番(末尾スペース保持)
      warranty: s(p[128]), // 3年保証(○)。FSアイコン・レイアウト割当名に使用
      janCode: s(p[91]),
      status: plStatus(p, g.sheet),
      statusNote: s(p[5]),
      successorModel: rawS(p[133]), // 後継機種リンクのkeywordに生値が入る
      releaseDate: isoDate(p[90]),
      cost: numInt(p[26]),
      listPriceExTax: numInt(p[27]),
      listPriceInTax: numInt(p[28]),
      sellingPrice: numInt(p[29]),
      totalPrice: numInt(p[48]),
      supplier: s(p[25]),
      widthMm: numInt(p[50]),
      depthMm: numInt(p[51]),
      heightMm: numInt(p[52]),
      weightKg: numFloat(p[53]),
      totalHeightMinMm: numInt(p[54]),
      totalHeightMaxMm: numInt(p[55]),
      bodyColor: rawS(p[80]), // メーカー独自のカラー名(CC列。生値。FS独自コメント(6)のカラー行に末尾スペースも出る)
      colorCode: s(p[13]), // 型番用カラー(N列)
      colorCategory: cols.colorCategory == null ? null : s(p[cols.colorCategory]), // カテゴリ(カラー)(CH列)
      comment: rawS(p[92]),
      detail: s(p[93]),
      descriptions: descriptions.length > 0 ? descriptions : null,
      isNew: flag(p[1]),
      isRecommended: flag(p[2]),
      memo: s(p[cols.memo]), // 備考(本シート EQ列 / その他 EP列)
      note: s(p[cols.note]), // 手書き欄(EF列。キーワード)
      ...ledgerDates.values,
      otherSheet: g.sheet === PL_OTHER_SHEET, // その他別管理一覧FSの商品
      optionMode: sheetModes.get(g.sheet) === "Optionモード", // シートのA1セル(Variationモード/Optionモード)
      templateRelKey: templateFollows.get(parentCode) ?? null,
      // 作業日等の列で日付にならなかった原文(★・△・文字付きの日付)
      workDateText: ledgerDates.texts?.workDate ?? null,
      newRegDateText: ledgerDates.texts?.newRegDate ?? null,
      publishedDateText: ledgerDates.texts?.publishedDate ?? null,
      eolDateText: ledgerDates.texts?.eolDate ?? null,
      // 出力では使っていない台帳の項目(取付可能数は lightingAttrs.attachableCount)
      internalKeywordsAuto: s(p[129]), // DZ 自動生成内部キーワード
      internalKeywordsManual: s(p[130]), // EA 手動入力内部キーワード
      shopserveModel: s(p[134]), // EE ショップサーブ型番
      yahooRakutenPublished: s(p[136]), // EG Yahoo・楽天の掲載
      catalog: s(p[148]), // ES カタログ
      lightingAttrs: {
        bulbType: s(p[75]),
        bulbKind: s(p[74]),
        initialBulbType: s(p[70]),
        bulbColor: s(p[76]),
        bulbBase: s(p[62]),
        mainBulbCount: numInt(p[60]),
        subBulb: s(p[61]),
        bulbReplacement: s(p[59]),
        bundledBulbModel: s(p[30]),
        brightnessLm: s(p[71]),
        colorTempLow: numInt(p[72]),
        colorTempHigh: numInt(p[73]),
        raValue: numInt(p[63]),
        wattEquivalent: s(p[64]),
        wattEquivalentTable: s(p[65]),
        dimmingMethod: s(p[77]),
        stepSwitching: flag(p[78]),
        pullSwitch: flag(p[68]),
        remoteIncluded: flag(p[69]),
        installationCode: s(p[12]),
        installationType: s(p[14]),
        installImage: s(p[79]), // 取付画像名(FS独自コメント(5)。値があれば固定4種より優先)
        inclinedCeiling: s(p[57]),
        highCeiling: flag(p[58]),
        cordStorage: s(p[56]),
        attachableCount: numInt(p[157]),
        tatami: s(p[66]),
        roomWholeLighting: flag(p[67]),
        material: s(p[81]),
        tags: {
          style1: s(p[83]),
          style2: s(p[84]),
          color: s(p[85]),
          type: s(p[86]),
          material1: s(p[87]),
          material2: s(p[88]),
          shape: s(p[89]),
        },
      },
      images,
      variations,
      setComponents,
    });
  }

  // 現行マクロと同じく、登録フラグ○の行の製品識別が止まる形なら止める(plRowKindError)
  if (noParent.length > 0) {
    throw new Error(
      `製品識別［P］が現行マクロで止まる形の商品があるため、取り込みを止めました\n` +
        noParent.slice(0, 10).join("\n") +
        (noParent.length > 10 ? `\nほか ${noParent.length - 10} 件` : "")
    );
  }
  return { bookType: "PL", products, makers: [...makers.values()] };
}

// ---------- シーリングファン（.xlsb） ----------

const CF_SHEET = "シーリングファンデータ";

const CF_SET_MODEL_COLS: Array<[number, string]> = [
  [22, "FAN"],
  [23, "LIGHT"],
  [24, "PIPE"],
  [25, "FLANGE"],
  [26, "REMOTE"],
  [27, "BLADE"],
  [28, "OPTION"],
];

// 実シートは110列目(0始まり)に「ダクトレール取り付け」が挿入されており、VBAの INPUT_COL 定数(Common.bas)より
// 以降の列が1つ右にずれている。ここでは実シートの位置で指定する
const CF_IMAGE_COLS: Array<[number, string, number]> = [
  [112, "MAIN", 1],
  [113, "MAIN", 2],
  ...Array.from({ length: 10 }, (_, i) => [119 + i, "IMAGE", i + 1] as [number, string, number]),
  [129, "SIZE", 1],
  [130, "SIZE", 2],
  ...Array.from({ length: 3 }, (_, i) => [131 + i, "FUNCTION", i + 1] as [number, string, number]),
  [134, "REMOTE", 1],
  [135, "ACCESSORY", 1],
  ...Array.from({ length: 4 }, (_, i) => [136 + i, "LIST", i + 1] as [number, string, number]),
  [140, "AD", 1],
  [141, "AD", 2],
  [142, "ORIGINAL", 1],
];

// 販売価格の加算額: 台帳には加算額の列がなく、AT 販売価格(税別)の式 ROUND((AN*率)+3000+450,0) に数字で書いてある。
// 式の中で足している数字の合計を加算額とする(+450 も含める)。(AN-5000)*率 … +5000 の形の 5000 は加工費なので除く。
// 式が無い(手入力)・定価販売(=AN)・部品の合計など、この形でない行は null
export function cfPriceAddon(formula: string | null | undefined): number | null {
  if (!formula) return null;
  const f = formula.replace(/\s|\$/g, "").replace(/^=/, "").replace(/([A-Z]{1,3})\d+/g, "$1");
  const m = f.match(/^ROUND\(\(*(?:AN|\(AN-(\d+)\))\*[\d.]+\)*((?:[+-]\d+)*)\)*,0\)$/);
  if (!m) return null;
  const fee = m[1] ? Number(m[1]) : 0;
  const parts = (m[2].match(/[+-]\d+/g) ?? []).map(Number);
  // 加工費の形は、引いた額と同じ額を足し戻している。その1つ分を除く
  const i = fee ? parts.indexOf(fee) : -1;
  if (fee && i < 0) return null;
  return parts.filter((_, j) => j !== i).reduce((a, b) => a + b, 0);
}

// 状態は C 列「入荷予定」の値だけで決める(画面での保存と同じ規則。lib/cfArrival.ts)。
// J 列の識別番号(identNo)は状態には使わない(C 列が空なら販売中=通常発送)
function cfStatus(row: Row): string {
  return cfStatusFromArrival(s(row[2]));
}

// CF の出力が読む値のうち、台帳の値のまま(丸めず・文字も含めて)持つカラム。
// 取込と、取込済みの商品へ台帳セルの写しから入れる scripts/backfill-cf-columns.ts で使う
export function cfRowColumns(row: Row) {
  return {
    product: {
      registerFlag: s(row[0]), // 商品登録フラグ(○=登録 △■●=HTMLのみ 等)
      arrivalText: s(row[6]), // 入荷待ち文言(納期バナー用)
      identNo: numInt(row[9]), // 識別番号(1:予約 2:セール 3:入荷予定)
      priority: s(row[1]),
      nameId: s(row[17]), // 商品名ID(FS商品名の【】内。空なら商品コード)
      makerDisplayName: s(row[16]), // メーカー名セル(その他メーカーの表記用)
      amazonDeleteFlag: s(row[4]), // ○=削除で更新 ×=出品しない
      yahooListPriceUrl: s(row[144]),
      isOpenPrice: (s(row[40]) ?? "").toUpperCase() === "O", // 定価「O」= オープン価格
      widthMm: numFloat(row[32]),
      heightMm: numFloat(row[33]),
      weightKg: numFloat(row[36]),
      moneyBackDays: flag(row[81]) ? 90 : s(row[81]) === "なし" ? 0 : null, // 「なし」は返金保証なし(バナー表示)
      reserveStartAt: cellDate(row[7]), // 予約・セール開始 / 在庫切れの入荷日(日付でないメモ書きは持たない)
      reserveEndAt: cellDate(row[8]), // 予約・セール終了
      // 商品名・サブ紹介文1は前後の空白も台帳のまま持つ(出力は商品名の末尾の空白を型番との区切りに使っている)
      summary: rawS(row[19]), // T 商品名(S が空のときも T をそのまま持つ。出力は T 列として使う)
      detail: rawS(row[86]),
    },
    fanAttrs: {
      windVolumeLabel: typeof row[58] === "string" && numFloat(row[58]) == null ? s(row[58]) : null, // "large1"=大風量
      remoteType: s(row[72]), // あり/1ch/2ch/3ch/プルSW/壁/-
      tatamiFrom: numFloat(row[77]),
      tatamiTo: numFloat(row[78]),
    },
    variationImage: s(row[102]), // バリエーション画像データ(電球色選択ブロック)
  };
}

export function extractCf(wb: XLSX.WorkBook): ExtractResult {
  const rows = sheetRows(wb, CF_SHEET);
  // 加算額は値でなく式から読む(sheetRows は値だけのため、AT 列のセルの式を直接見る)
  const cfWs = wb.Sheets[CF_SHEET];
  const cfTop = XLSX.utils.decode_range(cfWs["!ref"] ?? "A1").s.r;
  const formulaAt = (ri: number, col: number): string | undefined => cfWs[XLSX.utils.encode_cell({ r: cfTop + ri, c: col })]?.f;
  checkHeaders(rows, CF_SHEET, 0, CF_HEADER_ANCHORS);
  const makers = new Map<string, MakerJson>();
  const products: ProductJson[] = [];

  // Amazon ASIN一覧(Amazon作成用.bas の DataUproadCheck / DataUproadCheckSD が A列=出品者SKU の完全一致で参照。
  // 同じSKUが複数あれば最後の行。重複は CheckAsinOverlapIV/SD で停止)。I:商品IDタイプ N:商品ID P:フルフィルメント・チャンネル
  const amazonAsins: AmazonAsinSheet[] = [];
  for (const [account, name] of [["IV", "Amazon(IV-ASIN)"], ["SD", "Amazon(SD-ASIN)"]] as const) {
    if (!wb.SheetNames.includes(name)) continue;
    const m = new Map<string, AmazonAsinRow>();
    const arows = sheetRows(wb, name);
    for (let ri = 1; ri < arows.length; ri++) {
      const r = arows[ri] ?? [];
      if (r[0] == null || r[0] === "") continue;
      const sku = String(cellRaw(r[0]));
      const text = (v: Cell) => (v == null || v === "" ? null : String(cellRaw(v)));
      m.set(sku, { sku, productIdValue: text(r[13]), productIdType: text(r[8]), fulfillmentChannel: text(r[15]), duplicated: m.has(sku) });
    }
    amazonAsins.push({ account, rows: [...m.values()] });
  }

  for (let ri = 1; ri < rows.length; ri++) {
    const row: Row = [...(rows[ri] ?? [])];
    row.length = Math.max(row.length, 170);

    const code = s(row[15]); // ID商品管理
    const name = s(row[18]) ?? s(row[19]);
    if (!code || !name || !/^[A-Z]{2,4}\d+/.test(code)) continue;

    const cfRow = cfRowColumns(row);
    const makerCode = s(row[11]);
    if (makerCode && !makers.has(makerCode)) {
      makers.set(makerCode, { makerCode, nameJp: s(row[16]) ?? makerCode, nameEn: null, imgFolder: null });
    }

    const setComponents: Array<Record<string, unknown>> = [];
    for (const [col, role] of CF_SET_MODEL_COLS) {
      const model = s(row[col]);
      if (model) setComponents.push({ componentModel: model, role, qty: 1 });
    }

    const images: Array<Record<string, unknown>> = [];
    for (const [col, imageType, sortNo] of CF_IMAGE_COLS) {
      const fn = s(row[col]);
      if (fn) images.push({ imageType, sortNo, fileName: fn });
    }
    if (s(row[114])) images.push({ imageType: "FEATURE", sortNo: 1, fileName: s(row[114]) });
    if (s(row[115])) images.push({ imageType: "FEATURE", sortNo: 2, fileName: s(row[115]) });

    const variations: Array<Record<string, unknown>> = [];
    const axis = s(row[93]);
    const listed = s(row[0]) === "○"; // 商品登録フラグ(FS出力対象は○行のみ)
    for (let i = 0; i < 3; i++) {
      const vmodel = s(row[29 + i]);
      const opt = s(row[94 + i]);
      if (vmodel || opt) {
        variations.push({
          variationNo: i + 1,
          skuCode: `${code}v${i + 1}`,
          axisName: axis,
          optionValue: opt,
          modelNumber: vmodel,
          isRepresentative: i === 0,
          additionalLeadTime: s(row[99 + i]),
          imageName: i === 0 ? s(row[102]) : null,
          listed,
        });
      }
    }
    if (variations.length === 0) {
      variations.push({
        variationNo: 1,
        skuCode: `${code}v1`,
        modelNumber: s(row[21]) ?? s(row[20]),
        isRepresentative: true,
        imageName: cfRow.variationImage, // バリエーションの無い商品でも電球色選択ブロックに使う
        listed,
      });
    }

    const descriptions: Array<{ label: string; body: string }> = [];
    for (const [idx, label] of [
      [85, "サブ紹介文_個別"],
      [87, "サブ紹介文2"],
    ] as Array<[number, string]>) {
      // サブ紹介文_個別は空白だけのセルも「入力あり」として持つ(Yahoo・Amazon のマクロは空白だけでも入力ありと判定する。
      // futureshop は空白だけなら入力なしとする: fsCfComments.ts。業務確認 No.6)
      const cell = row[idx];
      const body = s(cell) ?? (label === "サブ紹介文_個別" && typeof cell === "string" && cell !== "" ? cell : null);
      if (body) descriptions.push({ label, body });
    }

    const amazonPrice = numInt(row[47]);

    products.push({
      ledgerRows: [{ sheet: CF_SHEET, rowNo: ri + 1, skuCode: code, listed: s(row[0]) === "○", cells: ledgerCells(row) }],
      sheetRow: products.length + 1,
      productCode: code,
      category: "CEILING_FAN",
      productKind: setComponents.length > 0 ? "SET" : "SINGLE",
      makerCode,
      seriesCode: s(row[12]),
      genreCode: s(row[13]),
      seqNo: numInt(row[14]),
      name,
      modelNumber: s(row[21]),
      combinationModel: s(row[20]),
      janCode: s(row[37]),
      status: cfStatus(row),
      statusNote: s(row[2]),
      ...cfRow.product,
      successorModel: s(row[3]),
      cost: numInt(row[43]),
      costInTax: numInt(row[44]),
      listPriceExTax: numInt(row[39]),
      listPriceInTax: numInt(row[40]),
      sellingPriceExTax: numInt(row[45]),
      // 価格の決め方・率・加工費・Amazon の決め方を、AO・AR・AT・AV の式から読み取る(lib/priceCalc.ts)
      ...parseCfPriceFormulas({ ao: formulaAt(ri, 40), ar: formulaAt(ri, 43), at: formulaAt(ri, 45), av: formulaAt(ri, 47) }),
      // 定価(税別)に小数がある商品は、DB では整数になり計算すると変わるため手入力にする
      ...(typeof row[39] === "number" && !Number.isInteger(row[39]) && { priceMode: "MANUAL" }),
      priceAddon: cfPriceAddon(formulaAt(ri, 45)), // 販売価格の加算額(AT 列の式から。定価(税込)を手で入れた商品でも読む)
      sellingPrice: numInt(row[46]),
      totalPrice: numInt(row[46]),
      priceControlled: flag(row[38]),
      taxType: s(row[49]) === "税込" ? "TAX_INCLUDED" : "TAX_EXCLUDED",
      pointRate: numFloat(row[50]),
      supplier: s(row[42]),
      shippingEstimate: numInt(row[51]),
      height2Mm: numInt(row[34]),
      warranty: s(row[80]),
      countryOfOrigin: s(row[82]),
      goodDesignYear: numInt(row[83]),
      bodyColor: s(row[67]),
      comment: s(row[84]),
      descriptions: descriptions.length > 0 ? descriptions : null,
      videoHtmls:
        s(row[116]) || s(row[117]) || s(row[118])
          ? { fs: s(row[116]), yahoo: s(row[117]), rakuten: s(row[118]) }
          : null,
      isNew: s(row[88]) === "Y",
      isRecommended: flag(row[89]),
      isSameDayShipping: (s(row[2]) ?? "").includes("即日"),
      flags: s(row[90]) ? { misc: s(row[90]) } : null,
      sortNo: numInt(row[91]),
      shippingLeadTime: s(row[98]),
      fsShippingPattern: s(row[97]),
      relatedProducts: s(row[92]),
      exampleUrl: s(row[143]),
      memo: s(row[5]), // 作業メモ欄(F列)
      note: s(row[103]), // 備考(CZ列)
      // 出力では使っていない台帳の項目
      denaPrice: numInt(row[48]), // AW 販売価格3 DeNA
      singleFlag: s(row[146]), // EQ 単品フラグ
      seriesName: s(row[148]), // ES シリーズ
      channelPrices: amazonPrice ? [{ channelCode: "amazon", price: amazonPrice }] : [],
      fanAttrs: {
        motorType: s(row[55]),
        bladeCount: numInt(row[56]),
        windSpeed: numFloat(row[57]),
        windVolume: numFloat(row[58]),
        rotationSpeed: numInt(row[59]),
        windLevels: numInt(row[60]),
        powerConsumptionW: numFloat(row[54]),
        extensionPipe: s(row[61]),
        pipeVariation: s(row[62]),
        mountType: s(row[10]),
        heightToBladeMm: numInt(row[35]),
        lightCount: numInt(row[63]),
        lightKind: s(row[64]),
        lightColor: s(row[65]),
        bladeColor1: s(row[68]),
        bladeColor2: s(row[69]),
        colorCategory: s(row[66]),
        rhythmMode: flag(row[70]),
        dimming: s(row[71]),
        remoteIncluded: flag(row[72]),
        batteryType: s(row[73]),
        batteryCount: numInt(row[74]),
        brightnessLm: numInt(row[76]),
        wattEquivalent: s(row[75]),
        ...cfRow.fanAttrs,
        angledCeiling: s(row[79]),
        fanGrade: s(row[104]),
        installVideoType: s(row[104]),
        installNotes: {
          rosette: s(row[105]),
          partialElectric: s(row[106]),
          rosette2: s(row[107]),
          boltFixing: s(row[108]),
          other: s(row[109]),
          ductRail: s(row[110]), // ダクトレール取り付け(実シートで追加された列)
          note: s(row[111]),
        },
      },
      images,
      variations,
      setComponents,
    });
  }

  return { bookType: "CF", products, makers: [...makers.values()], amazonAsins };
}

// ---------- エントリポイント（シート名でブック種別を自動判定） ----------

// 取込で読むシート。ブックには50以上のシートがあるため、これ以外は解析しない(メモリ節約。抽出結果は全シート解析時と同一を確認済み)
const IMPORT_SHEETS = [
  PL_SHEET,
  PL_OTHER_SHEET,
  CF_SHEET,
  "Amazon(IV-ASIN)",
  "Amazon(SD-ASIN)",
];

export function extractWorkbook(buffer: Buffer): ExtractResult {
  const wb = XLSX.read(buffer, { type: "buffer", cellDates: true, cellFormula: true, sheets: IMPORT_SHEETS }); // 式は価格の率・加算額の読み取りに使う
  if (wb.SheetNames.includes(CF_SHEET)) return extractCf(wb);
  if (wb.SheetNames.includes(PL_SHEET)) return extractPl(wb);
  throw new Error(
    `対応するシートが見つかりません（「${CF_SHEET}」または「${PL_SHEET}」が必要です）`
  );
}
