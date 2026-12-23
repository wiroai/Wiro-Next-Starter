import { describe, expect, it } from 'vitest';
import { formatUsd, isLivePricing, matchingRow, parsePriceRows, quote, summaryPrice } from '@/lib/catalog/pricing';
import type { PriceRow } from '@/lib/catalog/types';

const seedance: PriceRow[] = [
  { inputs: { duration: '5', resolution: '480p' }, price: 0.05, priceMethod: 'per-run' },
  { inputs: { duration: '5', resolution: '720p' }, price: 0.11, priceMethod: 'per-run' },
  { inputs: { duration: '10', resolution: '480p' }, price: 0.1, priceMethod: 'per-run' },
];

describe('parsePriceRows', () => {
  it('reads JSON text and arrays, and skips broken rows', () => {
    expect(parsePriceRows('[{"inputs":{},"price":0.005,"priceMethod":"per-run"}]')).toEqual([
      {
        inputs: {},
        price: 0.005,
        priceMethod: 'per-run',
        note: undefined,
        priceExtra: undefined,
        priceInput: undefined,
        maxSeconds: undefined,
      },
    ]);
    expect(
      parsePriceRows([{ price: 0.015, priceMethod: 'per-input-video-second', maxSeconds: '60' }])[0]?.maxSeconds,
    ).toBe(60);
    expect(parsePriceRows([{ price: 'x', priceMethod: 'per-run' }, { price: 1 }, null])).toEqual([]);
    expect(parsePriceRows('not json')).toEqual([]);
    expect(parsePriceRows(undefined)).toEqual([]);
  });
});

describe('summaryPrice', () => {
  it.each([
    [{ rows: [{ price: 0.005, priceMethod: 'per-run' }] }, '$0.005 / run'],
    [{ rows: seedance }, 'from $0.05'],
    [{ rows: [{ price: 0.04, priceMethod: 'per-output-file' }] }, '$0.04 / output'],
    [{ rows: [{ price: 0.04, priceInput: 0.01, priceMethod: 'per-output-file' }] }, 'from $0.04'],
    [{ rows: [{ price: 0.00008, priceMethod: 'per-input-character' }] }, '$0.00008 / character'],
    [{ rows: [{ price: 0, priceMethod: 'reported-price' }] }, 'set when the run ends'],
    [{ rows: [{ price: 0.015, priceMethod: 'per-input-video-second', maxSeconds: 60 }] }, '$0.015 / video second'],
    [{ rows: [{ price: 0.0003, priceMethod: 'per-input-audio-second' }] }, '$0.0003 / audio second'],
    [{ rows: [{ price: 0.5, priceMethod: 'cpr' }] }, 'see the model page'],
    [{ rows: [], estimate: 0.0017 }, 'about $0.0017'],
    [{ rows: [], rate: 0.0006 }, '$0.0006 / second'],
    [{ rows: [{ price: 0, priceMethod: 'per-run' }] }, 'Free'],
  ])('labels %o as %s', (info, label) => {
    expect(summaryPrice(info as never).label).toBe(label);
  });

  it('sorts unknown prices last', () => {
    expect(summaryPrice({ rows: [] }).sort).toBe(Number.POSITIVE_INFINITY);
    expect(summaryPrice({ rows: seedance }).sort).toBe(0.05);
  });
});

describe('a discount', () => {
  const h3 = { rows: seedance, discount: 60 };

  it('comes off every price and is named beside it', () => {
    expect(summaryPrice(h3)).toEqual({ label: 'from $0.02 (60% off)', sort: 0.02 });
    expect(quote(h3, { duration: '5', resolution: '720p' })).toMatchObject({
      amount: 0.044,
      label: '$0.044 (60% off)',
    });
    const fee = { rows: [{ price: 0.006, priceInput: 0.01, priceMethod: 'per-output-file' }], discount: 50 };
    expect(quote(fee, { inputImage: ['a', 'b'], samples: '3' })).toEqual({
      amount: 0.039,
      approximate: false,
      label: '$0.039 (50% off)',
      note: '$0.013 per output file, 3 output files. This includes $0.03 for 2 input images. Each adds $0.005 to every output file.',
    });
    expect(quote({ rows: [], estimate: 0.0024, discount: 50 }, {}).label).toBe('about $0.0012 (50% off)');
    expect(quote({ rows: [], rate: 0.0006, discount: 50 }, {}).label).toBe('$0.0003 / second (50% off)');
    const reported = { rows: [{ price: 0, priceMethod: 'reported-price' }], discount: 50 };
    expect(summaryPrice(reported).label).toBe('set when the run ends (50% off)');
  });

  it('of 100% makes a run free, however the model is priced', () => {
    for (const info of [
      { rows: seedance },
      { rows: [{ price: 0, priceMethod: 'reported-price' }] },
      { rows: [], rate: 1 },
    ]) {
      expect(quote({ ...info, discount: 100 }, {})).toEqual({
        amount: 0,
        approximate: false,
        label: 'Free (100% off)',
      });
      expect(summaryPrice({ ...info, discount: 100 })).toEqual({ label: 'Free (100% off)', sort: 0 });
    }
  });
});

describe('matchingRow', () => {
  it('picks the first row whose values all match, comparing loosely', () => {
    expect(matchingRow(seedance, { duration: 5, resolution: '720p' })?.price).toBe(0.11);
    expect(matchingRow(seedance, { duration: '15', resolution: '480p' })).toBeUndefined();
  });

  it('picks the valid file-count row with the most files', () => {
    const rows: PriceRow[] = [
      { inputs: { inputImage: 'QUANTITY:0' }, price: 0.1, priceMethod: 'per-run' },
      { inputs: { inputImage: 'QUANTITY:1' }, price: 0.15, priceMethod: 'per-run' },
      { inputs: { inputImage: 'QUANTITY:3' }, price: 0.2, priceMethod: 'per-run' },
    ];
    expect(matchingRow(rows, {})?.price).toBe(0.1);
    expect(matchingRow(rows, { inputImage: ['a', 'b'] })?.price).toBe(0.15);
    expect(matchingRow(rows, { inputImage: ['a', 'b', 'c', 'd'] })?.price).toBe(0.2);
  });
});

describe('quote', () => {
  it('prices a run per run, per output file and per second of output video', () => {
    expect(quote({ rows: seedance }, { duration: '5', resolution: '480p' })).toMatchObject({
      amount: 0.05,
      approximate: false,
      label: '$0.05',
    });
    expect(quote({ rows: [{ price: 0.04, priceMethod: 'per-output-file' }] }, { maxImages: '3' })).toMatchObject({
      amount: 0.12,
    });
    expect(
      quote({ rows: [{ price: 0.1, priceMethod: 'per-output-video-second' }] }, { durationSeconds: '8' }),
    ).toMatchObject({ amount: 0.8, label: '$0.80' });
  });

  it('adds the price per input image to every output file', () => {
    // Output files x (price + input images x priceInput), as Wiro bills it.
    const charge = (price: number, priceInput: number | undefined, params: Record<string, unknown>) =>
      quote({ rows: [{ inputs: {}, price, priceInput, priceMethod: 'per-output-file' }] }, { prompt: 'a', ...params })
        .amount;
    const sixteen = Array.from({ length: 16 }, (_, index) => `${index}.png`);
    expect(charge(0.006, 0.01, { samples: '1' })).toBe(0.006);
    expect(charge(0.006, 0.01, { inputImage: ['a.png'], samples: '1' })).toBe(0.016);
    expect(charge(0.006, 0.01, { inputImage: ['a.png', 'b.png'], samples: 3 })).toBe(0.078);
    expect(charge(0.05, 0.01, { inputImage: ['a.png'], n: '4' })).toBe(0.24);
    expect(charge(0.211, 0.01, { inputImage: sixteen, samples: '10' })).toBe(3.71);
    expect(charge(0.006, 0.01, { inputImage: ['a.png'], samples: '2.9' })).toBe(0.032);
    // A mask and a markup are not counted, nor are blank entries. The same image twice is two.
    const masked = { inputImage: ['a.png'], inputImageMask: ['m.png'], inputImageMarkup: ['k.png'], samples: '2' };
    expect(charge(0.025, 0.01, masked)).toBe(0.07);
    expect(charge(0.025, 0.01, { inputImage: ['', ' ', 'a.png'], samples: '1' })).toBe(0.035);
    expect(charge(0.025, 0.01, { inputImage: ['a.png', 'a.png'], samples: '1' })).toBe(0.045);
    // Outside a list, one address is one image, and several with commas are that many.
    expect(charge(0.025, 0.01, { inputImage: 'https://x.test/1.png', samples: '2' })).toBe(0.07);
    const urls = 'https://x.test/1.png,https://x.test/2.png';
    expect(charge(0.025, 0.01, { inputImage: ['a.png'], inputImageUrl: urls, samples: '1' })).toBe(0.055);
    // Without priceInput the images cost nothing. With maxImages it is the most the run can cost.
    expect(charge(0.03, undefined, { inputImage: ['a.png', 'b.png'], samples: '2' })).toBe(0.06);
    expect(charge(0.03, 0.01, { inputImage: ['a.png'], maxImages: '4' })).toBe(0.16);
  });

  it('counts the output files a run makes', () => {
    const rows = [{ inputs: {}, price: 0.059, priceMethod: 'per-output-file' }];
    const three = { inputImage: ['a', 'b', 'c'] };
    // One for each size.
    expect(quote({ rows }, { ...three, targetSizes: '1024x1024;1920x1080;1080x1920' }).amount).toBe(0.177);
    expect(quote({ rows }, { targetSizes: '1200x628, 1080x1080,' }).amount).toBe(0.118);
    expect(quote({ rows }, { targetSizes: ['1200x628'] }).amount).toBe(0.059);
    // One for each file in the inputs of a model without a prompt, those still uploading included.
    const converter = { rows, fileInputs: ['inputImage'] };
    expect(quote(converter, three).amount).toBe(0.177);
    expect(quote(converter, { inputImage: ['a'] }, { uploading: { inputImage: 1 } }).amount).toBe(0.118);
    expect(quote(converter, {}).amount).toBe(0.059);
    expect(quote({ rows }, three).amount).toBe(0.059);
    // Kandinsky ImageSR 2.0 takes 8 images at 8K, and Wan 2.7 Image makes at most 4 separate images.
    const ten = { inputImage: Array.from({ length: 10 }, (_, index) => `${index}.png`) };
    expect(quote(converter, { ...ten, maxSize: '8K' }).amount).toBe(0.472);
    expect(quote(converter, { ...ten, maxSize: '4K' }).amount).toBe(0.59);
    expect(quote({ rows }, { samples: '6', enableSequential: 'false' }).amount).toBe(0.236);
    expect(quote({ rows }, { samples: '6', enableSequential: 'true' }).amount).toBe(0.354);
  });

  it('says what the input images add, files still uploading included', () => {
    const info = { rows: [{ inputs: {}, price: 0.013, priceInput: 0.01, priceMethod: 'per-output-file' }] };
    expect(quote(info, { samples: '1' })).toEqual({
      amount: 0.013,
      approximate: false,
      label: '$0.013',
      note: 'Per output file. Each input image adds $0.01 to every output file.',
    });
    expect(quote(info, { inputImage: ['https://x.test/1.png'] })).toMatchObject({
      label: '$0.023',
      note: 'Per output file. This includes $0.01 for 1 input image, which adds $0.01 to every output file.',
    });
    const two = {
      label: '$0.099',
      note: '$0.033 per output file, 3 output files. This includes $0.06 for 2 input images. Each adds $0.01 to every output file.',
    };
    expect(quote(info, { inputImage: ['a', 'b'], samples: '3' })).toMatchObject(two);
    // One is stored and one is on its way, with a mask.
    const uploading = { inputImage: 1, inputImageMask: 1 };
    expect(quote(info, { inputImage: ['a'], samples: '3' }, { uploading })).toMatchObject(two);
    expect(quote({ rows: [{ ...info.rows[0], note: 'One picture.' }] }, {}).note).toBe(
      'One picture. Each input image adds $0.01 to every output file.',
    );
  });

  it('prices text by its length and audio by its seconds when known', () => {
    const perChar = { rows: [{ price: 0.00008, priceMethod: 'per-input-character' }] };
    expect(quote(perChar, {}, { promptChars: 250 })).toMatchObject({ amount: 0.02 });
    expect(quote(perChar, {}).label).toBe('$0.00008 / character');
    expect(quote(perChar, {}).amount).toBeUndefined();
    const perSecond = { rows: [{ price: 0.0001, priceMethod: 'per-input-audio-second' }] };
    expect(quote(perSecond, {}, { mediaSeconds: 60 })).toMatchObject({
      approximate: true,
      label: 'about $0.006',
      note: '60 seconds of input audio at $0.0001 per second.',
    });
  });

  it('prices input video by its seconds, each input at most maxSeconds', () => {
    const vsr: PriceRow[] = [
      { inputs: { resolution: '720p' }, price: 0.015, priceMethod: 'per-input-video-second', maxSeconds: 60 },
      { inputs: { resolution: '1080p' }, price: 0.025, priceMethod: 'per-input-video-second', maxSeconds: 60 },
    ];
    expect(quote({ rows: vsr }, { resolution: '1080p' })).toEqual({
      approximate: true,
      label: '$0.025 / video second',
      note: 'Each input counts at most 60 seconds.',
    });
    expect(quote({ rows: vsr }, { resolution: '720p' }, { mediaSeconds: 20 })).toMatchObject({
      approximate: true,
      label: 'about $0.30',
      note: '20 seconds of input video at $0.015 per second.',
    });
    const long = quote({ rows: vsr }, { resolution: '720p' }, { mediaSeconds: 300 });
    expect(long.amount).toBeCloseTo(0.9, 10);
    expect(long.note).toBe(
      '60 seconds of input video at $0.015 per second. Only the first 60 seconds of each input are processed and billed.',
    );
  });

  it('says the most a run priced by image size can cost', () => {
    const row = { price: 0.03, priceExtra: 0.02, priceInput: 0.015, priceMethod: 'per-output-megapixel' };
    const most = (params: Record<string, unknown>, inputs: PriceRow['inputs'] = { inputImage: 'QUANTITY:1' }) =>
      quote({ rows: [{ ...row, inputs }] }, params).most;
    const one = { inputImage: ['a'] };
    expect(most({ ...one, width: '1024', height: '1024' })).toBe(0.09);
    expect(most({ ...one, width: '1025', height: '1024' })).toBe(0.11);
    expect(most({ inputImage: ['a', 'b'], width: 2048, height: 2048 })).toBe(0.21);
    expect(most(one)).toBe(0.15); // no size set: 4 blocks
    expect(most({ ...one, width: '0', height: '0' })).toBe(0.15);
    // Input images count only on a row that asks for some.
    expect(most({ ...one, width: '1024', height: '1024' }, {})).toBe(0.03);
    expect(most({ ...one, width: '1024', height: '1024' }, { inputImage: 'QUANTITY:0' })).toBe(0.03);
    expect(quote({ rows: [row], discount: 50 }, {}).most).toBe(0.045);
  });

  it('bills an old price-method id by run time', () => {
    for (const old of [
      'cpr',
      'cps',
      'cpo',
      'cpt',
      'cp-pixel',
      'cp-promptlength',
      'cp-audiosecondslength',
      'cp-outputVideoLength',
      'cp-realtimeturn',
      'cp-readoutput',
      'cp',
      'cp-request',
      'cp-image',
      'cp-frame',
      'cp-byte',
    ]) {
      expect(quote({ rows: [{ price: 0.5, priceMethod: old }] }, {}), old).toMatchObject({ label: 'by run time' });
      expect(isLivePricing({ rows: [{ price: 0.5, priceMethod: old }] }), old).toBe(false);
    }
    expect(isLivePricing({ rows: [{ price: 0, priceMethod: 'per-realtime-turn' }] })).toBe(true);
  });

  it('falls back to run time when no row matches', () => {
    expect(quote({ rows: seedance, estimate: 0.07 }, { duration: '99' })).toMatchObject({
      amount: 0.07,
      label: 'about $0.07',
    });
    expect(quote({ rows: [] }, {}).label).toBe('by run time');
    expect(quote({ rows: [] }, {}).amount).toBeUndefined();
  });
});

describe('formatUsd', () => {
  it.each([
    [0, '$0'],
    [0.005, '$0.005'],
    [0.05, '$0.05'],
    [0.2, '$0.20'],
    [1.5, '$1.50'],
    [0.00008, '$0.00008'],
    [0.0017349, '$0.0017'],
  ])('formats %s as %s', (amount, text) => {
    expect(formatUsd(amount)).toBe(text);
  });
});
