import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { getPrices, priceFor, priceLabel } from '@/skills/wiro-nextjs/examples/lib/models';
import { priceThenRun } from '@/skills/wiro-nextjs/examples/starter/price-then-run';
import { headersOf, jsonResponse, routeFetch, toolItem } from './helpers';

/**
 * The agent skill in skills/wiro-nextjs shows its code inline in SKILL.md. Each
 * block is also a file in examples/, which `npm run typecheck` checks against the
 * starter's code. This test keeps the two copies the same.
 */

const SKILL_DIR = join(process.cwd(), 'skills', 'wiro-nextjs');
const EXAMPLES_DIR = join(SKILL_DIR, 'examples');
const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');

function exampleFiles(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? exampleFiles(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

/** Code blocks whose first line names their example file, such as `// lib/wiro.ts`. */
const blocks = [...skill.matchAll(/```tsx?\n(\/\/ (\S+)\n[\s\S]*?)```/g)].map((match) => ({
  path: match[2],
  code: match[1],
}));

describe('wiro-nextjs agent skill', () => {
  it('has the frontmatter skills.sh reads', () => {
    const frontmatter = skill.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
    expect(frontmatter).toMatch(/^name: wiro-nextjs$/m);
    expect(frontmatter).toMatch(/^description: .{100,1024}$/m);
  });

  it('shows every example file once', () => {
    expect(blocks.map((block) => block.path).sort()).toEqual(exampleFiles(EXAMPLES_DIR).sort());
  });

  it.each(blocks)('shows $path exactly as the file is', ({ path, code }) => {
    expect(code).toBe(readFileSync(join(EXAMPLES_DIR, path), 'utf8'));
  });
});

describe("the skill's price helpers", () => {
  const items = [
    { id: 'prompt', type: 'textarea', required: true, defaultvalue: 'A neon sign' },
    { id: 'inputImage', type: 'combinefileinput', defaultvalue: 'https://cdn.wiro.ai/sample.jpg' },
    { id: 'resolution', type: 'select', value: '720p', defaultvalue: '720p' },
    { id: 'samples', type: 'number', defaultvalue: '1' },
  ];
  /** The price label of a model with these rows, for these settings. */
  async function label(dynamicprice: unknown, params: Record<string, unknown>, discount: number | null = null) {
    vi.stubEnv('WIRO_API_KEY', 'test-key');
    routeFetch((call) => {
      const own = headersOf(call).get('x-api-key') === 'test-key' ? discount : null;
      return jsonResponse({ result: true, tool: [toolItem({ dynamicprice, discount: own, parameters: [{ items }] })] });
    });
    const row = priceFor(await getPrices('pruna/p-image'), params);
    return row && priceLabel(row);
  }

  it("match the model's defaults for the settings left out", async () => {
    const video = [
      { inputs: { resolution: '720p' }, price: 0.07, priceMethod: 'per-output-video-second' },
      { inputs: {}, price: 0.035, priceMethod: 'per-output-video-second' },
    ];
    expect(await label(video, {})).toBe('$0.07 per second of output video');
    expect(await label(video, { resolution: undefined })).toBe('$0.07 per second of output video');
    expect(await label(video, { resolution: '480p' })).toBe('$0.035 per second of output video');
  });

  it('count the input images a row asks for, never the sample image', async () => {
    const edit = [
      { inputs: { inputImage: 'QUANTITY:1', samples: '1' }, price: 0.05, priceMethod: 'per-run' },
      { inputs: { inputImage: 'QUANTITY:3', samples: '1' }, price: 0.07, priceMethod: 'per-run' },
      { inputs: { samples: '1' }, price: 0.03, priceMethod: 'per-run' },
    ];
    expect(await label(edit, { prompt: 'a cat' })).toBe('$0.03 per run');
    expect(await label(edit, { inputImage: ['a', 'b'] })).toBe('$0.05 per run');
    expect(await label(edit, { inputImage: ['a', 'b', 'c'] })).toBe('$0.07 per run');
  });

  it("take off the account's own discount, and say Free at 100%", async () => {
    const run = [{ inputs: {}, price: 0.12, priceMethod: 'per-run' }];
    expect(await label(run, {}, 20)).toBe('$0.096 per run');
    const tokens = [{ inputs: {}, price: 0, priceMethod: 'reported-price', note: '$0.10 per million input tokens' }];
    expect(await label(tokens, {})).toBe('$0.10 per million input tokens');
    expect(await label(tokens, {}, 100)).toBe('Free');
    expect(await label(null, {}, 100)).toBe('Free');
  });

  it('stop a run that can cost more than the limit', async () => {
    vi.stubEnv('WIRO_API_KEY', 'test-key');
    const dynamicprice = [{ inputs: {}, price: 0.03, priceExtra: 0.03, priceMethod: 'per-output-megapixel' }];
    routeFetch((call) =>
      jsonResponse(
        call.url.endsWith('/Tool/Detail')
          ? { result: true, tool: [toolItem({ cleanslugproject: 'by-size', dynamicprice })] }
          : { result: true, socketaccesstoken: 'tok_abc123' },
      ),
    );
    await expect(priceThenRun('pruna/by-size', { prompt: 'x' }, 0.05)).rejects.toThrow('up to $0.12');
    await expect(priceThenRun('pruna/by-size', { prompt: 'x' }, 0.12)).resolves.toMatchObject({ token: 'tok_abc123' });
  });
});
