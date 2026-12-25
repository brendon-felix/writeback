/**
 * Runs one load at a time. Requests made during a load, or soon after one, share
 * a single later load. The gap starts short, so an ordinary save shows promptly,
 * and doubles while changes keep coming, so a busy file is not read constantly.
 */
export function refreshQueue(load: () => Promise<void>, shortest = 200, longest = 3200) {
  let running = false, again = false, stopped = false;
  let finished = -Infinity;
  let gap = shortest;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function run() {
    timer = undefined;
    running = true;
    try { await load(); }
    catch { /* The loader decides what to show for a failure. */ }
    running = false;
    finished = Date.now();
    if (again) { again = false; request(); }
  }
  function request() {
    if (stopped || timer !== undefined) return;
    if (running) { again = true; return; }
    const quiet = Date.now() - finished;
    if (quiet >= longest) gap = shortest;
    const wait = gap - quiet;
    if (Number.isFinite(quiet)) gap = Math.min(longest, gap * 2);
    if (wait > 0) timer = setTimeout(run, wait);
    else void run();
  }
  return { request, stop() { stopped = true; clearTimeout(timer); } };
}
