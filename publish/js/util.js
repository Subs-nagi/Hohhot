/* ============================================================================
 *  util.js  —— 通用工具: 温度配色 / 数学 / 2D 迷你图 / 3D 文字标签
 *  全部挂在全局 window.U 下, 经典 <script> 加载, 兼容 file:// 直接打开
 * ========================================================================== */
(function () {
  "use strict";

  const U = {};

  /* ---------- 基础数学 ---------- */
  U.clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  U.lerp = (a, b, t) => a + (b - a) * t;
  U.map = (v, a, b, c, d) => c + ((v - a) / (b - a)) * (d - c);
  U.smooth = (t) => t * t * (3 - 2 * t);

  /* ---------- 温度配色 (冷蓝 → 暖红 感知渐变) ---------- */
  // 锚点: [位置0~1, [r,g,b]]
  const STOPS = [
    [0.00, [37, 52, 120]],   // 深蓝   极寒
    [0.14, [40, 100, 210]],  // 蓝
    [0.30, [34, 200, 235]],  // 青
    [0.45, [52, 211, 153]],  // 绿
    [0.60, [220, 220, 90]],  // 黄
    [0.74, [251, 146, 60]],  // 橙
    [0.88, [239, 80, 70]],   // 红
    [1.00, [150, 25, 35]],   // 暗红   极热
  ];

  U.tempColorRGB = function (t01) {
    t01 = U.clamp(t01, 0, 1);
    for (let i = 0; i < STOPS.length - 1; i++) {
      const [p0, c0] = STOPS[i], [p1, c1] = STOPS[i + 1];
      if (t01 >= p0 && t01 <= p1) {
        const f = (t01 - p0) / (p1 - p0);
        return [
          Math.round(U.lerp(c0[0], c1[0], f)),
          Math.round(U.lerp(c0[1], c1[1], f)),
          Math.round(U.lerp(c0[2], c1[2], f)),
        ];
      }
    }
    return STOPS[STOPS.length - 1][1];
  };

  U.tempColorCSS = function (t01) {
    const c = U.tempColorRGB(t01);
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  };

  // 由真实温度 + 全局范围得到 THREE.Color
  U.makeTempColor = function (THREE, temp, tmin, tmax) {
    const c = U.tempColorRGB((temp - tmin) / (tmax - tmin));
    return new THREE.Color(c[0] / 255, c[1] / 255, c[2] / 255);
  };

  /* ---------- 3D 文字标签 (canvas 贴图 Sprite) ---------- */
  U.makeLabel = function (THREE, text, opts) {
    opts = opts || {};
    const fs = opts.fontSize || 48;
    const color = opts.color || "#cfe3ff";
    const pad = opts.pad || 8;
    const cv = document.createElement("canvas");
    const ctx = cv.getContext("2d");
    const font = `600 ${fs}px "Segoe UI","Microsoft YaHei",sans-serif`;
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + pad * 2;
    const h = fs + pad * 2;
    cv.width = w; cv.height = h;
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    if (opts.bg) { ctx.fillStyle = opts.bg; U.roundRect(ctx, 0, 0, w, h, 8); ctx.fill(); }
    if (opts.glow) { ctx.shadowColor = color; ctx.shadowBlur = 12; }
    ctx.fillStyle = color;
    ctx.fillText(text, w / 2, h / 2);
    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: opts.depthTest !== false });
    const sp = new THREE.Sprite(mat);
    const scale = (opts.scale || 1);
    sp.scale.set((w / h) * scale, scale, 1);
    sp.userData.isLabel = true;
    return sp;
  };

  U.roundRect = function (ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };

  /* ---------- 轻量 2D 画布图表 (用于右侧信息面板) ---------- */
  // 折线图: series = [{name,color,data:[{x,y}],dashed?}], 自动坐标轴
  U.lineChart = function (canvas, series, cfg) {
    cfg = cfg || {};
    const ctx = canvas.getContext("2d");
    const DPR = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return false;                 // 布局未就绪, 交由调用方重试
    canvas.width = W * DPR; canvas.height = H * DPR;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const m = cfg.margin || { l: 38, r: 12, t: 14, b: 24 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;

    let xs = [], ys = [];
    series.forEach(s => s.data.forEach(p => { xs.push(p.x); ys.push(p.y); }));
    if (!xs.length) return;
    let xmin = cfg.xmin != null ? cfg.xmin : Math.min(...xs);
    let xmax = cfg.xmax != null ? cfg.xmax : Math.max(...xs);
    let ymin = cfg.ymin != null ? cfg.ymin : Math.min(...ys);
    let ymax = cfg.ymax != null ? cfg.ymax : Math.max(...ys);
    if (ymin === ymax) { ymin -= 1; ymax += 1; }
    const padY = (ymax - ymin) * 0.08; ymin -= padY; ymax += padY;
    const X = x => m.l + U.map(x, xmin, xmax, 0, pw);
    const Y = y => m.t + U.map(y, ymin, ymax, ph, 0);

    // 网格 + Y 轴刻度
    ctx.strokeStyle = "rgba(120,150,200,0.13)";
    ctx.fillStyle = "rgba(180,200,230,0.55)";
    ctx.lineWidth = 1;
    ctx.font = '10px "Segoe UI",sans-serif';
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    const ticks = cfg.yticks || 4;
    for (let i = 0; i <= ticks; i++) {
      const yv = U.lerp(ymin, ymax, i / ticks);
      const yp = Y(yv);
      ctx.beginPath(); ctx.moveTo(m.l, yp); ctx.lineTo(W - m.r, yp); ctx.stroke();
      ctx.fillText(yv.toFixed(cfg.ydec != null ? cfg.ydec : 0), m.l - 5, yp);
    }
    // 0 线高亮
    if (ymin < 0 && ymax > 0) {
      ctx.strokeStyle = "rgba(180,200,240,0.35)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(m.l, Y(0)); ctx.lineTo(W - m.r, Y(0)); ctx.stroke();
      ctx.setLineDash([]);
    }
    // X 轴标签
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    (cfg.xlabels || []).forEach(t => {
      ctx.fillStyle = "rgba(180,200,230,0.55)";
      ctx.fillText(t.label, X(t.x), H - m.b + 5);
    });

    // 数据线
    series.forEach(s => {
      if (s.area) {
        const g = ctx.createLinearGradient(0, m.t, 0, m.t + ph);
        g.addColorStop(0, s.color + "55"); g.addColorStop(1, s.color + "05");
        ctx.fillStyle = g;
        ctx.beginPath();
        s.data.forEach((p, i) => i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y)));
        ctx.lineTo(X(s.data[s.data.length - 1].x), Y(ymin));
        ctx.lineTo(X(s.data[0].x), Y(ymin));
        ctx.closePath(); ctx.fill();
      }
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width || 2;
      if (s.dashed) ctx.setLineDash([5, 4]); else ctx.setLineDash([]);
      ctx.beginPath();
      s.data.forEach((p, i) => i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y)));
      ctx.stroke();
      ctx.setLineDash([]);
      if (s.dots) {
        ctx.fillStyle = s.color;
        s.data.forEach(p => { ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), s.dots, 0, 7); ctx.fill(); });
      }
    });
  };

  // 柱状图: data=[{label,value,color}]
  U.barChart = function (canvas, data, cfg) {
    cfg = cfg || {};
    const ctx = canvas.getContext("2d");
    const DPR = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return false;                 // 布局未就绪, 交由调用方重试
    canvas.width = W * DPR; canvas.height = H * DPR;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const m = cfg.margin || { l: 30, r: 8, t: 12, b: 22 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    let vmax = cfg.ymax != null ? cfg.ymax : Math.max(...data.map(d => d.value), 1);
    let vmin = Math.min(0, ...data.map(d => d.value));
    const Y = v => m.t + U.map(v, vmin, vmax, ph, 0);
    const n = data.length;
    const bw = pw / n * 0.66;
    ctx.strokeStyle = "rgba(120,150,200,0.13)";
    ctx.fillStyle = "rgba(180,200,230,0.5)";
    ctx.font = '10px "Segoe UI",sans-serif';
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (let i = 0; i <= 3; i++) {
      const vv = U.lerp(vmin, vmax, i / 3), yp = Y(vv);
      ctx.beginPath(); ctx.moveTo(m.l, yp); ctx.lineTo(W - m.r, yp); ctx.stroke();
      ctx.fillText(vv.toFixed(0), m.l - 4, yp);
    }
    data.forEach((d, i) => {
      const cx = m.l + pw * (i + 0.5) / n;
      const y0 = Y(Math.max(0, d.value)), y1 = Y(Math.min(0, d.value));
      ctx.fillStyle = d.color;
      U.roundRect(ctx, cx - bw / 2, y0, bw, Math.max(1, y1 - y0), 2); ctx.fill();
      if (cfg.labelEvery == null || i % cfg.labelEvery === 0) {
        ctx.fillStyle = "rgba(180,200,230,0.55)";
        ctx.textAlign = "center"; ctx.textBaseline = "top";
        ctx.fillText(d.label, cx, H - m.b + 4);
      }
    });
  };

  /* ---------- 数字滚动动画 ---------- */
  U.countUp = function (el, to, dec, suffix, dur) {
    dur = dur || 1100; suffix = suffix || "";
    const from = 0, t0 = performance.now();
    function step(now) {
      const k = U.clamp((now - t0) / dur, 0, 1);
      const v = U.lerp(from, to, U.smooth(k));
      el.textContent = v.toFixed(dec) + suffix;
      if (k < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
    // 兜底: 即使 rAF 被节流/暂停, 也保证最终数值正确显示
    setTimeout(() => { el.textContent = to.toFixed(dec) + suffix; }, dur + 80);
  };

  U.MONTHS = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月",
    "9月", "10月", "11月", "12月"];

  window.U = U;
})();
