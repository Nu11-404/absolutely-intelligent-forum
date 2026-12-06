/**
 * V5 Paper & Ink GPU Graphics Engine:
 * WebGL2 / WebGL FBM ink-wash backdrop, Canvas 2D ink-spark burst particles,
 * pointer-tracked paper sheen, and 3D pass-card micro-tilt.
 */

const FX_STORAGE_KEY = 'aif_v5_fx_enabled';

const reducedMotionQuery =
  typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

const SHARED_INK_FRAGMENT_BODY = `
uniform vec2 u_resolution;
uniform float u_time;
uniform vec2 u_mouse;
uniform float u_scroll;
uniform float u_intensity;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += amp * vnoise(p);
    p = rot * p * 2.02 + vec2(13.7, 7.3);
    amp *= 0.5;
  }
  return v;
}

vec4 computeInkWash(vec2 uv) {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  p.y -= u_scroll * 0.14;

  vec2 m = (u_mouse - 0.5) * vec2(aspect, 1.0);
  m.y -= u_scroll * 0.14;
  float md = length(p - m);
  float mGlow = exp(-md * md * 2.6);

  float t = u_time * 0.24;
  vec2 q = vec2(
    fbm(p * 1.35 + vec2(0.0, t * 0.14)),
    fbm(p * 1.35 + vec2(5.2, -t * 0.11) + (p - m) * (0.16 * mGlow))
  );
  vec2 r = vec2(
    fbm(p * 1.85 + 1.35 * q + vec2(1.7, 9.2) + t * 0.09),
    fbm(p * 1.85 + 1.35 * q + vec2(8.3, 2.8) - t * 0.10)
  );
  float flow = fbm(p * 1.65 + 1.40 * r);

  float caustic = smoothstep(0.46, 0.88, sin(r.x * 5.4 + q.y * 3.9 + t * 0.9) * 0.5 + 0.5);
  float cobaltWash = smoothstep(0.40, 0.82, flow);
  float indigoPool = smoothstep(0.46, 0.86, fbm(p * 1.10 - r * 0.85 + vec2(0.0, t * 0.06)));
  float vermilionTrace = smoothstep(0.66, 0.93, fbm(p * 2.25 + q * 1.55 - vec2(t * 0.07, 0.0))) * (0.28 + 0.72 * mGlow);

  vec3 ivory = vec3(1.000, 0.992, 0.973);
  vec3 indigo = vec3(0.059, 0.153, 0.267);
  vec3 cobalt = vec3(0.118, 0.251, 0.686);
  vec3 vermilion = vec3(0.761, 0.255, 0.208);

  vec3 tint = mix(ivory, indigo, indigoPool * 0.52);
  tint = mix(tint, cobalt, cobaltWash * 0.44);
  tint = mix(tint, vermilion, vermilionTrace * 0.36);
  tint = mix(tint, ivory, caustic * 0.35 + mGlow * 0.18);

  float edgeAura = smoothstep(0.18, 0.92, length(uv - 0.5) * 1.25);
  float alpha = (0.045 + 0.075 * cobaltWash + 0.045 * indigoPool + 0.045 * vermilionTrace + 0.035 * edgeAura + 0.045 * mGlow) * u_intensity;
  alpha = clamp(alpha, 0.0, 0.22);

  return vec4(tint * alpha, alpha);
}
`;

const fxState = {
  mounted: false,
  userEnabled: typeof localStorage !== 'undefined' ? localStorage.getItem(FX_STORAGE_KEY) !== '0' : true,
  reducedMotion: Boolean(reducedMotionQuery && reducedMotionQuery.matches),
  glControl: null,
  particleBurst: null,
  controller: null,
  motionCleanup: null,
  rootEl: null
};

export function isFxActive() {
  return fxState.mounted && fxState.userEnabled && !fxState.reducedMotion;
}

export function syncFxUi() {
  if (!fxState.mounted) return;
  const active = isFxActive();
  document.documentElement.dataset.fx = active ? 'on' : 'off';
  const btn = fxState.rootEl?.querySelector('#fx-toggle-btn');
  if (btn) {
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.title = fxState.reducedMotion
      ? '已遵循系统减弱动态偏好 (prefers-reduced-motion)'
      : (active ? 'GPU 水墨视效已开启（点击切换极简静态模式）' : '极简静态模式（点击开启 GPU 水墨视效）');
  }
  if (fxState.glControl) fxState.glControl.sync();
  if (!active && fxState.particleBurst) fxState.particleBurst.clear();
}

export function spawnInkParticles(origin, opts) {
  if (!isFxActive() || !fxState.particleBurst) return;
  let x = window.innerWidth * 0.5;
  let y = window.innerHeight * 0.5;
  if (origin && typeof origin.clientX === 'number' && typeof origin.clientY === 'number' && (origin.clientX || origin.clientY)) {
    x = origin.clientX;
    y = origin.clientY;
  } else if (origin && typeof origin.getBoundingClientRect === 'function') {
    const rect = origin.getBoundingClientRect();
    x = rect.left + rect.width * 0.5;
    y = rect.top + rect.height * 0.5;
  }
  fxState.particleBurst.spawn(x, y, opts || {});
}

function initCanvas2DParticles(canvas, signal) {
  if (!canvas) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let rafId = 0;
  let lastTs = 0;
  const particles = [];

  const PALETTES = {
    like: ['#C24135', '#D97706', '#1E40AF', '#F59E0B', '#E06C58'],
    celebrate: ['#D97706', '#F59E0B', '#1E40AF', '#0F766E', '#C24135', '#FBBF24']
  };

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth || 1;
    height = window.innerHeight || 1;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener('resize', resize, { passive: true, signal });

  const stopLoop = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTs = 0;
  };

  const clear = () => {
    particles.length = 0;
    stopLoop();
    ctx.clearRect(0, 0, width, height);
  };

  const tick = (ts) => {
    rafId = 0;
    if (!isFxActive() || document.hidden) {
      clear();
      return;
    }
    const dt = lastTs ? Math.min(0.05, Math.max(0.004, (ts - lastTs) / 1000)) : 0.016;
    lastTs = ts;

    ctx.clearRect(0, 0, width, height);
    const dragBase = Math.pow(0.925, dt * 60);

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        particles.splice(i, 1);
        continue;
      }
      const t = p.life / p.maxLife;
      const alpha = (1 - t) * (1 - t * 0.35);

      if (p.kind === 'ring') {
        p.radius += (p.maxRadius - p.radius) * Math.min(1, dt * 11);
        ctx.save();
        ctx.globalAlpha = alpha * 0.55;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = Math.max(0.8, 2.2 * (1 - t));
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      p.vx *= dragBase;
      p.vy = p.vy * dragBase + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.angle += p.spin * dt;

      const s = p.size * (1 - t * 0.45);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      if (p.kind === 'diamond') {
        ctx.beginPath();
        ctx.moveTo(0, -s * 1.35);
        ctx.lineTo(s * 0.85, 0);
        ctx.lineTo(0, s * 1.35);
        ctx.lineTo(-s * 0.85, 0);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, s * 0.72, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    if (particles.length > 0) {
      rafId = requestAnimationFrame(tick);
    } else {
      lastTs = 0;
    }
  };

  const spawn = (x, y, opts = {}) => {
    if (!isFxActive() || document.hidden) return;
    const count = Math.min(40, Math.max(8, Number(opts.count) || 18));
    const spread = Number(opts.spread) || 1;
    const colors = PALETTES[opts.palette] || PALETTES.like;

    particles.push({
      kind: 'ring',
      x,
      y,
      radius: 4,
      maxRadius: 34 * spread,
      color: colors[0],
      life: 0,
      maxLife: 0.42
    });

    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.48;
      const speed = (95 + Math.random() * 195) * spread;
      particles.push({
        kind: i % 3 === 0 ? 'diamond' : 'ember',
        x: x + (Math.random() - 0.5) * 6,
        y: y + (Math.random() - 0.5) * 6,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed - 68 * spread,
        gravity: 220 + Math.random() * 90,
        size: 2.3 + Math.random() * 3.1,
        angle: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 9,
        color: colors[i % colors.length],
        life: 0,
        maxLife: 0.52 + Math.random() * 0.44
      });
    }

    if (particles.length > 180) particles.splice(0, particles.length - 180);
    if (!rafId) rafId = requestAnimationFrame(tick);
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clear();
  }, { signal });

  return { spawn, clear };
}

function initWebGLInkBackdrop(canvas, signal) {
  if (!canvas) return null;

  const ctxOpts = { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' };
  let gl = null;
  let isWebGL2 = false;
  try {
    gl = canvas.getContext('webgl2', ctxOpts);
    if (gl) {
      isWebGL2 = true;
    } else {
      gl = canvas.getContext('webgl', ctxOpts) || canvas.getContext('experimental-webgl', ctxOpts);
    }
  } catch {
    gl = null;
  }

  if (!gl) {
    canvas.dataset.gl = 'fallback';
    return null;
  }

  const vsSource2 = `#version 300 es
precision highp float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

  const fsSource2 = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
${SHARED_INK_FRAGMENT_BODY}
void main() {
  outColor = computeInkWash(v_uv);
}`;

  const vsSource1 = `precision highp float;
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

  const fsSource1 = `precision highp float;
varying vec2 v_uv;
${SHARED_INK_FRAGMENT_BODY}
void main() {
  gl_FragColor = computeInkWash(v_uv);
}`;

  const compileShader = (type, src) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };

  const buildProgram = () => {
    const vs = compileShader(gl.VERTEX_SHADER, isWebGL2 ? vsSource2 : vsSource1);
    const fs = compileShader(gl.FRAGMENT_SHADER, isWebGL2 ? fsSource2 : fsSource1);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }
    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  };

  let prog = buildProgram();
  if (!prog) {
    canvas.dataset.gl = 'fallback';
    return null;
  }

  let quadBuf = null;
  let aPosLoc = -1;
  let uResLoc = null;
  let uTimeLoc = null;
  let uMouseLoc = null;
  let uScrollLoc = null;
  let uIntensityLoc = null;

  const initResources = () => {
    quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    aPosLoc = gl.getAttribLocation(prog, 'a_pos');
    uResLoc = gl.getUniformLocation(prog, 'u_resolution');
    uTimeLoc = gl.getUniformLocation(prog, 'u_time');
    uMouseLoc = gl.getUniformLocation(prog, 'u_mouse');
    uScrollLoc = gl.getUniformLocation(prog, 'u_scroll');
    uIntensityLoc = gl.getUniformLocation(prog, 'u_intensity');
  };
  initResources();

  canvas.dataset.gl = isWebGL2 ? 'webgl2' : 'webgl';

  let rafId = 0;
  let lastTs = 0;
  let lastDrawTs = 0;
  let elapsed = 0;
  let contextLost = false;
  const mouseTarget = { x: 0.5, y: 0.35 };
  const mouseSmooth = { x: 0.5, y: 0.35 };
  let scrollTarget = (window.scrollY || 0) / 900;
  let scrollSmooth = scrollTarget;

  const isMobileViewport = () =>
    Boolean(window.matchMedia && window.matchMedia('(max-width: 900px), (pointer: coarse)').matches);

  const resize = () => {
    const mobile = isMobileViewport();
    // 移动端渲染分辨率降至 0.75x（柔和宣纸水墨背景无肉眼差异，像素量缩减 ~4 倍，大幅省电防卡顿）
    const dpr = mobile ? 0.75 : Math.min(window.devicePixelRatio || 1, 1.35);
    const w = Math.max(1, Math.round((window.innerWidth || 1) * dpr));
    const h = Math.max(1, Math.round((window.innerHeight || 1) * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    if (!contextLost) gl.viewport(0, 0, canvas.width, canvas.height);
  };
  resize();

  window.addEventListener('resize', resize, { passive: true, signal });
  window.addEventListener('scroll', () => {
    scrollTarget = (window.scrollY || 0) / 900;
  }, { passive: true, signal });
  window.addEventListener('pointermove', (e) => {
    if (!isFxActive() || e.pointerType === 'touch') return;
    const w = Math.max(1, window.innerWidth || 1);
    const h = Math.max(1, window.innerHeight || 1);
    mouseTarget.x = Math.min(1, Math.max(0, e.clientX / w));
    mouseTarget.y = 1 - Math.min(1, Math.max(0, e.clientY / h));
  }, { passive: true, signal });

  const stopLoop = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTs = 0;
    lastDrawTs = 0;
  };

  const renderFrame = (ts) => {
    rafId = 0;
    if (contextLost || document.hidden || !isFxActive()) return;
    const minFrameMs = isMobileViewport() ? 42 : 33;
    if (lastDrawTs && ts - lastDrawTs < minFrameMs) {
      rafId = requestAnimationFrame(renderFrame);
      return;
    }
    const dt = lastTs ? Math.min(0.08, Math.max(0.008, (ts - lastTs) / 1000)) : 0.033;
    lastTs = ts;
    lastDrawTs = ts;
    elapsed += dt;

    const mEase = 1 - Math.exp(-6.0 * dt);
    mouseSmooth.x += (mouseTarget.x - mouseSmooth.x) * mEase;
    mouseSmooth.y += (mouseTarget.y - mouseSmooth.y) * mEase;
    const sEase = 1 - Math.exp(-7.0 * dt);
    scrollSmooth += (scrollTarget - scrollSmooth) * sEase;

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    if (aPosLoc >= 0) {
      gl.enableVertexAttribArray(aPosLoc);
      gl.vertexAttribPointer(aPosLoc, 2, gl.FLOAT, false, 0, 0);
    }
    if (uResLoc) gl.uniform2f(uResLoc, canvas.width, canvas.height);
    if (uTimeLoc) gl.uniform1f(uTimeLoc, elapsed);
    if (uMouseLoc) gl.uniform2f(uMouseLoc, mouseSmooth.x, mouseSmooth.y);
    if (uScrollLoc) gl.uniform1f(uScrollLoc, scrollSmooth);
    if (uIntensityLoc) gl.uniform1f(uIntensityLoc, 1.0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    rafId = requestAnimationFrame(renderFrame);
  };

  const sync = () => {
    if (contextLost || document.hidden || !isFxActive()) {
      stopLoop();
      if (!contextLost && !isFxActive()) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      return;
    }
    if (!rafId) rafId = requestAnimationFrame(renderFrame);
  };

  const destroy = () => {
    stopLoop();
    if (!contextLost) {
      try {
        if (quadBuf) gl.deleteBuffer(quadBuf);
        if (prog) gl.deleteProgram(prog);
      } catch {
        /* ignore cleanup errors */
      }
    }
  };

  document.addEventListener('visibilitychange', sync, { signal });
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
    stopLoop();
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    prog = buildProgram();
    if (prog) {
      initResources();
      resize();
      sync();
    } else {
      canvas.dataset.gl = 'fallback';
    }
  }, { signal });

  sync();
  return { sync, destroy };
}

function initPointerSheenAndTilt(rootEl, signal) {
  let activePass = null;
  const resetPass = () => {
    if (!activePass) return;
    activePass.classList.remove('is-tilting');
    activePass.style.transform = '';
    activePass = null;
  };

  document.addEventListener('pointermove', (e) => {
    if (!isFxActive() || e.pointerType === 'touch') {
      resetPass();
      return;
    }
    const card = e.target && e.target.closest ? e.target.closest('#v5-root .post-card') : null;
    if (card && rootEl?.contains(card)) {
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${(e.clientX - r.left).toFixed(1)}px`);
      card.style.setProperty('--my', `${(e.clientY - r.top).toFixed(1)}px`);
    }

    const pass = e.target && e.target.closest ? e.target.closest('#v5-root .pass-card') : null;
    if (pass && rootEl?.contains(pass)) {
      if (activePass && activePass !== pass) resetPass();
      activePass = pass;
      const r = pass.getBoundingClientRect();
      const lx = e.clientX - r.left;
      const ly = e.clientY - r.top;
      pass.style.setProperty('--mx', `${lx.toFixed(1)}px`);
      pass.style.setProperty('--my', `${ly.toFixed(1)}px`);
      const nx = r.width > 0 ? (lx / r.width - 0.5) * 2 : 0;
      const ny = r.height > 0 ? (ly / r.height - 0.5) * 2 : 0;
      const rx = Math.max(-3.6, Math.min(3.6, -ny * 3.2));
      const ry = Math.max(-4.0, Math.min(4.0, nx * 3.6));
      pass.classList.add('is-tilting');
      pass.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateZ(0)`;
    } else if (activePass) {
      resetPass();
    }
  }, { passive: true, signal });

  document.addEventListener('pointerleave', resetPass, { passive: true, signal });
  window.addEventListener('blur', resetPass, { passive: true, signal });
  return resetPass;
}

export function destroyGraphicsEngine() {
  fxState.mounted = false;
  if (fxState.controller) {
    fxState.controller.abort();
    fxState.controller = null;
  }
  if (fxState.motionCleanup) {
    fxState.motionCleanup();
    fxState.motionCleanup = null;
  }
  if (fxState.particleBurst) {
    fxState.particleBurst.clear();
    fxState.particleBurst = null;
  }
  if (fxState.glControl) {
    fxState.glControl.destroy();
    fxState.glControl = null;
  }
  fxState.rootEl = null;
  delete document.documentElement.dataset.fx;
}

export function initGraphicsEngine({ rootEl, onToast } = {}) {
  destroyGraphicsEngine();
  if (!rootEl) return;

  const ac = new AbortController();
  fxState.controller = ac;
  fxState.rootEl = rootEl;
  fxState.mounted = true;

  fxState.particleBurst = initCanvas2DParticles(rootEl.querySelector('#v5-fx-canvas'), ac.signal);
  fxState.glControl = initWebGLInkBackdrop(rootEl.querySelector('#v5-ink-gl'), ac.signal);
  initPointerSheenAndTilt(rootEl, ac.signal);
  syncFxUi();

  const toggleBtn = rootEl.querySelector('#fx-toggle-btn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      if (fxState.reducedMotion) {
        onToast?.('系统已开启「减弱动态效果」，已自动保持静态模式');
        return;
      }
      fxState.userEnabled = !fxState.userEnabled;
      localStorage.setItem(FX_STORAGE_KEY, fxState.userEnabled ? '1' : '0');
      syncFxUi();
      onToast?.(fxState.userEnabled ? '已开启水墨 GPU 视效与粒子动画' : '已切换为极简静态模式');
    }, { signal: ac.signal });
  }

  if (reducedMotionQuery) {
    const onMotionChange = (ev) => {
      fxState.reducedMotion = Boolean(ev.matches);
      syncFxUi();
    };
    if (typeof reducedMotionQuery.addEventListener === 'function') {
      reducedMotionQuery.addEventListener('change', onMotionChange, { signal: ac.signal });
    } else if (typeof reducedMotionQuery.addListener === 'function') {
      reducedMotionQuery.addListener(onMotionChange);
      fxState.motionCleanup = () => reducedMotionQuery.removeListener(onMotionChange);
    }
  }
}
