// lib/models.ts
import 'server-only';

/** One row of a model's price list, after its discount. `inputs` is empty when one price fits every setting. */
export type PriceRow = {
  price: number;
  priceMethod: string;
  inputs?: Record<string, unknown>;
  note?: string;
  /** On a `per-output-file` row: what each input image adds to every output file. */
  priceInput?: number;
};

export type ModelSummary = { id: string; title: string; prices: PriceRow[] };

type ToolItem = {
  cleanslugowner?: string;
  cleanslugproject?: string;
  title?: string;
  dynamicprice?: unknown;
  discount?: number | string | null;
};

// What one `price` buys. per-realtime-turn and reported-price rows are charged by usage instead: their
// `price` is a placeholder and their `note` gives the rates. Any other method bills per second of run time.
const PER: Record<string, string> = {
  'per-run': 'per run',
  'per-run-second': 'per second of run time',
  'per-output-file': 'per output file',
  'per-total-token': 'per input and output token',
  'per-output-megapixel': 'per output megapixel',
  'per-input-character': 'per prompt character',
  'per-input-audio-second': 'per second of input audio',
  'per-input-video-second': 'per second of input video',
  'per-output-video-second': 'per second of output video',
};

/** Tool/List and Tool/Detail are public: they need no key. */
async function catalog<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`https://api.wiro.ai/v1${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await response.json()) as T;
}

/** `dynamicprice` is an array in Tool/Detail and JSON text in Tool/List. `discount` is the percent that comes off it. */
function parsePrices({ dynamicprice, discount }: ToolItem = {}): PriceRow[] {
  const rows: unknown = typeof dynamicprice === 'string' ? JSON.parse(dynamicprice || '[]') : dynamicprice;
  if (!Array.isArray(rows)) return [];
  const pay = (amount: number) => Number((amount * (1 - Number(discount ?? 0) / 100)).toFixed(12));
  return (rows as PriceRow[]).map((row) => ({
    ...row,
    price: pay(row.price),
    ...(row.priceInput ? { priceInput: pay(row.priceInput) } : {}),
  }));
}

/** Searches the catalog, optionally within categories such as "text-to-image" or "text-to-speech". */
export async function findModels(search: string, categories: string[] = []): Promise<ModelSummary[]> {
  const { tool = [] } = await catalog<{ tool?: ToolItem[] }>('/Tool/List', {
    search,
    categories,
    start: '0',
    limit: '20',
    summary: true,
    hideworkflows: true,
  });
  return tool.map((item) => ({
    id: `${item.cleanslugowner}/${item.cleanslugproject}`,
    title: item.title ?? '',
    prices: parsePrices(item),
  }));
}

/** One model's price list, from Tool/Detail, which also lists its inputs in `parameters[].items[]`. */
export async function getPrices(model: string): Promise<PriceRow[]> {
  const [slugowner, slugproject] = model.split('/');
  const { tool } = await catalog<{ tool?: ToolItem[] }>('/Tool/Detail', { slugowner, slugproject });
  return parsePrices(tool?.[0]);
}

/** The row for the settings you will send: one whose inputs all match, or else the row without inputs. */
export function priceFor(prices: PriceRow[], params: Record<string, unknown>): PriceRow | undefined {
  const matches = (row: PriceRow) =>
    Object.entries(row.inputs ?? {}).every(([key, value]) => String(params[key]) === String(value));
  return (
    prices.find((row) => Object.keys(row.inputs ?? {}).length > 0 && matches(row)) ??
    prices.find((row) => Object.keys(row.inputs ?? {}).length === 0)
  );
}

/** "$0.005 per run", "$0.00008 per prompt character"; a price charged by usage shows its rates. */
export function priceLabel(row: PriceRow): string {
  if (!PER[row.priceMethod]) return row.note ?? 'set when the run ends';
  const label = `$${row.price} ${PER[row.priceMethod]}`;
  if (row.priceMethod !== 'per-output-file' || !row.priceInput) return label;
  return `${label}, plus $${row.priceInput} per input image, on every output file`;
}
