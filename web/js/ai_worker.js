// 실제 사물 인식 (easydetect, ONNX Runtime Web). 화면이 끊기지 않게 별도 Worker 에서 돈다.
// 영상은 브라우저 밖으로 나가지 않는다. 실행 파일과 모델만 처음 한 번 내려받아 캐시에 둔다.
// 전/후처리는 easydetect(Apache-2.0) 와 같다: 정사각형으로 단순 축소, RGB 0~1, 겹침(IoU 0.7) 제거.
const CACHE = 'pidog-ai-v1';
const IOU = 0.7;
let ort, session, bytes, ep, S = 640;

async function download(url) {
  let cache = null;
  try { cache = await caches.open(CACHE); } catch { /* http 등 캐시를 못 쓰는 환경 */ }
  const hit = cache && await cache.match(url).catch(() => null);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0, parts = [];
  let done = 0, shown = -1;
  for (const reader = res.body.getReader(); ;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    parts.push(value); done += value.length;
    const pct = total ? Math.min(100, Math.floor((done / total) * 100)) : 0;
    if (pct !== shown) postMessage({ type: 'progress', pct: shown = pct });
  }
  const out = new Uint8Array(done);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  if (cache) cache.put(url, new Response(out)).catch(() => {});
  return out;
}

async function open(want) {
  session = await ort.InferenceSession.create(bytes, { executionProviders: [want], graphOptimizationLevel: 'all' });
  ep = want;
  await infer(new Float32Array(3 * S * S), 1, 1, 1); // 첫 실행은 준비 때문에 느리므로 미리 한 번
}

async function init({ runtime, model, size, cpu }) {
  S = cv.width = cv.height = size;
  let gpu = false;
  if (!cpu && navigator.gpu) { try { const a = await navigator.gpu.requestAdapter(); gpu = !!a && !(a.info?.isFallbackAdapter ?? a.isFallbackAdapter); } catch { /* GPU 없음 */ } }
  const load = async (name) => {
    ort = await import(runtime + name);
    ort.env.wasm.wasmPaths = runtime;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1; // GitHub Pages 는 1
    ort.env.logLevel = 'error';
  };
  bytes = await download(model);
  postMessage({ type: 'loading' });
  await load(gpu ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs');
  if (gpu) {
    try {
      await open('webgpu');
      const t = performance.now();
      await infer(new Float32Array(3 * S * S), 1, 1, 1);
      if (performance.now() - t > 1500) { gpu = false; session.release?.(); } // CPU 보다 느린 GPU 는 쓰지 않음
    } catch { gpu = false; }
  }
  if (!gpu) await open('wasm');
  postMessage({ type: 'ready', ep });
}

/** 픽셀 텐서 -> [{ cls, conf, box: [x0, y0, x1, y1] }] (원본 화면 좌표) */
async function infer(x, w, h, th) {
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, S, S]) });
  const b = out.boxes.data, s = out.scores.data, q = out.boxes.dims[1], k = out.scores.dims[2], found = [];
  for (let i = 0; i < q; i++) {
    let cls = 0;
    for (let j = 1; j < k; j++) if (s[i * k + j] > s[i * k + cls]) cls = j;
    const conf = s[i * k + cls];
    if (!(conf >= th)) continue;
    const [cx, cy, bw, bh] = b.subarray(i * 4, i * 4 + 4);
    const cut = (v, hi) => Math.min(hi, Math.max(0, v * hi));
    found.push({ cls, conf, box: [cut(cx - bw / 2, w), cut(cy - bh / 2, h), cut(cx + bw / 2, w), cut(cy + bh / 2, h)] });
  }
  found.sort((p, r) => r.conf - p.conf);
  const area = (a) => (a[2] - a[0]) * (a[3] - a[1]), keep = [];
  for (const d of found) {
    const over = keep.some(({ box: a }) => {
      const iw = Math.min(a[2], d.box[2]) - Math.max(a[0], d.box[0]), ih = Math.min(a[3], d.box[3]) - Math.max(a[1], d.box[1]);
      if (iw <= 0 || ih <= 0) return false;
      return (iw * ih) / (area(a) + area(d.box) - iw * ih) > IOU;
    });
    if (!over) keep.push(d);
  }
  return keep;
}

const cv = new OffscreenCanvas(S, S), g = cv.getContext('2d', { willReadFrequently: true });

async function frame({ bitmap, conf, id }) {
  const t0 = performance.now(), w = bitmap.width, h = bitmap.height, n = S * S;
  g.drawImage(bitmap, 0, 0, S, S);
  bitmap.close();
  const px = g.getImageData(0, 0, S, S).data, x = new Float32Array(3 * n);
  for (let p = 0, i = 0; p < n; p++, i += 4) { x[p] = px[i] / 255; x[n + p] = px[i + 1] / 255; x[2 * n + p] = px[i + 2] / 255; }
  let dets;
  try { dets = await infer(x, w, h, conf); } catch (e) {
    if (ep !== 'webgpu') throw e;
    await open('wasm'); // GPU 가 도중에 실패하면 CPU 로 이어 간다
    postMessage({ type: 'ready', ep });
    dets = await infer(x, w, h, conf);
  }
  postMessage({ type: 'result', dets, id, ms: performance.now() - t0 });
}

onmessage = async ({ data }) => {
  try { await (data.type === 'init' ? init(data) : frame(data)); } catch (e) { postMessage({ type: 'error', text: String(e?.message || e).slice(0, 160) }); }
};
