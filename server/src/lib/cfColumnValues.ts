// CF の出力(楽天・futureshop・Yahoo・Amazon)が読む台帳の値を、通常のカラムから作る。
// 出力側は台帳のセルの型(数値か文字列か。VBA の VarType 判定)に合わせて書かれているため、
// キーと型は以前の取込で products.extra に持っていた写し(productNameRaw・widthRaw など)と同じにしている。
// 画面で登録・編集した商品も、取り込んだ商品と同じようにここから出力される
import type { Prisma } from "@prisma/client";

type Variation = {
  variationNo: number;
  axisName: string | null;
  optionValue: string | null;
  modelNumber: string | null;
  additionalLeadTime: string | null;
  imageName: string | null;
};
type Image = { imageType: string; sortNo: number; fileName: string };

export type CfColumnSource = {
  extra: Prisma.JsonValue;
  name: string;
  registerFlag: string | null;
  listPriceExTax: number | null;
  height2Mm: number | null;
  bodyColor: string | null;
  setComponents: Array<{ role: string; componentModel: string }>;
  summary: string | null;
  modelNumber: string | null;
  combinationModel: string | null;
  janCode: string | null;
  priority: string | null;
  identNo: number | null;
  arrivalText: string | null;
  nameId: string | null;
  makerDisplayName: string | null;
  amazonDeleteFlag: string | null;
  yahooListPriceUrl: string | null;
  isOpenPrice: boolean;
  listPriceInTax: number | null;
  moneyBackDays: number | null;
  widthMm: number | null;
  heightMm: number | null;
  weightKg: Prisma.Decimal | null;
  exampleUrl: string | null;
  detail: string | null;
  descriptions: Prisma.JsonValue;
  videoHtmls: Prisma.JsonValue;
  fanAttrs: {
    motorType: string | null;
    bladeCount: number | null;
    rotationSpeed: number | null;
    windLevels: number | null;
    heightToBladeMm: number | null;
    lightCount: number | null;
    lightKind: string | null;
    colorCategory: string | null;
    bladeColor1: string | null;
    bladeColor2: string | null;
    dimming: string | null;
    tatamiFrom: number | null;
    windSpeed: Prisma.Decimal | null;
    windVolume: Prisma.Decimal | null;
    windVolumeLabel: string | null;
    extensionPipe: string | null;
    rhythmMode: boolean;
    remoteType: string | null;
    wattEquivalent: string | null;
    brightnessLm: number | null;
    tatamiTo: number | null;
    angledCeiling: string | null;
    installNotes: Prisma.JsonValue;
  } | null;
  variations: Variation[];
  images: Image[];
};

const NUMERIC = /^-?\d+(\.\d+)?$/;
// 文字列のカラムに入っている台帳のセル値を、数値のセルだったものは数値に戻す
export function cellOf(text: string | null | undefined): number | string | null {
  if (text == null || text === "") return null;
  return NUMERIC.test(text) ? Number(text) : text;
}
function numOf(v: Prisma.Decimal | number | null | undefined): number | null {
  return v == null ? null : Number(v);
}

// バリエーションの無い商品は、取込で商品の型番を持つバリエーションを1つ作る(型番_バリエーション1〜3は空)
function isDefaultVariation(p: CfColumnSource): boolean {
  if (p.variations.length !== 1) return false;
  const v = p.variations[0];
  return (
    v.axisName == null &&
    v.optionValue == null &&
    v.additionalLeadTime == null &&
    v.modelNumber === (p.modelNumber ?? p.combinationModel)
  );
}

const SET_ROLE_COLS: Array<[string, number]> = [
  ["FAN", 23],
  ["LIGHT", 24],
  ["PIPE", 25],
  ["FLANGE", 26],
  ["REMOTE", 27],
  ["BLADE", 28],
  ["OPTION", 29],
];

// 製品画像HTML・SPEC HTML(original_JPG.bas / spec.bas)が読むセル。キーは実シートの列番号(1始まり)
function specCellsOf(p: CfColumnSource, x: Record<string, unknown>): Record<string, unknown> {
  const f = p.fanAttrs;
  const models = x.cfVariationModels as Array<string | null>;
  const imgs = x.cfImageCells as Array<string | null>;
  const cells: Record<number, unknown> = {
    1: p.registerFlag,
    17: p.makerDisplayName,
    19: p.name,
    20: p.summary,
    21: p.combinationModel,
    22: p.modelNumber,
    30: models[0],
    31: models[1],
    32: models[2],
    33: p.widthMm,
    34: p.heightMm,
    35: p.height2Mm,
    36: f?.heightToBladeMm,
    37: x.weightRaw,
    40: p.isOpenPrice ? "O" : p.listPriceExTax,
    41: x.listPriceRaw,
    56: f?.motorType,
    57: f?.bladeCount,
    58: x.windSpeedCell,
    59: x.windVolumeCell,
    60: f?.rotationSpeed,
    61: f?.windLevels,
    62: x.pipeLengthCell,
    64: f?.lightCount,
    65: f?.lightKind,
    67: f?.colorCategory,
    68: p.bodyColor,
    69: f?.bladeColor1,
    70: f?.bladeColor2,
    71: x.rhythmRaw,
    72: f?.dimming,
    73: x.remoteRaw,
    77: x.lumenRaw,
    78: f?.tatamiFrom,
    79: f?.tatamiTo,
    80: x.angledRaw,
    87: p.detail,
    113: imgs[0],
    143: p.images.find((i) => i.imageType === "ORIGINAL" && i.sortNo === 1)?.fileName ?? null,
  };
  for (const [role, col] of SET_ROLE_COLS) cells[col] = p.setComponents.find((c) => c.role === role)?.componentModel ?? null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cells)) if (v != null && v !== "") out[k] = v;
  return out;
}

const cache = new WeakMap<object, Record<string, unknown>>();

/** 出力が読む CF の台帳の値(キーは以前の extra の写しと同じ)。それ以外の extra のキーはそのまま */
export function cfColumnValues(p: CfColumnSource): Record<string, unknown> {
  const hit = cache.get(p);
  if (hit) return hit;
  const f = p.fanAttrs;
  const variation = (no: number) => p.variations.find((v) => v.variationNo === no);
  const image = (type: string, sortNo: number) =>
    p.images.find((i) => i.imageType === type && i.sortNo === sortNo)?.fileName ?? null;
  const video = (p.videoHtmls ?? {}) as Record<string, string | null>;
  const notes = (f?.installNotes ?? {}) as Record<string, string | null>;
  const descriptions = (Array.isArray(p.descriptions) ? p.descriptions : []) as Array<{ label: string; body: string }>;
  const defaultVariation = isDefaultVariation(p);
  const windVolume = f?.windVolumeLabel ?? numOf(f?.windVolume);
  const watt = f?.wattEquivalent != null && NUMERIC.test(f.wattEquivalent) ? Number(f.wattEquivalent) : null;

  const values: Record<string, unknown> = {
    ...((p.extra ?? {}) as Record<string, unknown>),
    priority: p.priority,
    amazonDeleteFlag: p.amazonDeleteFlag,
    yahooListPriceUrl: p.yahooListPriceUrl,
    cfVariationModels: [1, 2, 3].map((no) => (defaultVariation ? null : (variation(no)?.modelNumber ?? null))),
    identNo: p.identNo,
    arrivalText: p.arrivalText,
    listPriceRaw: p.isOpenPrice ? "O" : p.listPriceInTax != null ? String(p.listPriceInTax) : null,
    moneyBack90: p.moneyBackDays === 0 ? "なし" : p.moneyBackDays === 90 ? "○" : null,
    makerCellName: p.makerDisplayName,
    windVolumeRaw: windVolume == null ? null : String(windVolume),
    nameId: p.nameId,
    janRaw: p.janCode,
    productNameRaw: p.summary,
    widthRaw: p.widthMm,
    heightRaw: p.heightMm,
    weightRaw: numOf(p.weightKg),
    // 画像データM1〜E1(台帳の列順。5〜7番目は動画HTML)
    cfImageCells: [
      image("MAIN", 1),
      image("MAIN", 2),
      image("FEATURE", 1),
      image("FEATURE", 2),
      video.fs ?? null,
      video.yahoo ?? null,
      video.rakuten ?? null,
      ...Array.from({ length: 10 }, (_, i) => image("IMAGE", i + 1)),
      image("SIZE", 1),
      image("SIZE", 2),
      image("FUNCTION", 1),
      image("FUNCTION", 2),
      image("FUNCTION", 3),
      image("REMOTE", 1),
      image("ACCESSORY", 1),
    ],
    ductRailRaw: notes.ductRail ?? null,
    exampleUrlRaw: p.exampleUrl,
    subIntro1Raw: p.detail,
    subIndividualCell: descriptions.find((d) => d.label === "サブ紹介文_個別")?.body ?? null,
    windSpeedCell: numOf(f?.windSpeed),
    windVolumeCell: windVolume,
    pipeLengthCell: cellOf(f?.extensionPipe),
    rhythmRaw: f?.rhythmMode ? "あり" : null,
    remoteRaw: f?.remoteType ?? null,
    wattRaw: watt,
    lumenRaw: f?.brightnessLm ?? null,
    tatamiToRaw: f?.tatamiTo ?? null,
    angledRaw: cellOf(f?.angledCeiling),
    variationAxisRaw: variation(1)?.axisName ?? null,
    variationOptsRaw: [1, 2, 3].map((no) => variation(no)?.optionValue ?? null),
    variationImageRaw: variation(1)?.imageName ?? null,
    fsMainImageCells: [image("MAIN", 1), image("MAIN", 2)],
  };
  values.specCells = specCellsOf(p, values);
  cache.set(p, values);
  return values;
}
