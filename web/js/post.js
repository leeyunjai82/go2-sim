// 화면 출력 후처리: 장면을 선형 HDR 로 그린 뒤 구석 음영(AO) + 톤매핑 + sRGB 변환.
// three.js 는 렌더 타깃에 톤매핑을 적용하지 않으므로 여기서 직접 처리한다.
import * as THREE from 'three';

const VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
export const OUTPUT_GLSL = `
  #include <tonemapping_pars_fragment>
  vec3 toOutput(vec3 c) {
    c = NeutralToneMapping(c);
    return mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
  }`;

/** 전체 화면 사각형 1장짜리 패스 */
export class ScreenPass {
  constructor(fragmentShader, uniforms, defines = {}) {
    this.mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false, toneMapped: false });
    this.u = this.mat.uniforms;
    this.scene = new THREE.Scene();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    quad.frustumCulled = false;
    this.scene.add(quad);
    this.cam = new THREE.Camera();
  }

  render(renderer, target) {
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.cam);
  }
}

const DEPTH_GLSL = `
  uniform sampler2D tDepth; uniform mat4 invP;
  vec3 viewPos(vec2 uv) {
    vec4 p = invP * vec4(vec3(uv, texture2D(tDepth, uv).r) * 2.0 - 1.0, 1.0);
    return p.xyz / p.w;
  }`;

export class Post {
  constructor(renderer) {
    this.renderer = renderer;
    this.ao = true;
    this.hdr = new THREE.WebGLRenderTarget(4, 4, { samples: 4, type: THREE.HalfFloatType });
    this.hdr.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
    this.aoA = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false });
    this.aoB = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false });
    this.size = new THREE.Vector2();
    const depth = () => ({ tDepth: { value: this.hdr.depthTexture }, invP: { value: new THREE.Matrix4() } });

    // 반경 R 안의 주변 표면이 법선 위로 솟아 있는 만큼 어둡게 (반해상도)
    this.passAO = new ScreenPass(`
      varying vec2 vUv; uniform float projY; uniform vec2 px;
      ${DEPTH_GLSL}
      void main() {
        vec3 P = viewPos(vUv);
        float fade = 1.0 - smoothstep(25.0, 60.0, -P.z);
        if (fade <= 0.0) { gl_FragColor = vec4(1.0); return; }
        // 법선: 좌우/상하 중 깊이 차가 작은 쪽을 써서 물체 경계에서 튀지 않게
        vec3 r = viewPos(vUv + vec2(px.x, 0.0)) - P, l = P - viewPos(vUv - vec2(px.x, 0.0));
        vec3 u = viewPos(vUv + vec2(0.0, px.y)) - P, d = P - viewPos(vUv - vec2(0.0, px.y));
        vec3 N = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(d.z) ? u : d));
        float a0 = 6.2832 * fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
        float rad = clamp(0.5 * R * projY / -P.z, 3.0 * px.y, 0.25);
        float occ = 0.0;
        for (int i = 0; i < N_S; i++) {
          float k = (float(i) + 0.5) / float(N_S), a = a0 + float(i) * 2.39996;
          vec3 v = viewPos(vUv + vec2(cos(a) * px.x / px.y, sin(a)) * rad * k) - P;
          float D = length(v);
          occ += max(0.0, dot(N, v) / (D + 1e-4) - 0.12 - 0.002 * -P.z) * (1.0 - smoothstep(R * 0.5, R * 1.5, D));
        }
        occ = 1.0 - clamp(occ * 2.3 / float(N_S), 0.0, 1.0);
        gl_FragColor = vec4(vec3(mix(1.0, occ, fade)), 1.0);
      }`, { ...depth(), projY: { value: 1 }, px: { value: new THREE.Vector2() } }, { N_S: 14, R: 0.55 });

    // 깊이가 비슷한 이웃끼리만 평균
    this.passBlur = new ScreenPass(`
      varying vec2 vUv; uniform sampler2D tAO; uniform vec2 px;
      ${DEPTH_GLSL}
      void main() {
        float z0 = viewPos(vUv).z, s = 0.0, w = 0.0;
        for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
          vec2 q = vUv + vec2(x, y) * px;
          float k = max(1e-3, 1.0 - abs(viewPos(q).z - z0) / (0.04 * -z0 + 0.02));
          s += texture2D(tAO, q).r * k; w += k;
        }
        gl_FragColor = vec4(vec3(s / w), 1.0);
      }`, { ...depth(), tAO: { value: this.aoA.texture }, px: { value: new THREE.Vector2() } });

    this.passOut = new ScreenPass(`
      varying vec2 vUv; uniform sampler2D tex, tAO; uniform float aoOn;
      ${OUTPUT_GLSL}
      void main() {
        vec3 c = texture2D(tex, vUv).rgb;
        c *= mix(1.0, texture2D(tAO, vUv).r, 0.85 * aoOn);
        gl_FragColor = vec4(toOutput(c), 1.0);
      }`, { tex: { value: this.hdr.texture }, tAO: { value: this.aoB.texture }, aoOn: { value: 1 }, toneMappingExposure: { value: 1 } });
  }

  /** 현재 화면 크기에 맞춰 장면을 그려 캔버스로 출력 */
  render(scene, camera) {
    const R = this.renderer;
    R.getDrawingBufferSize(this.size);
    const { x: w, y: h } = this.size, hw = Math.max(1, w >> 1), hh = Math.max(1, h >> 1);
    if (this.hdr.width !== w || this.hdr.height !== h) {
      this.hdr.setSize(w, h); this.aoA.setSize(hw, hh); this.aoB.setSize(hw, hh);
    }
    R.setRenderTarget(this.hdr);
    R.render(scene, camera);
    const autoShadow = R.shadowMap.autoUpdate;
    R.shadowMap.autoUpdate = false;
    if (this.ao) {
      for (const p of [this.passAO, this.passBlur]) { p.u.invP.value.copy(camera.projectionMatrixInverse); p.u.px.value.set(1 / hw, 1 / hh); }
      this.passAO.u.projY.value = camera.projectionMatrix.elements[5];
      this.passAO.render(R, this.aoA);
      this.passBlur.render(R, this.aoB);
    }
    this.passOut.u.aoOn.value = this.ao ? 1 : 0;
    this.passOut.u.toneMappingExposure.value = R.toneMappingExposure;
    this.passOut.render(R, null);
    R.shadowMap.autoUpdate = autoShadow;
  }

  dispose() {
    for (const t of [this.hdr, this.aoA, this.aoB]) t.dispose();
    this.hdr.depthTexture.dispose();
  }
}
