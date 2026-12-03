// 現行2ブック（ペンダントライト一覧.xlsm / シーリングファン一覧.xlsb）の解析
// tools/import/extract.py と同じマッピングの TypeScript 移植（Web画面からのインポート用）
import * as XLSX from "xlsx";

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
};

// ---------- ユーティリティ（extract.py と同等） ----------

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
const PL_HEADER_ANCHORS: Record<string, HeaderAnchor[]> = {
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
const CF_HEADER_ANCHORS: HeaderAnchor[] = [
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

// HTML出力(PL: futureshopSPEC.bas / CF: original_JPG.bas・spec.bas)用に生セルを保持する列(VBAの列番号=1始まり)
// HTMLはセル値をそのまま連結するため、数値/文字列の型と前後の空白を保ったまま持つ
const PL_SPEC_COLS = [
  1, 4, 5, 7, 16, 17, 21, 23, 24, 25, 28, 51, 52, 53, 54, 55, 56, 57, 58, 60, 61, 63, 64,
  71, 72, 73, 74, 75, 76, 77, 78, 79, 83, 93, 94, 100, 132, 133,
];
const CF_SPEC_COLS = [
  1, 17, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 40, 41,
  56, 57, 58, 59, 60, 61, 62, 64, 65, 67, 68, 69, 70, 71, 72, 73, 77, 78, 79, 80, 87, 113, 143,
];
function specCells(row: Row, cols: number[]): Record<string, string | number | boolean | null> {
  const o: Record<string, string | number | boolean | null> = {};
  for (const c of cols) {
    const v = cellRaw(row[c - 1]);
    if (v != null && v !== "") o[c] = v;
  }
  return o;
}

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
  const groups = new Map<string, { parent: Row | null; children: Row[]; sheet: string }>();

  // データ行の直後にID(メーカー記号+通番)だけ数式で埋まったテンプレート行が続く箇所がある。
  // 現行VBAの関連商品(独自コメント(8))はこの行も範囲判定に含むため、直前の商品にそのID値を記録して再現する
  const templateFollows = new Map<string, string>();
  const sheets = [PL_SHEET, ...(wb.SheetNames.includes(PL_OTHER_SHEET) ? [PL_OTHER_SHEET] : [])];
  // シートごとのA1セル(Variationモード/Optionモード)。FS商品CSVの在庫管理・現在在庫数が切り替わる
  const sheetModes = new Map<string, string | null>();
  // 行のシート上の位置(HTML出力: 商品グループ内の行をシート順に並べる)
  const rowPos = new Map<Row, number>();
  for (const sheetName of sheets) {
    const rows = sheetRows(wb, sheetName);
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
        g = { parent: null, children: [], sheet: sheetName };
        groups.set(parentCode, g);
      }
      const kind = s(row[15]); // 単品 / 親バリエーション / 子バリエーション
      if ((kind === "単品" || kind === "親バリエーション") && g.parent === null) {
        g.parent = row;
      } else {
        g.children.push(row);
      }
    }
  }

  const products: ProductJson[] = [];
  for (const [parentCode, g] of groups) {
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
      extra: {
        ledgerDateTexts: ledgerDates.texts, // 作業日等の列で日付にならなかった原文(★・△・文字付きの日付)
        yahooRakutenPublished: s(p[136]),
        catalog: s(p[148]),
        shopserveModel: s(p[134]),
        autoKeywords: s(p[129]),
        manualKeywords: s(p[130]),
        attachableCount: numInt(p[157]),
        plTemplateRelKey: templateFollows.get(parentCode),
        itemType: s(p[6]), // 商品種別(PL/CL/CF/LR/AC/OP)。FS商品名の「製○○」の語尾に使う
        sheet: g.sheet === PL_OTHER_SHEET ? "other" : undefined, // その他別管理一覧FSの商品
        sheetMode: sheetModes.get(g.sheet), // シートのA1セル(Variationモード/Optionモード)
        opCategory: s(p[132]), // その他管理用カテゴリ1(その他シートのFS画像ALT・タグ表示に使う。例: オプション部品)
        // 幅/奥行/高さ/全高min/maxの生値(小数あり。widthMm等はIntで丸まるためFS独自コメント(6)の表記に使う)
        sizeText: { width: s(p[50]), depth: s(p[51]), height: s(p[52]), totalMin: s(p[54]), totalMax: s(p[55]) },
        // SPEC HTML(★FS_SPEC)用: 商品グループの各行の生セル(シート順)。キーはVBAの列番号
        specRows: [...allRows]
          .sort((a, b) => (rowPos.get(a) ?? 0) - (rowPos.get(b) ?? 0))
          .map((r) => specCells(r, PL_SPEC_COLS)),
        // Yahoo画像(ChangeImageFileName_yahooPL)用: 行(SKU)ごとの画像列 M01〜F06(VBA列100〜125)。
        // 電球違いの行でメイン画像・機能説明画像が異なる商品があるため、商品の画像(親行)とは別に持つ
        plRowImages: Object.fromEntries(
          allRows
            .filter((r) => s(r[18]))
            .map((r) => [s(r[18]), Array.from({ length: 26 }, (_, i) => s(r[99 + i]) ?? "")])
        ),
      },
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

function cfStatus(row: Row): string {
  const st = s(row[2]) ?? ""; // 入荷予定(生産ステータス)
  const ident = numInt(row[9]); // 1:予約 2:セール 3:入荷予定
  if (st.includes("生産終了") || st.includes("販売終了") || st.includes("廃番")) {
    return "DISCONTINUED";
  }
  if (ident === 1) return "RESERVE";
  if (ident === 3 || (st.includes("入荷") && !st.includes("即日"))) return "BACKORDER";
  return "ACTIVE";
}

export function extractCf(wb: XLSX.WorkBook): ExtractResult {
  const rows = sheetRows(wb, CF_SHEET);
  checkHeaders(rows, CF_SHEET, 0, CF_HEADER_ANCHORS);
  const makers = new Map<string, MakerJson>();
  const products: ProductJson[] = [];

  // Amazon ASIN一覧(Amazon作成用.bas の DataUproadCheck / DataUproadCheckSD が A列=出品者SKU の完全一致で参照。
  // 同じSKUが複数あれば最後の行。重複は CheckAsinOverlapIV/SD で停止)。I:商品IDタイプ N:商品ID P:フルフィルメント・チャンネル
  type AsinEntry = { id: string | number | boolean | null; type: string | number | boolean | null; ch: string | number | boolean | null; dup?: true };
  const readAsinSheet = (name: string): Map<string, AsinEntry> => {
    const m = new Map<string, AsinEntry>();
    if (!wb.SheetNames.includes(name)) return m;
    const arows = sheetRows(wb, name);
    for (let ri = 1; ri < arows.length; ri++) {
      const r = arows[ri] ?? [];
      if (r[0] == null || r[0] === "") continue;
      const key = String(cellRaw(r[0]));
      const prev = m.get(key);
      m.set(key, { id: cellRaw(r[13]), type: cellRaw(r[8]), ch: cellRaw(r[15]), ...(prev ? { dup: true as const } : {}) });
    }
    return m;
  };
  const amazonAsinIv = readAsinSheet("Amazon(IV-ASIN)");
  const amazonAsinSd = readAsinSheet("Amazon(SD-ASIN)");
  const amazonAsinOf = (code: string) => {
    const pick = (m: Map<string, AsinEntry>, prefix: string) => {
      const o: Record<string, AsinEntry> = {};
      for (const sfx of ["", "v0", "v1", "v2", "v3"]) {
        const e = m.get(`${prefix}${code}${sfx}`);
        if (e) o[`${prefix}${code}${sfx}`] = e;
      }
      return o;
    };
    return { iv: pick(amazonAsinIv, ""), sd: pick(amazonAsinSd, "SD-") };
  };

  for (let ri = 1; ri < rows.length; ri++) {
    const row: Row = [...(rows[ri] ?? [])];
    row.length = Math.max(row.length, 170);

    const code = s(row[15]); // ID商品管理
    const name = s(row[18]) ?? s(row[19]);
    if (!code || !name || !/^[A-Z]{2,4}\d+/.test(code)) continue;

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
        listed,
      });
    }

    const descriptions: Array<{ label: string; body: string }> = [];
    for (const [idx, label] of [
      [85, "サブ紹介文_個別"],
      [87, "サブ紹介文2"],
    ] as Array<[number, string]>) {
      const body = s(row[idx]);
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
      summary: s(row[18]) ? s(row[19]) : null,
      modelNumber: s(row[21]),
      combinationModel: s(row[20]),
      janCode: s(row[37]),
      status: cfStatus(row),
      statusNote: s(row[2]),
      successorModel: s(row[3]),
      cost: numInt(row[43]),
      costInTax: numInt(row[44]),
      listPriceExTax: numInt(row[39]),
      listPriceInTax: numInt(row[40]),
      sellingPriceExTax: numInt(row[45]),
      sellingPrice: numInt(row[46]),
      totalPrice: numInt(row[46]),
      priceControlled: flag(row[38]),
      taxType: s(row[49]) === "税込" ? "TAX_INCLUDED" : "TAX_EXCLUDED",
      pointRate: numFloat(row[50]),
      supplier: s(row[42]),
      shippingEstimate: numInt(row[51]),
      widthMm: numInt(row[32]),
      heightMm: numInt(row[33]),
      height2Mm: numInt(row[34]),
      weightKg: numFloat(row[36]),
      warranty: s(row[80]),
      moneyBackDays: flag(row[81]) ? 90 : null,
      countryOfOrigin: s(row[82]),
      goodDesignYear: numInt(row[83]),
      bodyColor: s(row[67]),
      comment: s(row[84]),
      detail: s(row[86]),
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
      extra: {
        priority: s(row[1]),
        amazonDeleteFlag: s(row[4]),
        denaPrice: numInt(row[48]),
        yahooListPriceUrl: s(row[144]),
        series: s(row[148]),
        singleFlag: s(row[146]),
        cfVariationModels: [s(row[29]), s(row[30]), s(row[31])], // 型番_バリエーション1〜3の生セル(型番連結用)
        identNo: numInt(row[9]), // 識別番号(1:予約 2:セール 3:入荷予定)
        arrivalText: s(row[6]), // 入荷待ち文言(納期バナー用)
        listPriceRaw: s(row[40]), // 定価セル生値("o"=オープン価格判定用)
        moneyBack90: s(row[81]), // 90日返金保証("なし"でバナー表示)
        makerCellName: s(row[16]), // メーカー名セル(EEメーカーの表記用)
        windVolumeRaw: s(row[58]), // 風量セル生値("large1"=大風量判定用)
        nameId: s(row[17]), // 商品名ID(FS商品名の【】内。空なら商品コード)
        janRaw: rawS(row[37]), // JANコードセル生値(FSは先頭13文字を全角化。先頭スペースも保持)
        productNameRaw: rawS(row[19]), // 商品名セル生値(FS商品名に使用)
        // 幅・高さ・重量の生数値(小数誤差込み。FS商品名などの判定に使う。futureshop の重量の判定は cfWeightForJudge で誤差を除く)
        widthRaw: numFloat(row[32]),
        heightRaw: numFloat(row[33]),
        weightRaw: numFloat(row[36]),
        // 独自コメント(4)(12)〜(14)用の生セル(fsCfComments.ts)。数値型/文字列型の区別(VBAのVarType判定)も保持
        // 実シートは111列目に「ダクトレール取り付け」が挿入され、以降が Common.bas の INPUT_COL より1列右にずれている
        cfImageCells: Array.from({ length: 24 }, (_, i) => rawS(row[112 + i])), // 画像データM1〜E1(列順そのまま)
        ductRailRaw: s(row[110]), // ダクトレール取り付け(取付6相当)
        exampleUrlRaw: s(row[143]), // 事例写真リンクURL
        subIntro1Raw: rawS(row[86]), // サブ紹介文1(末尾改行込み)
        subIndividualCell: typeof row[85] === "string" && row[85] !== "" ? row[85] : null, // サブ紹介文_個別(空白のみのセルも保持。Yahoo・Amazon は「入力あり」扱い、futureshop は入力なし)
        windSpeedCell: typeof row[57] === "number" || typeof row[57] === "string" ? row[57] : null, // 風速
        windVolumeCell: typeof row[58] === "number" || typeof row[58] === "string" ? row[58] : null, // 風量
        pipeLengthCell: typeof row[61] === "number" || typeof row[61] === "string" ? row[61] : null, // 延長パイプ
        rhythmRaw: s(row[70]), // リズム("あり")
        remoteRaw: s(row[72]), // リモコン有無(あり/1ch/2ch/3ch/プルSW)
        wattRaw: numFloat(row[75]), // 明るさW相当
        lumenRaw: numFloat(row[76]), // ルーメン
        tatamiToRaw: numFloat(row[78]), // 照度n畳まで(4.5/5.9 等の小数あり)
        angledRaw: typeof row[79] === "number" || typeof row[79] === "string" ? row[79] : null, // 斜め取り付け可否
        variationAxisRaw: s(row[93]), // バリエーション1項目名
        variationOptsRaw: [s(row[94]), s(row[95]), s(row[96])], // バリエーション1選択肢1〜3
        variationImageRaw: s(row[102]), // バリエーション画像データ(電球色選択ブロック)
        // FS商品画像ALT用: 画像データM1・M2の生セル。実シートは111列目に「ダクトレール取り付け」が挿入されており、
        // M1/M2 は113/114列目(Common.bas の INPUT_COL画像データM1=112 より1列右)。ヘッダー名で確認済み
        fsMainImageCells: [rawS(row[112]), rawS(row[113])],
        // 製品画像HTML・SPEC HTML(original_JPG.bas / spec.bas)用の生セル。キーは実シートの列番号(最新ブックの Common.bas)
        specCells: specCells(row, CF_SPEC_COLS),
        // Amazon出品ファイル(Amazon作成用.bas)用の生セル。型(数値/文字列)を保持(VBAの空セル=0扱い・文字列比較の再現用)
        amazonCells: {
          registerFlag: cellRaw(row[0]), // 商品登録フラグ
          reserveStart: cellRaw(row[7]), // 予約・セール開始(入荷予定日)
          reserveEnd: cellRaw(row[8]), // 予約・セール終了
          width: cellRaw(row[32]), // 幅
          height: cellRaw(row[33]), // 高さ
          height2: cellRaw(row[34]), // 高さ2
          weight: cellRaw(row[36]), // 重量
          priceControl: cellRaw(row[38]), // 価格統制
          cost: cellRaw(row[44]), // 仕入値
          amazonPrice: cellRaw(row[47]), // 販売価格2(Amazon価格)
          normalLeadTime: cellRaw(row[98]), // 通常納期
          variationLead: [cellRaw(row[99]), cellRaw(row[100]), cellRaw(row[101])], // バリエーション1追加納期1〜3
          install: [cellRaw(row[105]), cellRaw(row[106]), cellRaw(row[107]), cellRaw(row[108]), cellRaw(row[109])], // 取付1〜5
          amazonMainImage: cellRaw(row[141]), // Amazonメイン画像用(挿入列より右のため INPUT_COL=141 の1列右)
        },
        amazonAsin: amazonAsinOf(code), // Amazon(IV-ASIN)/(SD-ASIN)シートの一致行(SKU・v0〜v3。SDは「SD-」付き)
      },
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
        tatamiFrom: numInt(row[77]),
        tatamiTo: numInt(row[78]),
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

  return { bookType: "CF", products, makers: [...makers.values()] };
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
  const wb = XLSX.read(buffer, { type: "buffer", cellDates: true, sheets: IMPORT_SHEETS });
  if (wb.SheetNames.includes(CF_SHEET)) return extractCf(wb);
  if (wb.SheetNames.includes(PL_SHEET)) return extractPl(wb);
  throw new Error(
    `対応するシートが見つかりません（「${CF_SHEET}」または「${PL_SHEET}」が必要です）`
  );
}
