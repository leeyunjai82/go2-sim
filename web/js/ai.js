// 실제 사물 인식 제어: 전방 카메라 영상을 Worker(ai_worker.js)의 easydetect 모델에 보내고 결과를 PiP 에 그린다.
// 시뮬 정답 탐지(perception.js)와 따로 돌며, 로봇의 자동 대응에는 쓰지 않는다.
import { CFG } from './config.js';
import { tr } from './i18n.js';

const RUNTIME = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/';
const COCO_URL = 'https://huggingface.co/leeyunjai/easydetect/resolve/fe310a48802d1076b477cd482c7cd7534136c453/ed-n/ed-n.onnx';
const MAX_HZ = 8;      // 이보다 자주 돌리지 않음 (카메라 영상을 따로 그리는 부담)
const KEEP_MS = 2500;  // 이보다 오래된 결과는 지움
const COLOR = '#c8ff2e';
const KEY = 'pidog.detect', KEY_MODEL = 'pidog.detectModel';
const COCO = 'person,bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign,parking meter,bench,bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,backpack,umbrella,handbag,tie,suitcase,frisbee,skis,snowboard,sports ball,kite,baseball bat,baseball glove,skateboard,surfboard,tennis racket,bottle,wine glass,cup,fork,knife,spoon,bowl,banana,apple,sandwich,orange,broccoli,carrot,hot dog,pizza,donut,cake,chair,couch,potted plant,bed,dining table,toilet,tv,laptop,mouse,remote,keyboard,cell phone,microwave,oven,toaster,sink,refrigerator,book,clock,vase,scissors,teddy bear,hair drier,toothbrush'.split(',');
// sim: 시뮬레이터 화면으로 추가 학습한 모델 (tools/make_dataset.js, tools/train_sim_model.py). 이름 순서 = 학습 클래스 순서
export const MODELS = {
  coco: { url: COCO_URL, size: 640, names: COCO, title: 'ed-n' },
  sim: {
    url: new URL('../assets/models/pidog-sim-ed-n-320.onnx', import.meta.url).href, size: 320, title: 'ed-n 시뮬 학습',
    names: ['사람', '차량', '화재', '누유', '낙하물', '광화문', '첨성대', '이쓰쿠시마 도리이', '타지마할', '피라미드', '피사의 사탑', '에펠탑', '빅벤'],
  },
};

export class AiDetector {
  /** mode: sim(시뮬 정답만) | both(둘 다) | ai(easydetect 만) */
  constructor(perception, onStatus) {
    this.perception = perception;
    this.onStatus = onStatus;
    this.conf = CFG.detect.aiConf;
    this.detections = [];
    this.state = 'off'; // off | load | ready | error
    this.busy = false;
    this.last = this.at = 0;
    this.id = 0;
    let m = new URLSearchParams(location.search).get('detect');
    try { m ||= localStorage.getItem(KEY); } catch { /* 저장소 차단 환경 */ }
    let k = new URLSearchParams(location.search).get('model');
    try { k ||= localStorage.getItem(KEY_MODEL); } catch { /* 저장소 차단 환경 */ }
    this.modelId = MODELS[k] ? k : 'coco';
    this.mode = ['both', 'ai'].includes(m) ? m : 'sim';
    this.setMode(this.mode, false);
  }

  get showSim() { return this.mode !== 'ai'; }
  get showAi() { return this.mode !== 'sim'; }

  setMode(mode, save = true) {
    this.mode = mode;
    if (save) try { localStorage.setItem(KEY, mode); } catch { /* 저장소 차단 환경 */ }
    if (this.showAi) { if (!this.worker) this._start(); } else this._stop();
  }

  setModel(id) {
    this.modelId = id;
    try { localStorage.setItem(KEY_MODEL, id); } catch { /* 저장소 차단 환경 */ }
    if (this.showAi) { this._stop(); this._start(); }
  }

  _start() {
    this.model = MODELS[this.modelId];
    this.ms = 0;
    this.state = 'load';
    this.onStatus('easydetect 준비 중...');
    const w = this.worker = new Worker(new URL('./ai_worker.js', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }) => { if (w === this.worker) this._message(data); };
    w.onerror = (e) => { if (w === this.worker) this._message({ type: 'error', text: e.message || 'Worker' }); };
    w.postMessage({ type: 'init', runtime: RUNTIME, model: this.model.url, size: this.model.size, cpu: new URLSearchParams(location.search).get('ai') === 'cpu' });
  }

  _stop() {
    this.worker?.terminate();
    this.worker = null;
    this.state = 'off'; this.busy = false; this.detections = [];
    this.onStatus('');
  }

  _message(m) {
    if (m.type === 'progress') this.onStatus(`easydetect 모델 내려받는 중 ${m.pct}%`);
    else if (m.type === 'loading') this.onStatus('easydetect 준비 중...');
    else if (m.type === 'ready') { this.state = 'ready'; this.ep = m.ep === 'webgpu' ? 'WebGPU' : 'CPU'; this.onStatus(`easydetect ${this.model.title} · ${this.ep}`); }
    else if (m.type === 'error') {
      this._stop();
      this.state = 'error'; // 다시 고르면 재시도
      this.onStatus('easydetect 를 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 선택하세요.');
      console.warn('easydetect:', m.text);
    } else if (m.type === 'result') {
      this.busy = false;
      if (m.id !== this.id) return; // 시나리오가 바뀌기 전 영상의 결과
      this.at = performance.now();
      this.detections = m.dets;
      this.ms = this.ms ? this.ms + (m.ms - this.ms) * 0.3 : m.ms;
      this.onStatus(`easydetect ${this.model.title} · ${this.ep} · ${this.ms.toFixed(0)} ms`);
    }
  }

  /** 시나리오 시작/리셋 때 */
  reset() { this.id++; this.detections = []; }

  /** 화면 프레임마다: Worker 가 쉬고 있으면 새 카메라 영상을 보낸다 */
  async update() {
    const now = performance.now();
    if (now - this.at > KEEP_MS) this.detections = [];
    if (this.state !== 'ready' || this.busy || now - this.last < 1000 / MAX_HZ) return;
    this.busy = true; this.last = now;
    const w = this.worker, id = this.id;
    this.perception._grab();
    const bitmap = await createImageBitmap(this.perception.canvas);
    if (w !== this.worker) { bitmap.close(); return; }
    w.postMessage({ type: 'frame', bitmap, conf: this.conf, id }, [bitmap]);
  }

  /** 시뮬 정답 박스와 구분되게 점선 + 라벨을 아래쪽에 */
  drawBoxes(g, scale) {
    g.save();
    g.lineWidth = Math.max(1.5, 2.4 * scale);
    g.font = `${Math.max(9, Math.round(12 * scale))}px sans-serif`;
    const h = Math.max(11, 15 * scale);
    for (const d of this.detections) {
      const [x0, y0, x1, y1] = d.box.map((v) => v * scale), t = `AI ${tr(this.model.names[d.cls] || String(d.cls))} ${(d.conf * 100).toFixed(0)}%`, tw = g.measureText(t).width + 6;
      const tx = Math.max(0, Math.min(x0, g.canvas.width - tw)), ty = Math.min(y1, g.canvas.height - h);
      g.strokeStyle = COLOR; g.setLineDash([6, 4]);
      g.strokeRect(x0, y0, x1 - x0, y1 - y0);
      g.fillStyle = COLOR; g.fillRect(tx, ty, tw, h);
      g.fillStyle = '#000'; g.fillText(t, tx + 3, ty + h * 0.76);
    }
    g.restore();
  }
}
