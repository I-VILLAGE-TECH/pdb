// 商品の入力項目の定義(新規登録・詳細の編集・バリエーション(台帳の行)の編集で共通)。
// key は API の項目名。「tags.style1」のように . を含むものは JSON の項目(タグ・取付の注意書き・動画HTML)の中の値。
// ［AY］などは台帳の列(ペンダントライト一覧 / シーリングファンデータ)
import { CHANNEL_PRICE_MODE_OPTIONS, PRICE_MODE_OPTIONS } from "./priceAuto";

export type Field = {
  key: string;
  label: string;
  type?: "text" | "number" | "date" | "checkbox" | "textarea" | "select";
  options?: Array<[string, string]>; // select の [値, 表示]
  master?: string; // 入力候補のマスタ種別
  placeholder?: string;
  book?: "PL" | "CF"; // その種別の商品だけ出す
};
export type Section = { title: string; fields: Field[] };
export type FormState = Record<string, string | boolean>;

// ---------------- 商品 ----------------

export const PRODUCT_SECTIONS: Section[] = [
  {
    title: "基本情報",
    fields: [
      { key: "summary", label: "商品概要" },
      { key: "modelNumber", label: "本体型番" },
      { key: "displayModelNumber", label: "掲載用型番", book: "PL" },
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
      // 価格の自動計算(CF は商品ごと。PL は台帳の行ごとに入れる)。率は手打ち
      // 入れる項目(価格の決め方・定価・率・加算額)→ 計算する価格の順
      { key: "priceMode", label: "価格の決め方", type: "select", options: PRICE_MODE_OPTIONS, book: "CF" },
      { key: "listPriceExTax", label: "定価(税抜)", type: "number" },
      { key: "isOpenPrice", label: "オープン価格", type: "checkbox" },
      { key: "costRate", label: "仕入率（定価に掛ける。空なら仕入値は手入力）", type: "number", book: "CF" },
      { key: "sellingRate", label: "販売率（値引き販売）", type: "number", book: "CF" },
      { key: "priceAddon", label: "販売価格の加算額", type: "number", book: "CF" },
      { key: "processingFee", label: "加工費（率を掛けずに足す額）", type: "number", book: "CF" },
      { key: "channelPriceMode", label: "Amazon・DeNA の価格", type: "select", options: CHANNEL_PRICE_MODE_OPTIONS, book: "CF" },
      { key: "listPriceInTax", label: "定価(税込)", type: "number" },
      { key: "cost", label: "仕入値(税抜)", type: "number" },
      { key: "costInTax", label: "仕入値(税込)", type: "number" },
      { key: "sellingPriceExTax", label: "販売価格(税抜)", type: "number" },
      { key: "sellingPrice", label: "販売価格(税込)", type: "number" },
      { key: "totalPrice", label: "合計販売価格(税込)", type: "number" },
      { key: "priceControlled", label: "価格統制", type: "checkbox" },
      { key: "pointRate", label: "ポイント", type: "number" },
      { key: "supplier", label: "仕入先", master: "supplier" },
      { key: "shippingEstimate", label: "送料目安", type: "number" },
      { key: "denaPrice", label: "販売価格3 DeNA［AW］", type: "number", book: "CF" },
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
      { key: "colorCategory", label: "カテゴリ（カラー）（PL）", master: "color_category" },
    ],
  },
  {
    title: "文章",
    fields: [
      { key: "comment", label: "商品コメント（メイン紹介文）", type: "textarea" },
      { key: "detail", label: "機能詳細（サブ紹介文）", type: "textarea" },
      { key: "descriptions.サブ紹介文_個別", label: "サブ紹介文_個別［CH］", type: "textarea", book: "CF" },
      { key: "descriptions.サブ紹介文2", label: "サブ紹介文2［CJ］", type: "textarea", book: "CF" },
      { key: "videoHtmls.fs", label: "FS用動画HTML［DM］", type: "textarea", book: "CF" },
      { key: "videoHtmls.yahoo", label: "Yahoo用動画HTML［DN］", type: "textarea", book: "CF" },
      { key: "videoHtmls.rakuten", label: "楽天用動画HTML［DO］", type: "textarea", book: "CF" },
    ],
  },
  {
    title: "台帳の登録・表示",
    fields: [
      { key: "registerFlag", label: "商品登録フラグ［A］（○=登録 △■●=HTMLのみ）", book: "CF" },
      { key: "priority", label: "優先度［B］", book: "CF" },
      { key: "amazonDeleteFlag", label: "Amazon削除フラグ［E］（○=削除で更新 ×=出品しない）", book: "CF" },
      { key: "arrivalText", label: "入荷待ち文言［G］", book: "CF" },
      { key: "reserveStartAt", label: "予約・セール開始／入荷日［H］", type: "date", book: "CF" },
      { key: "reserveEndAt", label: "予約・セール終了［I］", type: "date", book: "CF" },
      {
        key: "identNo",
        label: "識別番号［J］",
        type: "select",
        options: [["", "なし"], ["1", "1 予約"], ["2", "2 セール"], ["3", "3 入荷予定"]],
        book: "CF",
      },
      { key: "makerDisplayName", label: "メーカー名セル［Q］", book: "CF" },
      { key: "nameId", label: "商品名ID［R］（FS商品名の【】内）", book: "CF" },
      { key: "yahooListPriceUrl", label: "Yahoo定価URL［EO］", book: "CF" },
      { key: "otherSheet", label: "その他別管理一覧FS の商品", type: "checkbox", book: "PL" },
      { key: "optionMode", label: "Optionモードのシート", type: "checkbox", book: "PL" },
      { key: "templateRelKey", label: "直後のテンプレート行のID（関連商品の範囲）", book: "PL" },
      { key: "sheetRow", label: "並び順（台帳の行の位置）", type: "number" },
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
      { key: "flags.misc", label: "フラグ［CM］", book: "CF" },
      { key: "memo", label: "メモ", type: "textarea" },
      { key: "note", label: "手書き欄・備考", type: "textarea" },
    ],
  },
  {
    title: "台帳の作業管理",
    fields: [
      { key: "inputBy", label: "入力者" },
      { key: "workDate", label: "作業日", type: "date" },
      { key: "workDateText", label: "作業日（日付にならない文字）" },
      { key: "newRegDate", label: "新規登録日", type: "date" },
      { key: "newRegDateText", label: "新規登録日（日付にならない文字）" },
      { key: "publishedDate", label: "公開日", type: "date" },
      { key: "publishedDateText", label: "公開日（日付にならない文字）" },
      { key: "eolDate", label: "生産終了", type: "date" },
      { key: "eolDateText", label: "生産終了（日付にならない文字）" },
    ],
  },
  {
    title: "台帳のその他の項目（出力には使わない）",
    fields: [
      { key: "internalKeywordsAuto", label: "自動生成内部キーワード［DZ］", type: "textarea", book: "PL" },
      { key: "internalKeywordsManual", label: "手動入力内部キーワード［EA］", type: "textarea", book: "PL" },
      { key: "shopserveModel", label: "ショップサーブ型番［EE］", book: "PL" },
      { key: "yahooRakutenPublished", label: "Yahoo・楽天の掲載［EG］", book: "PL" },
      { key: "catalog", label: "カタログ［ES］", book: "PL" },
      { key: "singleFlag", label: "単品フラグ［EQ］", book: "CF" },
      { key: "seriesName", label: "シリーズ［ES］", book: "CF" },
    ],
  },
];

export const LIGHTING_FIELDS: Field[] = [
  { key: "installationType", label: "取付タイプ", master: "installation_type" },
  { key: "installationCode", label: "取付方法（E/D/W）" },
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
  { key: "installImage", label: "取付画像名［CB］" },
  { key: "tags.style1", label: "タグ スタイル1［CF］" },
  { key: "tags.style2", label: "タグ スタイル2［CG］" },
  { key: "tags.color", label: "タグ カラー［CH］" },
  { key: "tags.type", label: "タグ タイプ［CI］" },
  { key: "tags.material1", label: "タグ 素材1［CJ］" },
  { key: "tags.material2", label: "タグ 素材2［CK］" },
  { key: "tags.shape", label: "タグ 形［CL］" },
];

export const FAN_FIELDS: Field[] = [
  { key: "motorType", label: "モーター(AC/DC)", master: "motor_type" },
  { key: "bladeCount", label: "羽根枚数", type: "number" },
  { key: "windSpeed", label: "風速(m/sec)", type: "number" },
  { key: "windVolume", label: "風量(m3/min)", type: "number" },
  { key: "windVolumeLabel", label: "風量の文字［BG］（large1 等。数値より優先）" },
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
  { key: "remoteType", label: "リモコンの種類［BU］（あり/1ch/2ch/3ch/プルSW/壁/-）" },
  { key: "batteryType", label: "電池の種類" },
  { key: "batteryCount", label: "付属電池数", type: "number" },
  { key: "brightnessLm", label: "照度(lm)", type: "number" },
  { key: "wattEquivalent", label: "明るさW相当" },
  { key: "tatamiFrom", label: "畳数(から)", type: "number" },
  { key: "tatamiTo", label: "畳数(まで)", type: "number" },
  { key: "angledCeiling", label: "斜め取り付け可否" },
  { key: "fanGrade", label: "グレード" },
  { key: "installVideoType", label: "取付動画の種類［DA］" },
  { key: "installNotes.rosette", label: "取付の注意 ローゼット［DB］" },
  { key: "installNotes.partialElectric", label: "取付の注意 一部電気工事［DC］" },
  { key: "installNotes.rosette2", label: "取付の注意 ローゼット2［DD］" },
  { key: "installNotes.boltFixing", label: "取付の注意 ボルト固定［DE］" },
  { key: "installNotes.other", label: "取付の注意 その他［DF］" },
  { key: "installNotes.ductRail", label: "ダクトレール取り付け［DG］" },
  { key: "installNotes.note", label: "取付の注意 備考［DH］" },
];

// ---------------- バリエーション(台帳の行) ----------------

const ROW_KIND_OPTIONS: Array<[string, string]> = [
  ["", "未入力"],
  ["単品", "単品"],
  ["親バリエーション", "親バリエーション"],
  ["子バリエーション", "子バリエーション"],
];

/** PL の台帳の行(ペンダントライト一覧の1行)。親の行の値から商品の値が作られる */
export const PL_ROW_SECTIONS: Section[] = [
  {
    title: "行",
    fields: [
      { key: "listed", label: "登録フラグ○［A］", type: "checkbox" },
      { key: "backorder", label: "入荷待ち○［D］", type: "checkbox" },
      { key: "eosFlag", label: "販売終了○［E］", type: "checkbox" },
      { key: "arrivalText", label: "入荷待ち文言［F］" },
      { key: "itemType", label: "商品種別［G］（PL/CL/OP…）" },
      { key: "installEdw", label: "取付方法 E/D/W［M］" },
      { key: "rowInstallType", label: "取付タイプ［O］", master: "installation_type" },
      { key: "rowKind", label: "製品識別［P］", type: "select", options: ROW_KIND_OPTIONS },
      { key: "skuCode", label: "fazoo管理型番(ユニーク)［S］" },
      { key: "sortNo", label: "並び順［T］", type: "number" },
      { key: "mainGroup", label: "メイングループ［W］" },
      { key: "rowDisplayModel", label: "掲載用型番［X］" },
      { key: "modelNumber", label: "メーカー型番［Y］" },
      { key: "relKey", label: "メーカーID+通番（関連商品の範囲）［H+J］" },
    ],
  },
  {
    title: "価格・寸法",
    fields: [
      // 入れる項目(価格の決め方・定価・率・加算額・電球とオプションの値段)→ 計算する価格の順
      { key: "priceMode", label: "価格の決め方", type: "select", options: PRICE_MODE_OPTIONS },
      { key: "listPriceExTax", label: "定価(税抜)［AB］", type: "number" },
      { key: "isOpenPrice", label: "オープン価格（AC が O）", type: "checkbox" },
      { key: "costRate", label: "仕入率（空なら仕入値は手入力）", type: "number" },
      { key: "sellingRate", label: "販売率（値引き販売）", type: "number" },
      { key: "priceAddon", label: "加算額（値引き販売）", type: "number" },
      { key: "bulbPrice", label: "組み合わせ電球1つの値段［AI］（×メイン電球数）", type: "number" },
      { key: "option1Price", label: "組み合わせ製品(1)の値段［AO］", type: "number" },
      { key: "option2Price", label: "組み合わせ製品(2)の値段［AU］", type: "number" },
      { key: "listPriceInTax", label: "定価(税込)［AC］", type: "number" },
      { key: "cost", label: "仕入値(税抜)［AA］", type: "number" },
      { key: "sellingPrice", label: "販売価格(税込)［AD］", type: "number" },
      { key: "price", label: "合計販売価格［AW］", type: "number" },
      { key: "widthMm", label: "幅(mm)［AY］", type: "number" },
      { key: "depthMm", label: "奥行(mm)［AZ］", type: "number" },
      { key: "heightMm", label: "高さ(mm)［BA］", type: "number" },
      { key: "weightKg", label: "重量(kg)［BB］", type: "number" },
      { key: "totalHeightMinMm", label: "全高最低(mm)［BC］", type: "number" },
      { key: "totalHeightMaxMm", label: "全高最高(mm)［BD］", type: "number" },
      { key: "cordLengthMm", label: "コード長［BE］", type: "number" },
      { key: "inclinedCeiling", label: "傾斜天井［BF］", type: "number" },
    ],
  },
  {
    title: "電球",
    fields: [
      { key: "bulbReplacement", label: "電球交換［BH］" },
      { key: "mainBulbCount", label: "メイン電球数［BI］", type: "number" },
      { key: "bulbBase", label: "口金［BK］", master: "bulb_base" },
      { key: "raValue", label: "Ra［BL］", type: "number" },
      { key: "initialBulbType", label: "付属電球［BS］" },
      { key: "brightnessLm", label: "ルーメン［BT］", type: "number" },
      { key: "colorTempLow", label: "色温度(下限)［BU］", type: "number" },
      { key: "colorTempHigh", label: "色温度(上限)［BV］", type: "number" },
      { key: "bulbKind2", label: "電球種類2［BW］" },
      { key: "bulbType", label: "電球の種類［BX］" },
      { key: "bulbColor", label: "電球色［BY］", master: "bulb_color" },
      { key: "dimming", label: "調光方法［BZ］" },
      { key: "stepSwitching", label: "段調光［CA］" },
      { key: "axisName", label: "バリエーションの軸名" },
      { key: "optionValue", label: "バリエーションの選択肢［EY］" },
    ],
  },
  {
    title: "表示・文章",
    fields: [
      { key: "rowName", label: "イメージ名［CE］" },
      { key: "colorCategory", label: "カテゴリ(カラー)［CH］", master: "color_category" },
      { key: "shape", label: "カテゴリ(形)［CL］" },
      { key: "janCode", label: "JANコード［CN］" },
      { key: "warrantyFlag", label: "延長保証［DY］" },
      { key: "opCategory", label: "その他管理用カテゴリ1［EC］" },
      { key: "comment", label: "商品コメント［CO］", type: "textarea" },
      { key: "detail", label: "機能詳細(結合)［CP］", type: "textarea" },
      { key: "functionDetail1", label: "機能詳細1［CQ］", type: "textarea" },
      { key: "functionDetail2", label: "機能詳細2［CR］", type: "textarea" },
      { key: "functionDetail3", label: "機能詳細3［CS］", type: "textarea" },
      { key: "functionDetail4", label: "機能詳細4［CT］", type: "textarea" },
      { key: "functionDetail5", label: "機能詳細5［CU］", type: "textarea" },
    ],
  },
  {
    title: "在庫",
    fields: [
      { key: "stockQty", label: "在庫数", type: "number" },
      // 親の行(代表)は画面では変えない。チェック欄にすると、新規の行や送り直しで外れて商品の値が作られなくなる
    ],
  },
];

/** PL の行ごとの画像の枠(M01〜M02・I01〜I15・S01〜S03・F01〜F06。台帳 CV〜DQ) */
export const PL_ROW_IMAGE_SLOTS: Array<{ imageType: "MAIN" | "IMAGE" | "SIZE" | "FUNCTION"; prefix: string; count: number }> = [
  { imageType: "MAIN", prefix: "M", count: 2 },
  { imageType: "IMAGE", prefix: "I", count: 15 },
  { imageType: "SIZE", prefix: "S", count: 3 },
  { imageType: "FUNCTION", prefix: "F", count: 6 },
];

/** CF のバリエーション(台帳の型番_バリエーション1〜3・選択肢・追加納期) */
export const CF_VARIATION_FIELDS: Field[] = [
  { key: "axisName", label: "バリエーションの軸名［CP］" },
  { key: "optionValue", label: "選択肢［CQ〜CS］" },
  { key: "modelNumber", label: "型番［AD〜AF］" },
  { key: "additionalLeadTime", label: "追加納期［CV〜CX］" },
  { key: "imageName", label: "バリエーション画像［CY］（1つ目）" },
  { key: "janCode", label: "JANコード" },
  { key: "price", label: "価格（税込）", type: "number" },
  { key: "stockQty", label: "在庫数", type: "number" },
  { key: "listed", label: "登録", type: "checkbox" },
  { key: "isRepresentative", label: "代表バリエーション", type: "checkbox" },
];

// ---------------- 値の変換 ----------------

export const fieldsOf = (sections: Section[], book: "PL" | "CF") =>
  sections.flatMap((s) => s.fields).filter((f) => !f.book || f.book === book);

function getPath(src: Record<string, unknown> | null | undefined, key: string): unknown {
  if (!src) return undefined;
  const [head, ...rest] = key.split(".");
  if (rest.length === 0) return src[head];
  const inner = src[head];
  if (head === "descriptions") {
    // 説明文は [{label, body}] の配列。label で引く
    return Array.isArray(inner) ? (inner as Array<{ label: string; body: string }>).find((d) => d.label === rest.join("."))?.body : undefined;
  }
  return inner && typeof inner === "object" ? (inner as Record<string, unknown>)[rest.join(".")] : undefined;
}

/** API の値 → フォームの値(文字・チェック) */
export function toState(fields: Field[], src: Record<string, unknown> | null | undefined): FormState {
  const out: FormState = {};
  for (const f of fields) {
    const v = getPath(src, f.key);
    if (f.type === "checkbox") out[f.key] = v === true;
    else if (f.type === "date") out[f.key] = typeof v === "string" ? isoToJstDate(v) : "";
    else out[f.key] = v == null ? "" : String(v);
  }
  return out;
}

function isoToJstDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
}

/**
 * フォームの値 → API の値(数値変換・空は null)。. を含む項目は JSON の中へまとめる。
 * base: 元の値(JSON の項目のうち画面に出していないもの・説明文のほかのラベルを消さないため)
 */
export function toPayload(fields: Field[], state: FormState, base?: Record<string, unknown> | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const nested: Record<string, Record<string, unknown>> = {};
  for (const f of fields) {
    const v = state[f.key];
    let value: unknown;
    if (f.type === "checkbox") value = v === true;
    else if (f.type === "number" || (f.type === "select" && f.key === "identNo")) value = v === "" ? null : Number(v);
    else if (f.type === "date") value = v === "" ? null : new Date(`${v}T00:00:00+09:00`).toISOString();
    else value = v === "" ? null : v;
    const [head, ...rest] = f.key.split(".");
    if (rest.length === 0) out[head] = value;
    else (nested[head] ??= {})[rest.join(".")] = value;
  }
  for (const [head, values] of Object.entries(nested)) {
    if (head === "descriptions") {
      const current = (Array.isArray(base?.descriptions) ? base!.descriptions : []) as Array<{ label: string; body: string }>;
      const labels = Object.keys(values);
      const kept = current.filter((d) => !labels.includes(d.label));
      const edited = labels.filter((l) => values[l] != null).map((l) => ({ label: l, body: String(values[l]) }));
      const list = [...kept, ...edited];
      out.descriptions = list.length > 0 ? list : null;
    } else {
      const merged = { ...((base?.[head] as Record<string, unknown> | null) ?? {}), ...values };
      out[head] = Object.values(merged).some((x) => x != null) ? merged : null;
    }
  }
  return out;
}

/** 台帳の行の画像(行ごと)→ 枠ごとのファイル名 */
export function rowImageState(images: Array<{ imageType: string; sortNo: number; fileName: string }> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const img of images ?? []) out[`${img.imageType}${img.sortNo}`] = img.fileName;
  return out;
}
export function rowImagePayload(state: Record<string, string>) {
  return PL_ROW_IMAGE_SLOTS.flatMap((slot) =>
    Array.from({ length: slot.count }, (_, i) => ({ imageType: slot.imageType, sortNo: i + 1, fileName: (state[`${slot.imageType}${i + 1}`] ?? "").trim() }))
  ).filter((i) => i.fileName !== "");
}
