import type { PriceInfo, PriceRow } from './types';

/**
 * The price shown before a run, worked out the way Wiro bills it. Adapted from
 * the price engine of the Wiro AI browser extensions (Wiro-Extension-Core).
 *
 * - The row: Wiro bills with the first row whose values all match the run's
 *   settings. When a row counts files (QUANTITY:n), it bills with the valid row
 *   that has the highest total count at or below what the run sends.
 * - The charge: per-run is per run, per-output-file per output file a run makes
 *   (each input image adds the row's priceInput to it), per-input-character per prompt
 *   character, per-input-audio-second and per-input-video-second per second of
 *   input audio or video (each input at most the row's maxSeconds),
 *   per-output-video-second per second of output video, per-output-megapixel
 *   per 1024 x 1024 block. A run that matches no row, or a row whose method Wiro
 *   does not bill by, is billed for its run time.
 */

export type Quote = {
  /** The charge for these settings, when it can be worked out before the run. */
  amount?: number;
  /** The most the run can cost, when the amount is only a starting price. A price limit goes by this. */
  most?: number;
  /** True when the amount is an estimate or a starting price. */
  approximate: boolean;
  /** "$0.05", "about $0.002", "from $0.04", "$0.0006 / second", "Free". */
  label: string;
  /** One sentence on how the run is billed. */
  note?: string;
};

export type QuoteContext = {
  /** Characters of the prompt, for prices per character. */
  promptChars?: number;
  /** Seconds of the input audio or video, when known. */
  mediaSeconds?: number;
  /** Files still being uploaded, by the id of their input. Their images count in the price too. */
  uploading?: Record<string, number>;
};

export function formatUsd(amount: number): string {
  if (amount === 0) return '$0';
  if (amount >= 1) return `$${amount.toFixed(2)}`;
  if (amount >= 0.01) return `$${trimZeros(amount.toFixed(3))}`;
  return `$${trimZeros(amount.toPrecision(2))}`;
}

function trimZeros(value: string): string {
  if (!value.includes('.')) return value;
  const trimmed = value.replace(/0+$/, '').replace(/\.$/, '');
  return /\.\d$/.test(trimmed) ? `${trimmed}0` : trimmed;
}

function positive(value: unknown): number | undefined {
  const amount = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

/** Price rows from `dynamicprice`, which Tool/List sends as JSON text and Tool/Detail as an array. */
export function parsePriceRows(value: unknown): PriceRow[] {
  let rows = value;
  if (typeof rows === 'string') {
    try {
      rows = JSON.parse(rows);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row): PriceRow[] => {
    if (!row || typeof row !== 'object') return [];
    const record = row as Record<string, unknown>;
    const price = Number(record.price);
    if (!Number.isFinite(price) || typeof record.priceMethod !== 'string') return [];
    return [
      {
        price,
        priceMethod: record.priceMethod,
        inputs:
          record.inputs && typeof record.inputs === 'object' ? (record.inputs as Record<string, unknown>) : undefined,
        note: typeof record.note === 'string' && record.note.trim() ? record.note.trim() : undefined,
        priceExtra: positive(record.priceExtra),
        priceInput: positive(record.priceInput),
        maxSeconds: positive(record.maxSeconds),
      },
    ];
  });
}

const UNITS: Record<string, string> = {
  'per-run': 'run',
  'per-output-file': 'output',
  'per-run-second': 'second',
  'per-total-token': 'token',
  'per-input-character': 'character',
  'per-input-audio-second': 'audio second',
  'per-input-video-second': 'video second',
  'per-output-video-second': 'video second',
};

export const isLivePricing = (info: PriceInfo): boolean =>
  info.rows.some((row) => row.priceMethod === 'per-realtime-turn');

/** A model's prices with its discount taken off, to 12 decimals, as Wiro bills them. */
function afterDiscount(info: PriceInfo): PriceInfo {
  const { discount } = info;
  if (!discount) return info;
  const left = (amount: number): number => Number((amount * (1 - discount / 100)).toFixed(12));
  const some = (amount?: number): number | undefined => (amount === undefined ? undefined : left(amount));
  return {
    ...info,
    rows: info.rows.map((row) => ({
      ...row,
      price: left(row.price),
      priceExtra: some(row.priceExtra),
      priceInput: some(row.priceInput),
    })),
    estimate: some(info.estimate),
    rate: some(info.rate),
  };
}

/** "$0.06 (60% off)": a price after the discount, and the discount. */
const withOffer = (label: string, discount?: number): string => (discount ? `${label} (${discount}% off)` : label);

/** Short price text for model lists after the model's discount, and a number to sort by. */
export function summaryPrice(info: PriceInfo): { label: string; sort: number } {
  if (info.discount === 100) return { label: withOffer('Free', 100), sort: 0 };
  const { label, sort } = listPrice(afterDiscount(info));
  return { label: withOffer(label, info.discount), sort };
}

function listPrice(info: PriceInfo): { label: string; sort: number } {
  const rows = info.rows;
  if (isLivePricing(info)) return { label: 'live, per turn', sort: Number.POSITIVE_INFINITY };

  const fixed = rows.filter((row) => row.priceMethod === 'per-run' || row.priceMethod === 'per-output-file');
  if (fixed.length > 0) {
    const prices = [...new Set(fixed.map((row) => row.price))].sort((a, b) => a - b);
    const unit = UNITS[fixed[0].priceMethod];
    const one = prices.length === 1 && !fixed.some((row) => row.priceMethod === 'per-output-file' && row.priceInput);
    if (one && prices[0] === 0) return { label: 'Free', sort: 0 };
    const label = one ? `${formatUsd(prices[0])} / ${unit}` : `from ${formatUsd(prices[0])}`;
    return { label, sort: prices[0] };
  }
  const pixel = rows.find((row) => row.priceMethod === 'per-output-megapixel');
  if (pixel) return { label: `from ${formatUsd(pixel.price)} / image`, sort: pixel.price };
  const metered = rows.find((row) => UNITS[row.priceMethod] && row.price > 0);
  if (metered) {
    return { label: `${formatUsd(metered.price)} / ${UNITS[metered.priceMethod]}`, sort: metered.price };
  }
  const reported = rows.find((row) => row.priceMethod === 'reported-price');
  if (reported) {
    return reported.price > 0
      ? { label: `about ${formatUsd(reported.price)}`, sort: reported.price }
      : { label: 'set when the run ends', sort: Number.POSITIVE_INFINITY };
  }
  if (info.estimate !== undefined) return { label: `about ${formatUsd(info.estimate)}`, sort: info.estimate };
  if (info.rate !== undefined) return { label: `${formatUsd(info.rate)} / second`, sort: Number.POSITIVE_INFINITY };
  return { label: 'see the model page', sort: Number.POSITIVE_INFINITY };
}

// ---------------------------------------------------------------------------
// Picking the row Wiro bills with.

function quantityOf(value: unknown): number | null {
  const match = /^QUANTITY:(\d+)$/.exec(String(value));
  return match ? Number(match[1]) : null;
}

function countOf(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0;
  if (Array.isArray(value)) return value.filter((item) => item !== undefined && item !== null && item !== '').length;
  return 1;
}

// Wiro compares loosely: 5 matches "5".
function sameValue(expected: unknown, actual: unknown): boolean {
  if (actual === undefined || actual === null) return false;
  if (typeof expected === 'number') return Number(actual) === expected;
  return String(actual) === String(expected);
}

const countsFiles = (row: PriceRow): boolean =>
  Object.values(row.inputs ?? {}).some((value) => quantityOf(value) !== null);

/** The row Wiro bills these settings with, or undefined when none applies. */
export function matchingRow(rows: PriceRow[], params: Record<string, unknown>): PriceRow | undefined {
  if (!rows.some(countsFiles)) {
    return rows.find((row) =>
      Object.entries(row.inputs ?? {}).every(([key, expected]) => sameValue(expected, params[key])),
    );
  }
  let best: PriceRow | undefined;
  let bestScore = -1;
  for (const row of rows) {
    let score = 0;
    let valid = true;
    for (const [key, expected] of Object.entries(row.inputs ?? {})) {
      const quantity = quantityOf(expected);
      if (quantity === null ? !sameValue(expected, params[key]) : quantity > countOf(params[key])) {
        valid = false;
        break;
      }
      score += quantity ?? 0;
    }
    if (valid && score > bestScore) {
      best = row;
      bestScore = score;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------

const COUNT_KEYS = [
  'samples',
  'n',
  'numberOfImages',
  'numImages',
  'numOutputs',
  'numberOfOutputs',
  'count',
  'batchSize',
  'numberOfVideos',
  'maxImages',
];
const DURATION_KEYS = ['duration', 'durationSeconds', 'length', 'seconds', 'videoLength', 'videoDuration'];

function firstNumber(params: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = Number(params[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return undefined;
}

/** The fields a run's input images go in. A mask (inputImageMask) and a markup (inputImageMarkup) are not counted. */
const INPUT_IMAGE_FIELDS = ['inputImage', 'inputImageUrl', 'inputImageMultiple', 'inputImageUrlMultiple'];

/** How many files a field sends: each entry of a list, each address in a text of addresses with commas, or one. */
function filesIn(value: unknown): number {
  if (Array.isArray(value)) return value.filter((item) => String(item ?? '').trim() !== '').length;
  const parts = String(value ?? '')
    .split(',')
    .filter((part) => part.trim() !== '');
  return parts.every((part) => /^\s*https?:\/\//i.test(part)) ? parts.length : 1;
}

/**
 * What two models leave out of a run: Kandinsky ImageSR 2.0 takes this many images at each maximum size, and Wan 2.7
 * Image makes at most 4 images while enableSequential is off.
 */
const IMAGES_TAKEN: Record<string, number> = { '2K': 100, '4K': 40, '8K': 8 };
const SEPARATE_IMAGES = 4;

/**
 * How many output files a run makes: its count setting, else one for each size in targetSizes, else one for each file
 * in `fileInputs`, else one.
 */
function outputCount(info: PriceInfo, params: Record<string, unknown>, context: QuoteContext): number {
  const asked = firstNumber(params, COUNT_KEYS);
  if (asked !== undefined) {
    const separate = params.enableSequential !== undefined && String(params.enableSequential) !== 'true';
    return Math.max(1, Math.min(Math.floor(asked), separate ? SEPARATE_IMAGES : asked));
  }
  const sizes = Array.isArray(params.targetSizes) ? params.targetSizes : String(params.targetSizes ?? '').split(/[;,]/);
  const listed = sizes.filter((size) => String(size).trim() !== '').length;
  if (listed > 0) return listed;
  const files = countFiles(info.fileInputs ?? [], params, context);
  return Math.max(1, Math.min(files, IMAGES_TAKEN[String(params.maxSize)] ?? files));
}

/** The files in these inputs, with those still being uploaded. */
function countFiles(inputs: string[], params: Record<string, unknown>, context: QuoteContext): number {
  return inputs.reduce((total, id) => total + filesIn(params[id]) + (context.uploading?.[id] ?? 0), 0);
}

/** The blocks of 1024 x 1024 pixels counted for an image whose size is not known, and the most an input image counts. */
const MOST_BLOCKS = 4;

/** The most a run priced per output megapixel can cost. The sizes of its input images are not known here. */
function mostByPixels(row: PriceRow, params: Record<string, unknown>, context: QuoteContext): number {
  const pixels = Number(params.width) * Number(params.height);
  const blocks = pixels > 0 ? Math.ceil(pixels / 1024 ** 2) : MOST_BLOCKS;
  // Input images are charged on a row that asks for some, in the last input it counts the files of.
  const [input, files] = Object.entries(row.inputs ?? {}).findLast(([, value]) => quantityOf(value) !== null) ?? [];
  const images = input && quantityOf(files) ? countFiles([input], params, context) : 0;
  const amount = row.price + (blocks - 1) * (row.priceExtra ?? 0) + images * MOST_BLOCKS * (row.priceInput ?? 0);
  return Number(amount.toFixed(12));
}

/** What a run's input images add to its price per output file. */
function inputImageNote(rate: number, images: number, files: number): string {
  const adds = `${formatUsd(rate)} to every output file.`;
  if (images === 0) return `Each input image adds ${adds}`;
  const part = `This includes ${formatUsd(rate * images * files)} for ${images}`;
  return images === 1 ? `${part} input image, which adds ${adds}` : `${part} input images. Each adds ${adds}`;
}

function runTimeQuote(info: PriceInfo): Quote {
  if (info.estimate !== undefined) {
    return {
      amount: info.estimate,
      approximate: true,
      label: `about ${formatUsd(info.estimate)}`,
      note: `Billed by run time; past runs averaged ${formatUsd(info.estimate)}.`,
    };
  }
  if (info.rate !== undefined) {
    return { approximate: true, label: `${formatUsd(info.rate)} / second`, note: 'Billed by run time.' };
  }
  return { approximate: true, label: 'by run time', note: 'Billed by run time.' };
}

function rowQuote(row: PriceRow, info: PriceInfo, params: Record<string, unknown>, context: QuoteContext): Quote {
  const price = row.price;
  const note = row.note;
  switch (row.priceMethod) {
    case 'per-run':
      return price === 0
        ? { amount: 0, approximate: false, label: 'Free', note }
        : { amount: price, approximate: false, label: formatUsd(price), note: note ?? 'Per run.' };
    case 'per-output-file': {
      const rate = row.priceInput ?? 0;
      if (price === 0 && rate === 0) return { amount: 0, approximate: false, label: 'Free', note };
      const count = outputCount(info, params, context);
      const images = countFiles(INPUT_IMAGE_FIELDS, params, context);
      const each = price + rate * images;
      const amount = Number((each * count).toFixed(12)); // to 12 decimals, as Wiro bills it
      const said =
        note ?? (count > 1 ? `${formatUsd(each)} per output file, ${count} output files.` : 'Per output file.');
      return {
        amount,
        approximate: false,
        label: formatUsd(amount),
        note: rate > 0 ? `${said} ${inputImageNote(rate, images, count)}` : said,
      };
    }
    case 'per-input-character': {
      const chars = context.promptChars ?? 0;
      if (chars === 0) return { approximate: true, label: `${formatUsd(price)} / character`, note };
      const amount = price * chars;
      return {
        amount,
        approximate: false,
        label: formatUsd(amount),
        note: note ?? `${chars.toLocaleString('en-US')} prompt characters at ${formatUsd(price)} each.`,
      };
    }
    case 'per-input-audio-second':
    case 'per-input-video-second':
      return inputLengthQuote(row, context);
    case 'per-output-video-second': {
      const length = firstNumber(params, DURATION_KEYS);
      if (length === undefined) return { approximate: true, label: `${formatUsd(price)} / video second`, note };
      const amount = price * length;
      return {
        amount,
        approximate: false,
        label: formatUsd(amount),
        note: note ?? `${length} seconds of output video at ${formatUsd(price)} per second.`,
      };
    }
    case 'per-output-megapixel':
      return {
        amount: price,
        most: mostByPixels(row, params, context),
        approximate: true,
        label: `from ${formatUsd(price)}`,
        note: note ?? `${formatUsd(price)} for an output image up to 1024 x 1024 pixels, more for larger ones.`,
      };
    case 'per-run-second':
      return { approximate: true, label: `${formatUsd(price)} / second`, note: note ?? 'Billed by run time.' };
    case 'per-total-token':
      return { approximate: true, label: 'by tokens', note: note ?? `${formatUsd(price)} per input and output token.` };
    case 'reported-price':
      return price > 0
        ? {
            amount: price,
            approximate: true,
            label: `about ${formatUsd(price)}`,
            note: note ?? 'Set when the run ends.',
          }
        : { approximate: true, label: 'set when the run ends', note: note ?? 'Set when the run ends.' };
    default:
      return { approximate: true, label: 'by run time', note: 'Billed by run time.' };
  }
}

/**
 * A price per second of input audio or video, for the length the browser
 * measured. A row's maxSeconds caps each input: its runner keeps only that much
 * of a longer one, so Wiro bills only that much.
 */
function inputLengthQuote(row: PriceRow, context: QuoteContext): Quote {
  const media = row.priceMethod === 'per-input-video-second' ? 'video' : 'audio';
  const cap = row.maxSeconds;
  const length = context.mediaSeconds;
  if (length === undefined) {
    const most = cap === undefined ? undefined : `Each input counts at most ${cap} seconds.`;
    return { approximate: true, label: `${formatUsd(row.price)} / ${media} second`, note: row.note ?? most };
  }
  const counted = cap === undefined ? length : Math.min(length, cap);
  const amount = row.price * counted;
  const said = row.note ?? `${Math.round(counted)} seconds of input ${media} at ${formatUsd(row.price)} per second.`;
  const cut =
    cap !== undefined && length > cap ? ` Only the first ${cap} seconds of each input are processed and billed.` : '';
  return { amount, approximate: true, label: `about ${formatUsd(amount)}`, note: `${said}${cut}` };
}

/** The price of a run with these parameters (catalog values filled in, see `withDefaults`), after the discount. */
export function quote(info: PriceInfo, params: Record<string, unknown>, context: QuoteContext = {}): Quote {
  if (info.discount === 100) return { amount: 0, approximate: false, label: withOffer('Free', 100) };
  const prices = afterDiscount(info);
  const row = matchingRow(prices.rows, params);
  const price = row ? rowQuote(row, prices, params, context) : runTimeQuote(prices);
  return { ...price, label: withOffer(price.label, info.discount) };
}
