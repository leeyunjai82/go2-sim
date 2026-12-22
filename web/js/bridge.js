// 로컬 브리지(bridge/pidog_sim_bridge.py)와의 WebSocket 연결.
// 브리지가 DDS 쪽에서 받은 SportClient/VideoClient/MotionSwitcher 요청을 여기로 넘겨준다.
import { CFG } from './config.js';

export class BridgeClient {
  constructor(app) {
    this.app = app;
    this.ws = null;
    this.url = null;
    this.status = 'off';      // off | connecting | on | error
    this.auto = false;
    this.rx = 0; this.tx = 0;
    this._acc = 0;
    this.onStatus = () => {};
  }

  connect(url) {
    this.disconnect();
    this.url = url;
    this.auto = true;
    this._open();
  }

  disconnect() {
    this.auto = false;
    clearTimeout(this._retry);
    if (this.ws) { this.ws.onclose = null; this.ws.close(); this.ws = null; }
    this._set('off');
  }

  _set(s, info = '') { this.status = s; this.onStatus(s, info); }

  _open() {
    this._set('connecting', this.url);
    let ws;
    try { ws = new WebSocket(this.url); } catch (e) { this._set('error', String(e)); return; }
    this.ws = ws;
    ws.onopen = () => this._set('on', this.url);
    ws.onerror = () => this._set('error', '연결 실패 — 브리지 실행 여부/주소 확인');
    ws.onclose = () => {
      this.ws = null;
      if (this.status === 'on') this.app.log('warn', '브리지 연결 끊김');
      this._set(this.auto ? 'connecting' : 'off', this.url);
      if (this.auto) this._retry = setTimeout(() => this._open(), 2000);
    };
    ws.onmessage = (ev) => this._onMessage(ev.data);
  }

  get connected() { return this.ws && this.ws.readyState === WebSocket.OPEN; }

  _send(obj) {
    if (!this.connected) return;
    this.ws.send(JSON.stringify(obj));
    this.tx++;
  }

  _onMessage(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    this.rx++;
    const app = this.app;
    switch (m.type) {
      case 'hello':
        if ((m.robot || 'pidog') !== app.robot.id) {
          app.log('alert', `브리지의 로봇(${m.robot || 'pidog'})과 화면의 로봇(${app.robot.id})이 달라 연결을 끊었습니다. --robot ${app.robot.id} 로 다시 실행하세요`);
          this.disconnect();
          break;
        }
        app.log('info', `브리지 연결됨 (${m.bridge} v${m.version}) — DDS 클라이언트 명령을 받습니다`);
        break;
      case 'sport': {
        app.onExternalCommand(m.api);
        const res = app.robot.sport(m.api_id, m.param || {}, 'sdk');
        if (m.seq) this._send({ type: 'reply', seq: m.seq, code: res.code, data: res.data ?? null });
        break;
      }
      case 'image': {
        const jpeg = app.perception.captureJPEG();
        this._send({ type: 'reply', seq: m.seq, jpeg });
        break;
      }
      case 'motion_mode':
        app.onExternalCommand('MotionSwitcher');
        app.robot.setMotionMode(m.name);
        break;
      case 'lowcmd':
        app.robot.applyLowCmd(m.q, m.kp);
        break;
      case 'waist_cmd':
        if (app.robot.applyWaist) app.robot.applyWaist(m.q);
        break;
      case 'arm_sdk':
        if (app.robot.applyArmSdk) app.robot.applyArmSdk(m.q, m.weight);
        break;
      default:
        break;
    }
  }

  /** 매 프레임 호출: 상태를 CFG.stateHz 로 송신 */
  tick(dt) {
    if (!this.connected) return;
    this._acc += dt;
    if (this._acc < 1 / CFG.stateHz) return;
    this._acc = 0;
    this._send({ type: 'state', t: performance.now() / 1000, ...this.app.robot.getState() });
  }
}
