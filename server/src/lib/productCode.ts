// 型番(PL: fazoo管理型番 / CF: ID商品管理)の採番。
// 規則は台帳の式と 12/4 版の全行から読み取ったもの(仕様案「型番の採番の仕組み」2026-12-11)。
//
// PL(ペンダントライト一覧): メーカーID-通番3桁+シリーズ枝番+取付方法-カラー   例 OD-0080D-CL
//   台帳 Q = H & "-" & TEXT(J,"000") & L & M & "-" & UPPER(N)、S = Q & TEXT(R,"V00")
//   - 通番(J)はメーカーごとに 1 からの連番。新しいシリーズで +1
//   - シリーズ枝番(L)は同じ通番の中で 0 からの連番。同じシリーズの別モデル(サイズ・灯数違い)で +1。10 以上は2桁
//   - 色違い・取付方法違いは通番・枝番が同じで、取付方法(M)・カラー(N)の記号だけ変わる
// その他別管理一覧FS: OP+メーカーID-通番3桁+シリーズ枝番-カラー   例 OPAW-0010-BK
//   - PL と同じ規則で、取付方法の記号が無い。SKU は型番のまま(V01 を付けない。台帳・取込と同じ)
// CF(シーリングファンデータ): メーカー+シリーズ+ジャンル+通番3桁   例 OCB039
//   - 通番はメーカー×シリーズの中で 1 からの連番(ジャンルをまたいで続く)
//   - シリーズ記号に決まりは無い(カタログの新ジャンル風なら新しくする。通番が 999 を超えそうなら次のシリーズにする)
//
// 一度付けた番号は再利用しない: 削除(論理削除)済みの商品の番号も「使用済み」として数える。
// 手で入れた型番も同じ規則で確かめる(番号の抜け・欠番の再利用を防ぐ。業務回答 2026-12-17 No.6)。

export type CodeScheme = "PL" | "CF";

export const PL_MOUNTS = ["E", "W", "D", "B"] as const; // 簡易 / 電気工事 / ダクトレール / 直付・埋込
export const CF_GENRES = ["F", "E", "C", "B", "L", "O"] as const; // データ管理説明シートの商品種別

/** PL の採番の種類(子バリエーションは型番を変えず SKU の V02… で表すので、ここには無い) */
export type PlMode = "NEW_SERIES" | "NEW_MODEL" | "VARIANT";

export type PlNumbering = {
  scheme: "PL";
  makerCode: string;
  mode: PlMode;
  /** NEW_MODEL・VARIANT の元にする型番(同じシリーズの既存の型番) */
  baseCode?: string | null;
  /** PL の取付方法(その他別管理一覧FS では使わない) */
  mount?: string | null;
  color: string;
  /** その他別管理一覧FS の型番(OPAW-0010-BK)で採番する */
  otherSheet?: boolean;
};

export type CfNumbering = {
  scheme: "CF";
  makerCode: string;
  series: string;
  genre: string;
};

export type Numbering = PlNumbering | CfNumbering;

export type CodeProposal = {
  productCode: string;
  /** 代表SKU(PL は台帳 S 列と同じ V01、CF は取込と同じ v1) */
  skuCode: string;
  seqNo: number;
  /** PL のシリーズ枝番(CF は null) */
  branchNo: number | null;
  /** 保存する商品の項目(PL: genreCode=取付方法 / colorCode=カラー、CF: seriesCode / genreCode) */
  fields: { seqNo: number; genreCode?: string; seriesCode?: string; colorCode?: string; otherSheet?: boolean };
};

/** 入力の誤りや採番できない状態(画面には 400 で返す) */
export class NumberingError extends Error {
  status = 400;
}

const PL_RE = /^([A-Z]{2})-(\d{3})(\d+)([A-Z])-([A-Z0-9]+)$/;

export type PlParts = { maker: string; seq: number; branch: number; mount: string; color: string };

export function parsePlCode(code: string): PlParts | null {
  const m = PL_RE.exec(code);
  if (!m) return null;
  return { maker: m[1], seq: Number(m[2]), branch: Number(m[3]), mount: m[4], color: m[5] };
}

export function buildPlCode(p: PlParts): string {
  return `${p.maker}-${String(p.seq).padStart(3, "0")}${p.branch}${p.mount}-${p.color}`;
}

const OP_RE = /^OP([A-Z]{2})-(\d{3})(\d+)-([A-Z0-9]+)$/;

/** その他別管理一覧FS の型番(OPAW-0010-BK)を読む。取付方法は無いので mount は "" */
export function parseOpCode(code: string): PlParts | null {
  const m = OP_RE.exec(code);
  if (!m) return null;
  return { maker: m[1], seq: Number(m[2]), branch: Number(m[3]), mount: "", color: m[4] };
}

export function buildOpCode(p: PlParts): string {
  return `OP${p.maker}-${String(p.seq).padStart(3, "0")}${p.branch}-${p.color}`;
}

/** CF の型番から、メーカー記号が分かっているときの通番を読む(形式が違えば null) */
export function cfSeqOf(code: string, makerCode: string, series: string): number | null {
  const prefix = `${makerCode}${series}`;
  if (!code.startsWith(prefix)) return null;
  // ジャンルが空の行(台帳に PHA003・IMX001 など5行)も通番は使用済みとして数える。
  // ただし 1文字メーカーの型番(ODC082 = O+D+C+082)と見分けがつかないものは数えない
  if (code.length === prefix.length + 3) {
    if (makerCode.length === 2 && (CF_GENRES as readonly string[]).includes(code[2])) return null;
    return /^\d{3}$/.test(code.slice(prefix.length)) ? Number(code.slice(prefix.length)) : null;
  }
  if (code.length !== prefix.length + 4) return null;
  const genre = code[prefix.length];
  const digits = code.slice(prefix.length + 1);
  if (!(CF_GENRES as readonly string[]).includes(genre) || !/^\d{3}$/.test(digits)) return null;
  return Number(digits);
}

export function firstSkuCode(scheme: CodeScheme, productCode: string): string {
  return skuCodeOf(productCode, 1, scheme);
}

/** SKU コード: PL 形式の型番は台帳 S 列と同じ V01・V02…、その他別管理一覧FS は1つ目が型番のまま、それ以外(CF)は取込と同じ v1・v2… */
export function skuCodeOf(productCode: string, variationNo: number, scheme?: CodeScheme): string {
  if (parseOpCode(productCode)) {
    return variationNo === 1 ? productCode : `${productCode}V${String(variationNo).padStart(2, "0")}`;
  }
  return scheme === "PL" || (scheme == null && parsePlCode(productCode))
    ? `${productCode}V${String(variationNo).padStart(2, "0")}`
    : `${productCode}v${variationNo}`;
}

/** 商品の区分から型番の形式を決める(PL ブックの CF 区分の商品は画面で PL 形式を選ぶ) */
export function defaultScheme(category: string): CodeScheme {
  return category === "CEILING_FAN" ? "CF" : "PL";
}

function upper(v: string | null | undefined): string {
  return (v ?? "").trim().toUpperCase();
}

/**
 * 型番の候補を作る。usedCodes は使用済みの型番(削除済みを含む。対象メーカーの分だけでよい)。
 * 同じ呼び出しの中で続けて採番するときは、返した型番を usedCodes に足してから次を呼ぶ。
 */
export function proposeCode(req: Numbering, usedCodes: Iterable<string>): CodeProposal {
  const maker = upper(req.makerCode);
  if (!maker) throw new NumberingError("メーカーを選んでください");
  const used = new Set(usedCodes);

  if (req.scheme === "PL") {
    if (!/^[A-Z]{2}$/.test(maker)) {
      throw new NumberingError(`PL の型番のメーカーIDは英字2文字です(${maker})`);
    }
    const op = !!req.otherSheet;
    const parse = op ? parseOpCode : parsePlCode;
    const build = op ? buildOpCode : buildPlCode;
    const mount = op ? "" : upper(req.mount);
    const color = upper(req.color);
    if (!op && !(PL_MOUNTS as readonly string[]).includes(mount)) {
      throw new NumberingError("取付方法(E・W・D・B)を選んでください");
    }
    if (!/^[A-Z0-9]+$/.test(color)) throw new NumberingError("型番用カラー(英数字。例 WH)を入れてください");

    const mine = [...used].map(parse).filter((p): p is PlParts => p !== null && p.maker === maker);
    let seq: number;
    let branch: number;
    if (req.mode === "NEW_SERIES") {
      seq = Math.max(0, ...mine.map((p) => p.seq)) + 1;
      branch = 0;
    } else {
      const base = parse(upper(req.baseCode));
      if (!base) throw new NumberingError(`元にする型番(例 ${op ? "OPAW-0010-BK" : "OD-0080D-CL"})を入れてください`);
      if (base.maker !== maker) {
        throw new NumberingError(`元にする型番のメーカー(${base.maker})が選んだメーカー(${maker})と違います`);
      }
      seq = base.seq;
      branch =
        req.mode === "NEW_MODEL"
          ? Math.max(-1, ...mine.filter((p) => p.seq === base.seq).map((p) => p.branch)) + 1
          : base.branch;
    }
    if (seq > 999) throw new NumberingError(`${maker} の通番が 999 を超えます。番号の付け方の相談が必要です`);
    const productCode = build({ maker, seq, branch, mount, color });
    if (used.has(productCode)) {
      throw new NumberingError(`${productCode} はすでに使われています(${op ? "色" : "色・取付方法"}が同じ型番があります)`);
    }
    return {
      productCode,
      skuCode: firstSkuCode("PL", productCode),
      seqNo: seq,
      branchNo: branch,
      fields: op ? { seqNo: seq, colorCode: color, otherSheet: true } : { seqNo: seq, genreCode: mount, colorCode: color },
    };
  }

  const series = upper(req.series);
  const genre = upper(req.genre);
  if (!/^[A-Z]{1,2}$/.test(maker)) throw new NumberingError(`CF のメーカー記号は英字1〜2文字です(${maker})`);
  if (!/^[A-Z]$/.test(series)) throw new NumberingError("シリーズ記号(英字1文字)を入れてください");
  if (!(CF_GENRES as readonly string[]).includes(genre)) {
    throw new NumberingError("ジャンル(F・E・C・B・L・O)を選んでください");
  }
  const seqs = [...used].map((c) => cfSeqOf(c, maker, series)).filter((n): n is number => n !== null);
  const seq = Math.max(0, ...seqs) + 1;
  if (seq > 999) throw new NumberingError(`${maker}${series} の通番が 999 を超えます。新しいシリーズ記号で登録してください`);
  const productCode = `${maker}${series}${genre}${String(seq).padStart(3, "0")}`;
  return {
    productCode,
    skuCode: firstSkuCode("CF", productCode),
    seqNo: seq,
    branchNo: null,
    fields: { seqNo: seq, seriesCode: series, genreCode: genre },
  };
}

/** 採番に使う型番を探すときの前方一致(PL: "OD-"、その他別管理一覧FS: "OPAW-"、CF: "O" + シリーズ) */
export function usedCodePrefix(req: Numbering): string {
  const maker = upper(req.makerCode);
  if (req.scheme === "CF") return `${maker}${upper(req.series)}`;
  return req.otherSheet ? `OP${maker}-` : `${maker}-`;
}

// ---- 手で入れた型番の確認 ----

export type ManualCode =
  | { kind: "PL" | "OP"; parts: PlParts; prefix: string }
  | { kind: "CF"; maker: string; series: string; seq: number; prefix: string };

/**
 * 手で入れた型番がどの形か(PL・その他別管理一覧FS・CF)。どの形でもなければ null。
 * CF は型番だけではメーカー記号の長さ(O / IM)が分からないので、選んだメーカーの記号を渡す
 */
export function manualCodeKind(code: string, cfMakerCode?: string | null): ManualCode | null {
  const c = upper(code);
  const pl = parsePlCode(c);
  if (pl) return { kind: "PL", parts: pl, prefix: `${pl.maker}-` };
  const op = parseOpCode(c);
  if (op) return { kind: "OP", parts: op, prefix: `OP${op.maker}-` };
  const maker = upper(cfMakerCode);
  if (maker && c.startsWith(maker)) {
    const m = /^([A-Z])([A-Z])(\d{3})$/.exec(c.slice(maker.length));
    if (m && (CF_GENRES as readonly string[]).includes(m[2])) {
      return { kind: "CF", maker, series: m[1], seq: Number(m[3]), prefix: `${maker}${m[1]}` };
    }
  }
  return null;
}

/**
 * 手で入れた型番が採番の規則に合うかを確かめ、合わなければ理由を返す(合えば null)。
 * usedCodes は使用済みの型番(削除済みを含む。kind.prefix で始まるもの)。
 * 防ぐもの: 使用済みの型番・通番や枝番の抜け(最大+1 より先)・欠番の再利用・新しいシリーズの枝番が 0 でない・取付方法の記号の誤り
 */
export function manualCodeError(code: string, kind: ManualCode, usedCodes: Iterable<string>): string | null {
  const c = upper(code);
  const used = new Set(usedCodes);
  if (used.has(c)) return `${c} はすでに使われています(削除した商品を含む)`;

  if (kind.kind === "CF") {
    const seqs = [...used].map((u) => cfSeqOf(u, kind.maker, kind.series)).filter((n): n is number => n !== null);
    const next = Math.max(0, ...seqs) + 1;
    if (seqs.includes(kind.seq)) return `${kind.prefix} の通番 ${pad3(kind.seq)} はすでに使われています(次は ${pad3(next)})`;
    if (kind.seq > next) return `${kind.prefix} の通番が飛んでいます(次は ${pad3(next)})`;
    if (kind.seq < next) return `${kind.prefix} の通番 ${pad3(kind.seq)} は欠番です。欠番は使いません(次は ${pad3(next)})`;
    return null;
  }

  const p = kind.parts;
  if (kind.kind === "PL" && !(PL_MOUNTS as readonly string[]).includes(p.mount)) {
    return `取付方法の記号は E・W・D・B のどれかです(${p.mount})`;
  }
  const parse = kind.kind === "OP" ? parseOpCode : parsePlCode;
  const mine = [...used].map(parse).filter((x): x is PlParts => x !== null && x.maker === p.maker);
  const seqs = new Set(mine.map((x) => x.seq));
  const nextSeq = Math.max(0, ...seqs) + 1;
  const name = `${kind.kind === "OP" ? "OP" : ""}${p.maker}`;
  if (p.seq > nextSeq) return `${name} の通番が飛んでいます(新しいシリーズは ${pad3(nextSeq)})`;
  if (p.seq === nextSeq) {
    return p.branch === 0 ? null : `新しいシリーズ(通番 ${pad3(p.seq)})の枝番は 0 から付けます`;
  }
  if (!seqs.has(p.seq)) return `${name} の通番 ${pad3(p.seq)} は欠番です。欠番は使いません(新しいシリーズは ${pad3(nextSeq)})`;
  const branches = new Set(mine.filter((x) => x.seq === p.seq).map((x) => x.branch));
  const nextBranch = Math.max(-1, ...branches) + 1;
  if (p.branch > nextBranch) return `${name}-${pad3(p.seq)} の枝番が飛んでいます(次の別モデルは ${nextBranch})`;
  if (p.branch < nextBranch && !branches.has(p.branch)) {
    return `${name}-${pad3(p.seq)} の枝番 ${p.branch} は欠番です。欠番は使いません(次の別モデルは ${nextBranch})`;
  }
  return null;
}

function pad3(n: number): string {
  return String(n).padStart(3, "0");
}
