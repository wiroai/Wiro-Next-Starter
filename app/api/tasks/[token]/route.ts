import { toTaskView, type TaskView, type WiroTask } from '@/lib/tasks';
import { getModel } from '@/lib/wiro/catalog';
import { describeError, getTask, USER_AGENT } from '@/lib/wiro/client';

const TOKEN = /^[A-Za-z0-9_-]{8,200}$/;
const TEXT_LIMIT = 200_000;
/** Reads of a finished task, a second apart, for a charge that is not booked yet. */
const CHARGE_READS = 5;
/** None of the reads for the charge holds a finished result longer than this. */
const READ_MS = 3_000;

const wait = (ms: number) => new Promise<null>((resolve) => setTimeout(resolve, ms, null));

/**
 * A finished task with what the wallet paid for it, which Wiro AI books a
 * moment after the task ends. Without a discount for this account the charge is
 * the list price, and a failed run costs nothing, so neither waits for it.
 */
async function withCharge(task: WiroTask, token: string): Promise<WiroTask> {
  const { modelslugowner: owner, modelslugproject: project } = task;
  if (task.status !== 'task_postprocess_end' || task.pexit !== '0' || task.chargedcost || !owner || !project)
    return task;
  const model = await Promise.race([getModel(`${owner}/${project}`).catch(() => null), wait(READ_MS)]);
  for (let read = 0; model?.pricing.discount && read < CHARGE_READS; read += 1) {
    await wait(1000);
    const current = await getTask(token, { timeoutMs: READ_MS }).catch(() => null);
    if (current?.chargedcost) return current;
  }
  return task;
}

/**
 * Speech-to-text and other text models often return their answer as a small
 * .txt or .srt file. The page shows it inline, so it is read here, once the
 * task is done, and only from the Wiro AI CDN or the API's file links.
 */
async function withTextFile(view: TaskView): Promise<TaskView> {
  if (!view.done || view.text) return view;
  const file = view.outputs.find((output) => output.kind === 'text');
  if (!file || !/^https:\/\/(cdn\d*\.wiro\.ai|api\.wiro\.ai\/v1\/File)\//.test(file.url)) return view;
  try {
    const response = await fetch(file.url, {
      headers: { 'User-Agent': USER_AGENT },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    const length = Number(response.headers.get('content-length') ?? 0);
    if (!response.ok || length > TEXT_LIMIT) return view;
    const text = (await response.text()).slice(0, TEXT_LIMIT).trim();
    return text ? { ...view, text } : view;
  } catch {
    return view;
  }
}

/**
 * Reads a task with POST /Task/Detail. The browser only ever holds the task
 * token, never the numeric task ID, so it can't look up other tasks.
 */
export async function GET(_request: Request, context: RouteContext<'/api/tasks/[token]'>) {
  const { token } = await context.params;
  if (!TOKEN.test(token)) return Response.json({ error: 'The task token is not valid.' }, { status: 400 });

  try {
    const view = await withTextFile(toTaskView(await withCharge(await getTask(token), token)));
    return Response.json(view, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const { status, message } = describeError(error);
    return Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
  }
}
