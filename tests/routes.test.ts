import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as configGet } from '@/app/api/config/route';
import { GET as modelGet } from '@/app/api/models/[owner]/[project]/route';
import { GET as modelsGet } from '@/app/api/models/route';
import { POST as runPost } from '@/app/api/runs/route';
import { GET as taskGet } from '@/app/api/tasks/[token]/route';
import { POST as uploadPost } from '@/app/api/uploads/route';
import { bodyOf, headersOf, jsonRequest, jsonResponse, routeFetch, toolItem } from './helpers';

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  connection: async () => undefined,
}));

beforeEach(() => {
  vi.stubEnv('WIRO_API_KEY', 'test-key');
  vi.stubEnv('WIRO_API_SECRET', '');
  vi.stubEnv('MAX_RUN_PRICE', '');
});

const RUNS = 'http://localhost/api/runs';

const seedance = toolItem({
  cleanslugowner: 'bytedance',
  cleanslugproject: 'seedance-v1-pro-fast',
  title: 'Seedance V1 Pro Fast',
  categories: ['text-to-video', 'image-to-video'],
  dynamicprice: [
    { inputs: { duration: '5', resolution: '480p' }, price: 0.05, priceMethod: 'per-run' },
    { inputs: { duration: '10', resolution: '480p' }, price: 0.1, priceMethod: 'per-run' },
    { inputs: { duration: '5', resolution: '1080p' }, price: 0.24, priceMethod: 'per-run' },
  ],
  parameters: [
    {
      title: 'Inputs',
      items: [
        {
          id: 'inputImage',
          type: 'combinefileinput',
          label: 'Input Image',
          defaultvalue: 'https://cdn.wiro.ai/uploads/sampleinputs/s.jpg',
        },
        { id: 'prompt', type: 'textarea', label: 'Prompt', defaultvalue: 'A sample' },
        {
          id: 'resolution',
          type: 'select',
          label: 'Resolution',
          required: true,
          defaultvalue: '480p',
          options: [{ value: '480p' }, { value: '1080p' }],
        },
        {
          id: 'duration',
          type: 'select',
          label: 'Duration',
          required: true,
          defaultvalue: '5',
          options: [{ value: '5' }, { value: '10' }],
        },
      ],
    },
  ],
});

const flux = toolItem({
  cleanslugowner: 'black-forest-labs',
  cleanslugproject: 'flux-2-pro',
  dynamicprice: [
    { inputs: { inputImage: 'QUANTITY:0' }, price: 0.03, priceExtra: 0.015, priceMethod: 'per-output-megapixel' },
    {
      inputs: { inputImage: 'QUANTITY:1' },
      price: 0.03,
      priceExtra: 0.015,
      priceInput: 0.015,
      priceMethod: 'per-output-megapixel',
    },
  ],
  parameters: [
    {
      items: [
        { id: 'inputImage', type: 'combinefileinput', label: 'Input Images' },
        { id: 'prompt', type: 'textarea', label: 'Prompt', required: true },
        { id: 'width', type: 'number', label: 'Width', defaultvalue: '1024' },
        { id: 'height', type: 'number', label: 'Height', defaultvalue: '1024' },
      ],
    },
  ],
});

/** Answers Tool/Detail with the Seedance item and Run with a task. */
function wiroApi(
  run: () => Response = () => jsonResponse({ result: true, taskid: '12345', socketaccesstoken: 'tok_abc123' }),
) {
  return routeFetch((call) => {
    if (call.url.endsWith('/Tool/Detail')) return jsonResponse({ result: true, tool: [seedance] });
    if (call.url.includes('/Run/')) return run();
    throw new Error(`Unexpected fetch to ${call.url}`);
  });
}

describe('POST /api/runs', () => {
  it('checks the values against the model, starts the task and returns only its token and price', async () => {
    const calls = wiroApi();
    const response = await runPost(
      jsonRequest(RUNS, {
        model: 'bytedance/seedance-v1-pro-fast',
        values: {
          prompt: 'A paper boat',
          inputImage: ['https://cdn1.wiro.ai/a.png'],
          resolution: '480p',
          duration: '10',
          extra: 'x',
        },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ token: 'tok_abc123', price: '$0.10' });
    const run = calls.find((call) => call.url.includes('/Run/'))!;
    expect(run.url).toBe('https://api.wiro.ai/v1/Run/bytedance/seedance-v1-pro-fast');
    expect(headersOf(run).get('x-api-key')).toBe('test-key');
    expect(bodyOf(run)).toEqual({
      prompt: 'A paper boat',
      inputImage: ['https://cdn1.wiro.ai/a.png'],
      resolution: '480p',
      duration: '10',
    });
  });

  it('refuses values the model does not accept, before anything runs', async () => {
    const calls = wiroApi();
    const response = await runPost(
      jsonRequest(RUNS, { model: 'bytedance/seedance-v1-pro-fast', values: { prompt: 'x', resolution: '8k' } }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'Resolution can\'t be "8k".' });
    expect(calls.some((call) => call.url.includes('/Run/'))).toBe(false);
  });

  it('keeps runs under MAX_RUN_PRICE', async () => {
    vi.stubEnv('MAX_RUN_PRICE', '0.1');
    const calls = wiroApi();
    const response = await runPost(
      jsonRequest(RUNS, { model: 'bytedance/seedance-v1-pro-fast', values: { prompt: 'x', resolution: '1080p' } }),
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringMatching(/\$0\.24, more than .* \$0\.10/),
    });
    expect(calls.some((call) => call.url.includes('/Run/'))).toBe(false);

    const allowed = await runPost(
      jsonRequest(RUNS, { model: 'bytedance/seedance-v1-pro-fast', values: { prompt: 'x', resolution: '480p' } }),
    );
    expect(allowed.status).toBe(200);
  });

  it('counts the price of each input image against MAX_RUN_PRICE', async () => {
    vi.stubEnv('MAX_RUN_PRICE', '0.05');
    const model = toolItem({
      cleanslugproject: 'edit',
      dynamicprice: [{ inputs: {}, price: 0.02, priceInput: 0.01, priceMethod: 'per-output-file' }],
      parameters: [
        {
          items: [
            { id: 'inputImage', type: 'combinefileinput', label: 'Input Images' },
            { id: 'samples', type: 'number', label: 'Number of Images', required: true, defaultvalue: '1' },
          ],
        },
      ],
    });
    const calls = routeFetch((call) =>
      jsonResponse(
        call.url.endsWith('/Tool/Detail')
          ? { result: true, tool: [model] }
          : { result: true, taskid: '1', socketaccesstoken: 'tok_abc123' },
      ),
    );
    const values = { inputImage: ['https://x.test/1.png'] };
    const allowed = await runPost(jsonRequest(RUNS, { model: 'pruna/edit', values }));
    await expect(allowed.json()).resolves.toEqual({ token: 'tok_abc123', price: '$0.03' });

    calls.length = 0;
    const refused = await runPost(jsonRequest(RUNS, { model: 'pruna/edit', values: { ...values, samples: '2' } }));
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toEqual({
      error: "This run costs $0.06, more than this app's limit of $0.05 per run.",
    });
    expect(calls.some((call) => call.url.includes('/Run/'))).toBe(false);
  });

  it("takes the account's own discount off before it checks MAX_RUN_PRICE", async () => {
    vi.stubEnv('MAX_RUN_PRICE', '0.10');
    routeFetch((call) => {
      if (call.url.includes('/Run/')) return jsonResponse({ result: true, socketaccesstoken: 'tok_abc123' });
      const discount = headersOf(call).get('x-api-key') === 'test-key' ? 20 : null;
      const dynamicprice = [{ inputs: {}, price: 0.12, priceMethod: 'per-run' }];
      return jsonResponse({
        result: true,
        tool: [toolItem({ cleanslugproject: 'own-offer', discount, dynamicprice })],
      });
    });
    const response = await runPost(jsonRequest(RUNS, { model: 'pruna/own-offer', values: { prompt: 'x' } }));
    await expect(response.json()).resolves.toEqual({ token: 'tok_abc123', price: '$0.096 (20% off)' });
  });

  it('checks the most a run priced by image size can cost against MAX_RUN_PRICE', async () => {
    const calls = routeFetch((call) =>
      jsonResponse(
        call.url.endsWith('/Tool/Detail')
          ? { result: true, tool: [flux] }
          : { result: true, taskid: '1', socketaccesstoken: 'tok_abc123' },
      ),
    );
    const run = async (limit: string, values: Record<string, unknown>) => {
      vi.stubEnv('MAX_RUN_PRICE', limit);
      const body = { model: 'black-forest-labs/flux-2-pro', values: { prompt: 'x', ...values } };
      return (await runPost(jsonRequest(RUNS, body))).json();
    };
    const image = { inputImage: ['https://x.test/2048.png'] };
    // 1024 x 1024 with an input image of up to 4 blocks: 0.03 + 4 x 0.015.
    expect(await run('0.05', image)).toEqual({
      error: "This run can cost up to $0.09, more than this app's limit of $0.05 per run.",
    });
    expect(calls.some((call) => call.url.includes('/Run/'))).toBe(false);
    expect(await run('0.09', image)).toEqual({ token: 'tok_abc123', price: 'from $0.03' });
    expect(await run('0.05', {})).toEqual({ token: 'tok_abc123', price: 'from $0.03' });
    expect(await run('0.05', { width: '2048', height: '2048' })).toHaveProperty('error');
    expect(await run('', { ...image, width: '2048', height: '2048' })).toHaveProperty('token');
  });

  it('refuses models without a fixed price when MAX_RUN_PRICE is set', async () => {
    vi.stubEnv('MAX_RUN_PRICE', '1');
    routeFetch(() =>
      jsonResponse({ result: true, tool: [toolItem({ cleanslugproject: 'by-time', dynamicprice: null })] }),
    );
    const response = await runPost(jsonRequest(RUNS, { model: 'pruna/by-time', values: { prompt: 'x' } }));
    expect(response.status).toBe(403);
  });

  it('says which required inputs are missing', async () => {
    routeFetch(() => jsonResponse({ result: true, tool: [toolItem({ cleanslugproject: 'needs-prompt' })] }));
    const response = await runPost(jsonRequest(RUNS, { model: 'pruna/needs-prompt', values: {} }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'Fill in Prompt first.' });
  });

  it('answers 404 for a model the catalog does not have', async () => {
    routeFetch(() => jsonResponse({ result: false, errors: [{ message: 'slug-owner-project-not-exist' }] }));
    const response = await runPost(jsonRequest(RUNS, { model: 'nobody/nothing', values: {} }));
    expect(response.status).toBe(404);
  });

  it('refuses a body that is not valid', async () => {
    routeFetch(() => jsonResponse({}));
    expect((await runPost(jsonRequest(RUNS, '{not json'))).status).toBe(400);
    expect((await runPost(jsonRequest(RUNS, { model: 'a/b', values: { x: { nested: true } } }))).status).toBe(400);
  });

  it('says when the key is missing', async () => {
    vi.stubEnv('WIRO_API_KEY', '');
    wiroApi();
    const response = await runPost(
      jsonRequest(RUNS, { model: 'bytedance/seedance-v1-pro-fast', values: { prompt: 'x' } }),
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringMatching(/WIRO_API_KEY/) });
  });

  it('passes on a low balance as 402', async () => {
    wiroApi(() => jsonResponse({ result: false, errors: [{ code: 97, message: 'Insufficient balance' }] }));
    const response = await runPost(
      jsonRequest(RUNS, { model: 'bytedance/seedance-v1-pro-fast', values: { prompt: 'x' } }),
    );
    expect(response.status).toBe(402);
  });
});

describe('GET /api/models', () => {
  it('lists categories, with prices that no shared cache keeps for the next key', async () => {
    routeFetch(() => jsonResponse({ result: true, total: 1, tool: [toolItem({ cleanslugproject: 'listed' })] }));
    const response = await modelsGet(new Request('http://localhost/api/models?categories=route-test-category'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    expect(body.models[0]).toMatchObject({ id: 'pruna/listed', price: '$0.005 / run' });
  });

  it('refuses requests without categories or with odd ones', async () => {
    routeFetch(() => jsonResponse({}));
    expect((await modelsGet(new Request('http://localhost/api/models'))).status).toBe(400);
    expect((await modelsGet(new Request('http://localhost/api/models?categories=../x'))).status).toBe(400);
  });
});

describe('GET /api/models/[owner]/[project]', () => {
  it('returns the model, or 404', async () => {
    routeFetch((call) =>
      bodyOf(call).slugproject === 'gone'
        ? jsonResponse({ result: false, errors: [{ message: 'slug-owner-project-not-exist' }] })
        : jsonResponse({ result: true, tool: [toolItem({ cleanslugproject: 'route-detail' })] }),
    );
    const ok = await modelGet(new Request('http://localhost/x'), {
      params: Promise.resolve({ owner: 'pruna', project: 'route-detail' }),
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Cache-Control')).toBe('no-store');
    expect((await ok.json()).model.params).toHaveLength(2);
    const missing = await modelGet(new Request('http://localhost/x'), {
      params: Promise.resolve({ owner: 'pruna', project: 'gone' }),
    });
    expect(missing.status).toBe(404);
  });
});

describe('POST /api/uploads', () => {
  function upload(file?: File) {
    const form = new FormData();
    if (file) form.append('file', file);
    return uploadPost(new Request('http://localhost/api/uploads', { method: 'POST', body: form }));
  }

  it('stores the file with Wiro AI and returns its URL', async () => {
    const calls = routeFetch(() =>
      jsonResponse({
        result: true,
        list: [{ url: 'https://cdn1.wiro.ai/u/photo.png', name: 'photo.png', contenttype: 'image/png', size: '4' }],
      }),
    );
    const response = await upload(new File([new Uint8Array([1, 2, 3, 4])], 'my photo.png', { type: 'image/png' }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      file: { url: 'https://cdn1.wiro.ai/u/photo.png', name: 'photo.png', contentType: 'image/png', size: 4 },
    });
    expect(calls[0].url).toBe('https://api.wiro.ai/v1/File/Upload');
    expect(headersOf(calls[0]).get('x-api-key')).toBe('test-key');
    expect(calls[0].init.body).toBeInstanceOf(FormData);
  });

  it('refuses no file, an empty file, other file types and files over the limit', async () => {
    vi.stubEnv('MAX_UPLOAD_MB', '0.000001');
    const calls = routeFetch(() => jsonResponse({}));
    expect((await upload()).status).toBe(400);
    expect((await upload(new File([], 'empty.png', { type: 'image/png' }))).status).toBe(400);
    expect((await upload(new File(['x'], 'a.exe', { type: 'application/x-msdownload' }))).status).toBe(415);
    expect((await upload(new File([new Uint8Array(10)], 'big.png', { type: 'image/png' }))).status).toBe(413);
    expect(calls).toHaveLength(0);
  });
});

describe('GET /api/config', () => {
  it('tells the page the limits, never the key', async () => {
    vi.stubEnv('MAX_RUN_PRICE', '0.25');
    const body = await (await configGet()).json();
    expect(body).toEqual({ maxRunPrice: 0.25, maxUploadMb: 25, keySet: true });
    expect(JSON.stringify(body)).not.toContain('test-key');
  });
});

describe('GET /api/tasks/[token]', () => {
  const context = (token: string) => ({ params: Promise.resolve({ token }) });

  it('returns the task stage and outputs, never the task id', async () => {
    const calls = routeFetch(() =>
      jsonResponse({
        result: true,
        tasklist: [
          {
            id: '12345',
            status: 'task_postprocess_end',
            pexit: '0',
            totalcost: '0.05',
            elapsedseconds: '35.0000',
            outputs: [{ name: '0.mp4', contenttype: 'video/mp4', url: 'https://cdn1.wiro.ai/x/0.mp4' }],
          },
        ],
      }),
    );
    const response = await taskGet(new Request('http://localhost/api/tasks/tok_abc123'), context('tok_abc123'));

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    expect(body).toMatchObject({ stage: 'done', done: true, cost: 0.05, seconds: 35 });
    expect(body.outputs[0]).toMatchObject({ kind: 'video' });
    expect(body).not.toHaveProperty('id');
    expect(bodyOf(calls[0])).toEqual({ tasktoken: 'tok_abc123' });
  });

  it('waits for the charge of a model with a discount, and for no other', async () => {
    const task = {
      status: 'task_postprocess_end',
      pexit: '0',
      totalcost: '0.05',
      modelslugowner: 'bytedance',
      outputs: [{ name: '0.mp4', contenttype: 'video/mp4', url: 'https://cdn1.wiro.ai/x/0.mp4' }],
    };
    let ended = {};
    /** The cost the browser gets, and how often the task was read. */
    const read = async (modelslugproject: string, own: number | null, ...charges: (string | null)[]) => {
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      const calls = routeFetch((call) => {
        if (call.url.endsWith('/Task/Detail')) {
          const chargedcost = charges.shift() ?? null;
          return jsonResponse({ result: true, tasklist: [{ ...task, ...ended, modelslugproject, chargedcost }] });
        }
        // The discount is the account's own: only its key sees it.
        const discount = headersOf(call).get('x-api-key') === 'test-key' ? own : null;
        return jsonResponse({ result: true, tool: [{ ...seedance, cleanslugproject: modelslugproject, discount }] });
      });
      const response = taskGet(new Request('http://localhost/api/tasks/tok_abc123'), context('tok_abc123'));
      await vi.advanceTimersByTimeAsync(10_000);
      const { cost } = (await (await response).json()) as { cost: number };
      vi.useRealTimers();
      return [cost, calls.filter((call) => call.url.endsWith('/Task/Detail')).length];
    };
    expect(await read('offer', 60, null, null, '0.02')).toEqual([0.02, 3]);
    expect(await read('offer', 60)).toEqual([0.05, 6]); // the list price when the charge does not come in time
    expect(await read('free', 100, '0')).toEqual([0, 1]);
    expect(await read('plain', null, null, '0.05')).toEqual([0.05, 1]);
    ended = { pexit: '1', outputs: [] };
    expect(await read('failed', 60, null)).toEqual([0, 1]); // a failed run cost nothing
  });

  it('does not hold a finished task when the catalog does not answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const task = { status: 'task_postprocess_end', pexit: '0', totalcost: '0.05', chargedcost: null };
    const slug = { modelslugowner: 'bytedance', modelslugproject: 'silent' };
    const outputs = [{ name: '0.mp4', contenttype: 'video/mp4', url: 'https://cdn1.wiro.ai/x/0.mp4' }];
    vi.stubGlobal('fetch', (url: string) =>
      url.endsWith('/Tool/Detail')
        ? new Promise(() => undefined)
        : Promise.resolve(jsonResponse({ result: true, tasklist: [{ ...task, ...slug, outputs }] })),
    );
    const response = taskGet(new Request('http://localhost/api/tasks/tok_abc123'), context('tok_abc123'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await (await response).json()).toMatchObject({ stage: 'done', cost: 0.05 });
    vi.useRealTimers();
  });

  it('shows a small text output, such as a transcript, as the answer', async () => {
    routeFetch((call) =>
      call.url.endsWith('/Task/Detail')
        ? jsonResponse({
            result: true,
            tasklist: [
              {
                status: 'task_postprocess_end',
                pexit: '0',
                outputs: [{ name: 'out.txt', contenttype: 'text/plain', url: 'https://cdn1.wiro.ai/x/out.txt' }],
              },
            ],
          })
        : new Response(' Hello from the transcript. ', { status: 200 }),
    );
    const response = await taskGet(new Request('http://localhost/api/tasks/tok_text123'), context('tok_text123'));
    await expect(response.json()).resolves.toMatchObject({ stage: 'done', text: 'Hello from the transcript.' });
  });

  it('reads a text output behind a file link of the API, without the key', async () => {
    const url = 'https://api.wiro.ai/v1/File/aB3dE5gH7jK9mN1pQ3sT5vW7xY9zA1/out.txt';
    const calls = routeFetch((call) =>
      call.url === url
        ? new Response('Hello from the transcript.', { status: 200 })
        : jsonResponse({
            result: true,
            tasklist: [{ status: 'task_postprocess_end', pexit: '0', outputs: [{ name: 'out.txt', url }] }],
          }),
    );
    const response = await taskGet(new Request('http://localhost/api/tasks/tok_text789'), context('tok_text789'));
    await expect(response.json()).resolves.toMatchObject({ stage: 'done', text: 'Hello from the transcript.' });
    expect(headersOf(calls[1]).has('x-api-key')).toBe(false);
  });

  it('never reads text files from other hosts', async () => {
    const calls = routeFetch(() =>
      jsonResponse({
        result: true,
        tasklist: [
          {
            status: 'task_postprocess_end',
            pexit: '0',
            outputs: [{ name: 'a.txt', url: 'https://example.com/a.txt' }],
          },
        ],
      }),
    );
    const response = await taskGet(new Request('http://localhost/api/tasks/tok_text456'), context('tok_text456'));
    await expect(response.json()).resolves.toMatchObject({ text: null });
    expect(calls).toHaveLength(1);
  });

  it('refuses a token with unexpected characters', async () => {
    const calls = routeFetch(() => jsonResponse({}));
    const response = await taskGet(new Request('http://localhost/api/tasks/x'), context('../Task/List'));
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('passes on an unknown task as 404', async () => {
    routeFetch(() => jsonResponse({ result: false, errors: [{ code: 0, message: 'There is no task yet.' }] }));
    const response = await taskGet(new Request('http://localhost/api/tasks/tok_abc123'), context('tok_abc123'));
    expect(response.status).toBe(404);
  });
});
