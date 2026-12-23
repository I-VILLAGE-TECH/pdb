// 価格の自動計算(資料: documents/02_検討事項/01_全体/09_価格の自動計算_設計案と確認事項.md §2)。
// 率は商品(CF)・行(PL)ごとの手打ち(12/23 定例の決定。メーカー別の掛け率マスタは持たない)。
// 計算は台帳の式と同じ順・同じ形で行う(Excel の ROUND と同じ丸め)。
// 取込では、台帳の式から率・加算額・加工費を読み取る(parseCfPriceFormulas・parsePlPriceFormulas)。

/** 価格の決め方: 値引き販売(定価 × 販売率 + 加算額) / 定価販売 / 手入力(計算しない) */
export type PriceMode = "DISCOUNT" | "LIST" | "MANUAL";
export const PRICE_MODES: PriceMode[] = ["DISCOUNT", "LIST", "MANUAL"];
/** CF の Amazon・DeNA の価格: 販売価格(税込) ÷ 0.9・÷ 0.93 / 販売価格と同じ / 手入力(null) */
export type ChannelPriceMode = "DIVIDE" | "SAME";
export const CHANNEL_PRICE_MODES: ChannelPriceMode[] = ["DIVIDE", "SAME"];

const TAX = 0.1; // 台帳の $AO$1(CF)・$AC$3(PL)

/** Excel の ROUND(x, digits)。0.5 は 0 から遠い方へ。浮動小数の誤差は 15 桁で丸めてから判定する(Excel と同じ) */
export function excelRound(x: number, digits = 0): number {
  const p = 10 ** digits;
  const v = Number((Math.abs(x) * p).toPrecision(15));
  return (Math.sign(x) * Math.floor(v + 0.5)) / p;
}

/** 税込: ROUND(x + x * 0.1, 0)(台帳の式の形のまま) */
export const inTax = (x: number) => excelRound(x + x * TAX);

// ---------------- CF ----------------

export type CfPriceInput = {
  priceMode: PriceMode | null; // null は手入力と同じ
  listPriceExTax: number | null; // AN 定価(税別)
  costRate: number | null; // 仕入率。null なら仕入値は手入力
  sellingRate: number | null; // 販売率(値引き販売)
  priceAddon: number | null; // 加算額(値引き販売)
  processingFee: number | null; // 加工費(率を掛けない額)
  channelPriceMode: ChannelPriceMode | null; // Amazon・DeNA。null なら手入力
  sellingPrice?: number | null; // AU 販売価格(税込)。手入力の商品の Amazon・DeNA の計算に使う
};

export type CfPriceResult = {
  listPriceInTax?: number; // AO
  cost?: number; // AR 仕入値(税別)
  costInTax?: number; // AS
  sellingPriceExTax?: number; // AT
  sellingPrice?: number; // AU
  totalPrice?: number; // AU と同じ(合計販売価格)
  amazonPrice?: number; // AV
  denaPrice?: number; // AW
};

/**
 * CF の価格を計算する。計算しない(手入力の)項目は結果に入れない。
 * 仕入値・税込は定価があれば計算する。販売価格は値引き販売・定価販売のときだけ。
 * 手入力の商品でも、Amazon・DeNA の決め方があれば、手で入れた販売価格から計算する(台帳も AV・AW は AU からの式)
 */
export function calcCf(i: CfPriceInput): CfPriceResult {
  const out: CfPriceResult = {};
  if (i.priceMode == null || i.priceMode === "MANUAL") {
    if (i.sellingPrice != null) Object.assign(out, channelPrices(i.sellingPrice, i.channelPriceMode));
    return out;
  }
  const an = i.listPriceExTax;
  if (an == null) return out;
  const fee = i.processingFee ?? 0;
  out.listPriceInTax = inTax(an); // ROUND(AN+(AN*$AO$1),0)
  if (i.costRate != null) {
    out.cost = excelRound((an - fee) * i.costRate); // ROUND((AN*率),0) / ROUND(((AN-5000)*率),0)
    out.costInTax = inTax(out.cost); // ROUND(AR+(AR*$AO$1),0)
  }
  let at: number | null = null;
  if (i.priceMode === "LIST") at = an; // =AN
  else if (i.sellingRate != null) at = excelRound((an - fee) * i.sellingRate + (i.priceAddon ?? 0) + fee); // ROUND((AN*率)+3000+450,0)
  if (at == null) return out;
  out.sellingPriceExTax = at;
  out.sellingPrice = inTax(at); // ROUND(AT+(AT*$AO$1),0)
  out.totalPrice = out.sellingPrice;
  return Object.assign(out, channelPrices(out.sellingPrice, i.channelPriceMode));
}

// Amazon(AV)・DeNA(AW)の価格。決め方が無ければ計算しない
function channelPrices(au: number, mode: ChannelPriceMode | null): Pick<CfPriceResult, "amazonPrice" | "denaPrice"> {
  if (mode === "DIVIDE") return { amazonPrice: excelRound((au / 9) * 10), denaPrice: excelRound((au / 9.3) * 10) }; // ROUND(AU/9*10,0)・ROUND(AU/9.3*10,0)
  if (mode === "SAME") return { amazonPrice: au, denaPrice: au }; // =AU
  return {};
}

// ---------------- PL(台帳の1行) ----------------

export type PlPriceInput = {
  priceMode: PriceMode | null;
  listPriceExTax: number | null; // AB 定価(税抜)
  costRate: number | null;
  sellingRate: number | null;
  priceAddon: number | null; // 加算額(新規登録の既定 3000)
  bulbPrice: number | null; // AI 組み合わせ電球 1 つの値段(税抜)
  bulbCount: number | null; // BI 電球数
  option1Price: number | null; // AO 組み合わせ製品(1)の値段(税抜)
  option2Price: number | null; // AU 組み合わせ製品(2)の値段(税抜)
};

export type PlPriceResult = {
  listPriceInTax?: number; // AC
  cost?: number; // AA 仕入値(税抜)
  sellingPrice?: number; // AD 販売価格(税込)
  price?: number; // AW 合計販売価格(税込)
};

export function calcPlRow(i: PlPriceInput): PlPriceResult {
  const out: PlPriceResult = {};
  if (i.priceMode == null || i.priceMode === "MANUAL") return out;
  const ab = i.listPriceExTax;
  if (ab == null) return out;
  const ac = inTax(ab); // ROUND(AB+(AB*$AC$3),0)
  out.listPriceInTax = ac;
  if (i.costRate != null) out.cost = excelRound(ab * i.costRate); // ROUND($AB*0.36,0)
  let ad: number | null = null;
  if (i.priceMode === "LIST") ad = ac; // =AC
  else if (i.sellingRate != null) ad = excelRound((ab * i.sellingRate + (i.priceAddon ?? 0)) * (TAX + 1)); // ROUND(($AB*0.47+3000)*($AC$3+1),0)
  if (ad == null) return out;
  out.sellingPrice = ad;
  // AW = AD+(BI*AJ)+AP+AV。AJ・AP・AV は電球・オプションの税込(ROUND(AI+(AI*$AC$3),0) など)
  const t = (v: number | null) => (v == null ? 0 : inTax(v));
  out.price = ad + (i.bulbCount ?? 0) * t(i.bulbPrice) + t(i.option1Price) + t(i.option2Price);
  return out;
}

// ---------------- 台帳の式の読み取り(取込) ----------------

// 式をそろえる: 空白・$・先頭の = を除き、セル番地の行番号を落とす(AN569 → AN)
export function normFormula(f: string | null | undefined): string | null {
  if (!f) return null;
  return f.replace(/\s|\$/g, "").replace(/^=/, "").replace(/([A-Z]{1,3})\d+/g, "$1");
}

const NUM = String.raw`(\d+(?:\.\d+)?)`;

export type CfParsed = {
  priceMode: PriceMode;
  costRate: number | null;
  sellingRate: number | null;
  priceAddon: number | null;
  processingFee: number | null;
  channelPriceMode: ChannelPriceMode | null;
};

/**
 * CF の AO(定価税込)・AR(仕入値)・AT(販売価格)・AV(Amazon)の式から、率・加算額・加工費を読み取る。
 * - AV が ROUND(AU/9*10,0) → ÷0.9。=AU → 販売価格と同じ。それ以外 → 手入力(価格の決め方が手入力でも読む)
 * - AO が ROUND(AN+(AN*$AO$1),0) でなければ(定価の税込を手で入れている)、販売価格・仕入値は手入力
 * - AT が ROUND((AN*率)+加算…,0) / ROUND(((AN-加工費)*率)+加算…+加工費,0) → 値引き販売。=AN → 定価販売。それ以外 → 手入力
 * - AR が ROUND((AN*率),0) / ROUND(((AN-加工費)*率),0) → 仕入率。それ以外(値・部品の合計など) → 仕入値は手入力
 */
export function parseCfPriceFormulas(f: { ao?: string | null; ar?: string | null; at?: string | null; av?: string | null }): CfParsed {
  const out: CfParsed = { priceMode: "MANUAL", costRate: null, sellingRate: null, priceAddon: null, processingFee: null, channelPriceMode: null };
  // Amazon・DeNA は販売価格(AU)からの式。手入力の商品でも読む
  const av = normFormula(f.av);
  if (av === "ROUND(AU/9*10,0)") out.channelPriceMode = "DIVIDE";
  else if (av === "AU") out.channelPriceMode = "SAME";
  // 定価(税込)を式でなく手で入れている商品は、計算すると変わるため手入力にする
  if (normFormula(f.ao) !== "ROUND(AN+(AN*AO),0)") return out;
  const at = normFormula(f.at);
  let fee: number | null = null;
  if (at === "AN") out.priceMode = "LIST";
  else if (at) {
    const m = at.match(new RegExp(String.raw`^ROUND\(\(*(?:AN|\(AN-(\d+)\))\*${NUM}\)*((?:[+-]\d+)*)\)*,0\)$`));
    if (m) {
      fee = m[1] ? Number(m[1]) : null;
      const parts = (m[3].match(/[+-]\d+/g) ?? []).map(Number);
      // 加工費の形は、引いた額と同じ額を足し戻している。その1つ分を除いた残りが加算額
      const i = fee ? parts.indexOf(fee) : -1;
      if (!fee || i >= 0) {
        out.priceMode = "DISCOUNT";
        out.sellingRate = Number(m[2]);
        out.priceAddon = parts.filter((_, j) => j !== i).reduce((a, b) => a + b, 0);
        out.processingFee = fee;
      }
    }
  }
  const ar = normFormula(f.ar);
  if (ar) {
    const m = ar.match(new RegExp(String.raw`^ROUND\(\(*(?:AN|\(AN-(\d+)\))\*${NUM}\)*,0\)$`));
    const arFee = m?.[1] ? Number(m[1]) : null;
    // 仕入と販売で加工費が違う(片方だけにある)行は、仕入値を手入力にする
    if (m && (out.priceMode !== "DISCOUNT" || arFee === out.processingFee)) {
      out.costRate = Number(m[2]);
      if (out.priceMode !== "DISCOUNT") out.processingFee = arFee;
    }
  }
  return out;
}

export type PlParsed = {
  priceMode: PriceMode;
  costRate: number | null;
  sellingRate: number | null;
  priceAddon: number | null;
};

/**
 * PL の AC(定価税込)・AA(仕入値)・AD(販売価格)・AW(合計)の式から読み取る。modelNumber は Y 列(ダイコーの型番の頭で率を分ける式に使う)。
 * - AC が ROUND(AB+(AB*$AC$3),0) でなければ、すべて手入力
 * - AD が ROUND(($AB*率+加算)*($AC$3+1),0) / ROUND(($AB*率)*($AC$3+1),0) → 値引き販売。=AC → 定価販売。それ以外 → 手入力
 * - AA が ROUND($AB*率,0)、または IFS(LEFT($Y,2)="DP",ROUND($AB*率,0),…,TRUE,ROUND($AB*率,0)) → 仕入率
 * - AW が AD+(BI*AJ)+AP+AV でなければ手入力(BJ を掛けている行など)
 */
export function parsePlPriceFormulas(f: { ac?: string | null; aa?: string | null; ad?: string | null; aw?: string | null }, modelNumber: string | null): PlParsed {
  const out: PlParsed = { priceMode: "MANUAL", costRate: null, sellingRate: null, priceAddon: null };
  // 定価(税込)を式でなく手で入れている行(その他別管理一覧FS など)は、計算すると変わるため手入力にする
  if (normFormula(f.ac) !== "ROUND(AB+(AB*AC),0)") return out;
  const ad = normFormula(f.ad);
  const aw = normFormula(f.aw);
  if (aw === "AD+(BI*AJ)+AP+AV") {
    if (ad === "AC") out.priceMode = "LIST";
    else if (ad) {
      const m = ad.match(new RegExp(String.raw`^ROUND\(\(AB\*${NUM}(?:\)?\+(\d+))?\)\*\(AC\+1\),0\)$`));
      if (m) {
        out.priceMode = "DISCOUNT";
        out.sellingRate = Number(m[1]);
        out.priceAddon = m[2] ? Number(m[2]) : 0;
      }
    }
  }
  const aa = normFormula(f.aa);
  if (aa) {
    const m = aa.match(new RegExp(String.raw`^ROUND\(AB\*${NUM},0\)$`));
    if (m) out.costRate = Number(m[1]);
    else if (aa.startsWith("IFS(")) out.costRate = ifsPrefixRate(aa, modelNumber);
  }
  return out;
}

// IFS(LEFT(Y,2)="DP",ROUND(AB*0.38,0),LEFT(Y,2)="LZ",ROUND(AB*0.45,0),TRUE,ROUND(AB*0.37,0)) を型番で評価する
function ifsPrefixRate(f: string, modelNumber: string | null): number | null {
  const body = f.match(/^IFS\((.*)\)$/)?.[1];
  if (!body) return null;
  const re = new RegExp(String.raw`(?:LEFT\(Y,(\d+)\)="([^"]*)"|TRUE),ROUND\(AB\*${NUM},0\)`, "g");
  let rest = body;
  const branches: Array<{ len: number | null; prefix: string | null; rate: number }> = [];
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(body))) {
    if (m.index !== consumed) return null;
    branches.push({ len: m[1] ? Number(m[1]) : null, prefix: m[2] ?? null, rate: Number(m[3]) });
    consumed = re.lastIndex + (body[re.lastIndex] === "," ? 1 : 0);
    re.lastIndex = consumed;
  }
  rest = body.slice(consumed);
  if (rest !== "" || branches.length === 0) return null;
  const model = modelNumber ?? "";
  for (const b of branches) {
    if (b.len == null || model.slice(0, b.len) === b.prefix) return b.rate;
  }
  return null;
}
