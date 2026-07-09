/* ============================================================================
 *  app.js —— 呼和浩特市气温三维可视化系统  (Three.js r128, 经典全局脚本)
 *  五大视图: 气候地形 / 气候螺旋 / 极端气温 / 趋势预测 / 7日预测
 * ========================================================================== */
(function () {
  "use strict";
  const D = window.HHHT_DATA;
  const P = window.HHHT_PAPER;            // 论文权威结果常量 (data/paper.js)
  const W = window.HHHT_WEATHER || null;   // 每日天气现象编码: 雾雨雪冰雹雷暴龙卷
  const THREE = window.THREE;
  if (!D || !P || !THREE) { alert("数据或 Three.js 未加载"); return; }

  const TMIN = D.meta.tempMin, TMAX = D.meta.tempMax;     // 日均温配色范围
  const HS = 0.95;                                        // 温度→高度 比例
  const tcol = (t) => U.makeTempColor(THREE, t, TMIN, TMAX);

  /* ---------------- 渲染器 / 场景 / 相机 ---------------- */
  const stage = document.getElementById("stage");
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(stage.clientWidth, stage.clientHeight);
  renderer.outputEncoding = THREE.sRGBEncoding;
  stage.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x05070f, 0.0011);

  const camera = new THREE.PerspectiveCamera(
    52, stage.clientWidth / stage.clientHeight, 0.1, 3000);
  camera.position.set(150, 120, 180);

  const controls = new THREE.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.minDistance = 60;
  controls.maxDistance = 1100;
  controls.maxPolarAngle = Math.PI * 0.92;

  /* ---------------- 灯光 ---------------- */
  scene.add(new THREE.HemisphereLight(0x9fc0ff, 0x202a3a, 0.62));
  scene.add(new THREE.AmbientLight(0xffffff, 0.34));
  const key = new THREE.DirectionalLight(0xffffff, 0.9);
  key.position.set(120, 220, 90); scene.add(key);
  const rim = new THREE.DirectionalLight(0x66ccff, 0.35);
  rim.position.set(-150, 60, -120); scene.add(rim);

  /* 背景由 system.html 的全屏原始视频承担，Three.js 仅渲染数据主体。 */

  /* ---------------- 相机过渡 ---------------- */
  const camFrom = new THREE.Vector3(), camTo = new THREE.Vector3();
  const tgtFrom = new THREE.Vector3(), tgtTo = new THREE.Vector3();
  let transStart = 0, transOn = false;
  const TRANS_MS = 850;
  let lastFrame = null;     // 记录视图机位(横屏基准), 供窗口缩放时重新取景
  // 自适应取景: 窄视口(竖屏)时沿视线方向拉远, 保证内容横向不被裁剪
  function frameView(px, py, pz, tx, ty, tz, animate) {
    lastFrame = [px, py, pz, tx, ty, tz];
    const aspect = camera.aspect || 1.6;
    let f = aspect < 1.45 ? 1.45 / aspect : 1;
    f = Math.min(f, 2.7);
    const tgt = new THREE.Vector3(tx, ty, tz);
    const pos = new THREE.Vector3(px - tx, py - ty, pz - tz).multiplyScalar(f).add(tgt);
    if (animate === false) {
      camera.position.copy(pos); controls.target.copy(tgt); transOn = false;
    } else {
      camFrom.copy(camera.position); camTo.copy(pos);
      tgtFrom.copy(controls.target); tgtTo.copy(tgt);
      transStart = performance.now(); transOn = true;
    }
  }
  // 墙钟动画进度 [0,1]: 与帧率无关, 低帧率下仍按时长完成
  const prog01 = (start, dur) => U.clamp((performance.now() - start) / dur, 0, 1);

  /* ---------------- 月份/年份 坐标轴辅助 ---------------- */
  const MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365];
  const COLS = D.grid.cols, YEARS = D.grid.years, NY = YEARS.length;
  const HALFW = 150, HALFD = 78;                          // 地形footprint
  const dayToX = (i) => U.map(i, 0, COLS - 1, -HALFW, HALFW);
  const yearToZ = (j) => U.map(j, 0, NY - 1, -HALFD, HALFD);

  /* ============================================================
   *  视图基类: 每个视图返回 group, 并实现 update(t)/dispose()
   * ========================================================== */
  let current = null;            // {group, update, dispose, name}
  let fcModel = "sarima";        // 预测视图当前模型 (sarima/holtwinters/linear/naive)
  let fcQueryIdx = 6;            // 预测查询时间点 (0..83, 默认 2024-07)
  function clearView() {
    stage.classList.remove("daily7-mode");
    stage.classList.remove("analytics-mode");
    document.body.classList.remove("daily7-active");
    document.body.classList.remove("analytics-active");
    const d7 = stage.querySelector(".daily7-panel");
    if (d7) d7.remove();
    stage.querySelectorAll(".analytics-panel").forEach(p => p.remove());
    controls.enabled = true;
    if (!current) return;
    if (current.dispose) current.dispose();
    if (current.group) {
      scene.remove(current.group);
      current.group.traverse(o => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          if (o.material.map) o.material.map.dispose();
          o.material.dispose();
        }
      });
    }
    current = null;
  }

  /* ===================== 视图① 气候地形 ===================== */
  function buildTerrain() {
    const group = new THREE.Group();
    const rows = NY, cols = COLS;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(rows * cols * 3);
    const col = new Float32Array(rows * cols * 3);
    const avg = D.grid.avg;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const idx = (j * cols + i) * 3;
        const t = avg[j][i];
        pos[idx] = dayToX(i);
        pos[idx + 1] = t * HS;
        pos[idx + 2] = yearToZ(j);
        const c = tcol(t);
        col[idx] = c.r; col[idx + 1] = c.g; col[idx + 2] = c.b;
      }
    }
    const indices = [];
    for (let j = 0; j < rows - 1; j++) {
      for (let i = 0; i < cols - 1; i++) {
        const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    geo.setIndex(indices);
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.62, metalness: 0.04,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = "terrainMesh";
    group.add(mesh);

    // 0℃ 参考面
    const planeG = new THREE.PlaneGeometry(HALFW * 2 + 8, HALFD * 2 + 8);
    const plane = new THREE.Mesh(planeG, new THREE.MeshBasicMaterial(
      { color: 0x7fe9ff, transparent: true, opacity: 0.07, side: THREE.DoubleSide }));
    plane.rotation.x = -Math.PI / 2; plane.position.y = 0; group.add(plane);

    // 月份标签 (前缘)
    for (let m = 0; m < 12; m++) {
      const mid = (MONTH_START[m] + MONTH_START[m + 1]) / 2;
      const lb = U.makeLabel(THREE, U.MONTHS[m], { fontSize: 38, color: "#bcd3ff", scale: 7 });
      lb.position.set(dayToX(mid), -2, HALFD + 14);
      group.add(lb);
    }
    // 年份标签 (左缘, 隔年)
    for (let j = 0; j < NY; j++) {
      if (j % 2 && j !== NY - 1) continue;
      const lb = U.makeLabel(THREE, "" + YEARS[j], { fontSize: 34, color: "#9fb6e6", scale: 6.5 });
      lb.position.set(-HALFW - 18, 2, yearToZ(j));
      group.add(lb);
    }
    // 温度刻度 (右后竖轴)
    for (let tv = -20; tv <= 30; tv += 10) {
      const lb = U.makeLabel(THREE, (tv > 0 ? "+" : "") + tv + "℃",
        { fontSize: 30, color: tv === 0 ? "#7fe9ff" : "#8fa6cf", scale: 6 });
      lb.position.set(HALFW + 16, tv * HS, -HALFD);
      group.add(lb);
    }

    scene.add(group);
    const t0 = performance.now();
    current = {
      group, name: "terrain",
      update: () => {
        const k = prog01(t0, 1100);
        group.scale.y = U.smooth(k);
        return k < 1;
      },
      dispose: () => {},
      mesh,
    };
    frameView(150, 118, 188, 0, 4, 0);
  }

  /* ===================== 视图② 气候螺旋 ===================== */
  function buildSpiral() {
    const group = new THREE.Group();
    const S = D.spiral, n = S.length;
    const rMin = 16, rMax = 52, yLo = -64, yHi = 64;
    const pts = [], cols = [];
    for (let k = 0; k < n; k++) {
      const month = S[k].month, t = S[k].avg;
      const ang = (month - 1) / 12 * Math.PI * 2 - Math.PI / 2;
      const rad = U.map(t, TMIN, TMAX, rMin, rMax);
      const y = U.map(k, 0, n - 1, yLo, yHi);
      pts.push(new THREE.Vector3(rad * Math.cos(ang), y, rad * Math.sin(ang)));
      cols.push(tcol(t));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const TUBES = n * 6;
    const tube = new THREE.TubeGeometry(curve, TUBES, 1.7, 10, false);
    // 逐顶点配色 (按管段参数 → 温度色)
    const vc = new Float32Array(tube.attributes.position.count * 3);
    const rings = TUBES + 1, radial = 11;
    for (let r = 0; r < rings; r++) {
      const tt = r / (rings - 1);
      const fk = U.clamp(tt * (n - 1), 0, n - 1);
      const c0 = cols[Math.floor(fk)], c1 = cols[Math.ceil(fk)];
      const f = fk - Math.floor(fk);
      const cr = U.lerp(c0.r, c1.r, f), cg = U.lerp(c0.g, c1.g, f), cb = U.lerp(c0.b, c1.b, f);
      for (let s = 0; s < radial; s++) {
        const vi = (r * radial + s) * 3;
        vc[vi] = cr; vc[vi + 1] = cg; vc[vi + 2] = cb;
      }
    }
    tube.setAttribute("color", new THREE.BufferAttribute(vc, 3));
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.35, metalness: 0.15,
      emissive: 0x111418, emissiveIntensity: 0.6,
    });
    const mesh = new THREE.Mesh(tube, mat);
    group.add(mesh);

    // 中心轴
    const axisG = new THREE.CylinderGeometry(0.3, 0.3, (yHi - yLo) + 20, 8);
    group.add(new THREE.Mesh(axisG, new THREE.MeshBasicMaterial(
      { color: 0x3b4a6a, transparent: true, opacity: 0.5 })));

    // 月份标签 (顶环)
    for (let m = 0; m < 12; m++) {
      const ang = m / 12 * Math.PI * 2 - Math.PI / 2;
      const lb = U.makeLabel(THREE, U.MONTHS[m], { fontSize: 34, color: "#bcd3ff", scale: 7 });
      lb.position.set((rMax + 12) * Math.cos(ang), yHi + 12, (rMax + 12) * Math.sin(ang));
      group.add(lb);
    }
    // 年份刻度 (竖轴, 起止与中段)
    [0, NY - 1].concat([Math.floor(NY / 2)]).forEach(j => {
      const y = U.map(j * 12, 0, n - 1, yLo, yHi);
      const lb = U.makeLabel(THREE, "" + YEARS[j], { fontSize: 30, color: "#9fb6e6", scale: 6 });
      lb.position.set(rMax + 16, y, 0); group.add(lb);
    });

    scene.add(group);
    // 揭示动画: drawRange 渐增
    const totalIndex = tube.index.count;
    tube.setDrawRange(0, 0);
    const t0 = performance.now();
    current = {
      group, name: "spiral",
      update: () => {
        const k = prog01(t0, 2400);
        tube.setDrawRange(0, Math.floor(U.smooth(k) * totalIndex));
        return k < 1;
      },
      dispose: () => {},
    };
    frameView(0, 36, 168, 0, 0, 0);
  }

  /* ===================== 视图③ 极端气温 ===================== */
  function buildExtremes() {
    const group = new THREE.Group();
    const ext = D.extremes.byYear;
    const maxC = Math.max(...ext.map(e => Math.max(e.hot, e.cold)));
    const barScale = 90 / maxC;
    const halfW = 150;
    const x = (i) => U.map(i, 0, NY - 1, -halfW, halfW);
    const bars = [];

    // 底盘网格
    const grid = new THREE.GridHelper(halfW * 2 + 20, 22, 0x2a3550, 0x18202f);
    grid.position.y = 0; group.add(grid);

    function addBar(i, count, z, color, isHot) {
      const h = Math.max(0.5, count * barScale);
      const g = new THREE.BoxGeometry(7.5, h, 7.5);
      const m = new THREE.MeshStandardMaterial({
        color, roughness: 0.4, metalness: 0.1,
        emissive: color, emissiveIntensity: 0.25,
      });
      const b = new THREE.Mesh(g, m);
      b.position.set(x(i), 0, z);
      b.scale.y = 0.001;
      b.userData = { h, target: h };
      group.add(b); bars.push(b);
      // 数值标签
      const lb = U.makeLabel(THREE, "" + count,
        { fontSize: 30, color: isHot ? "#ffd0a8" : "#a8d8ff", scale: 5.2 });
      lb.position.set(x(i), h + 7, z);
      lb.userData.baseY = h + 7; lb.userData.hideTill = 0.85;
      b.userData.label = lb;
      group.add(lb);
    }
    ext.forEach((e, i) => {
      addBar(i, e.hot, 22, new THREE.Color(0xff6a3d), true);
      addBar(i, e.cold, -22, new THREE.Color(0x3d9bff), false);
    });

    // 年份标签
    ext.forEach((e, i) => {
      if (i % 2 && i !== NY - 1) return;
      const lb = U.makeLabel(THREE, "'" + ("" + e.year).slice(2),
        { fontSize: 28, color: "#9fb6e6", scale: 5 });
      lb.position.set(x(i), -6, 40); group.add(lb);
    });
    // 系列标签
    const hL = U.makeLabel(THREE, "极端高温日数 (Tmax≥" + P.extremes.hotP90 + "℃ 或 ≥35℃)",
      { fontSize: 32, color: "#ff8a5c", scale: 9.2 });
    hL.position.set(-halfW + 40, 96, 22); group.add(hL);
    const cL = U.makeLabel(THREE, "极端低温日数 (Tmin≤" + P.extremes.coldP10 + "℃ 或 ≤−20℃)",
      { fontSize: 32, color: "#5cb0ff", scale: 9.2 });
    cL.position.set(-halfW + 40, 80, -22); group.add(cL);

    scene.add(group);
    const t0 = performance.now();
    current = {
      group, name: "extremes",
      update: () => {
        const prog = prog01(t0, 1500);
        const e = U.smooth(prog);
        bars.forEach(b => {
          b.scale.y = Math.max(0.001, e);
          b.position.y = (b.userData.h * b.scale.y) / 2;
          if (b.userData.label)
            b.userData.label.material.opacity = U.clamp((prog - 0.7) / 0.3, 0, 1);
        });
        return prog < 1;
      },
      dispose: () => {},
    };
    frameView(8, 92, 196, 0, 30, 0);
  }

  /* ===================== 视图④ 趋势预测 ===================== */
  function buildForecast(keepCam) {
    const group = new THREE.Group();
    const FM = D.forecastModels;
    const model = FM.models.find(m => m.key === fcModel) || FM.models[0];
    const hist = D.monthly.map(m => m.avg);            // 240
    const fut = model.future.map(f => f.val);          // 84 (2024—2030)
    const all = hist.concat(fut);
    const N = all.length, splitX = hist.length;        // 240
    const halfW = 150;
    const xAt = (k) => U.map(k, 0, N - 1, -halfW, halfW);
    const futColor = new THREE.Color(model.color);
    const pts = [], cols = [];
    for (let k = 0; k < N; k++) {
      const t = all[k];
      pts.push(new THREE.Vector3(xAt(k), t * HS, 0));
      cols.push(k < splitX ? tcol(t) : futColor);
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const TUB = N * 4;
    const tube = new THREE.TubeGeometry(curve, TUB, 1.5, 9, false);
    const vc = new Float32Array(tube.attributes.position.count * 3);
    const rings = TUB + 1, radial = 10;
    for (let r = 0; r < rings; r++) {
      const fk = U.clamp(r / (rings - 1) * (N - 1), 0, N - 1);
      const c0 = cols[Math.floor(fk)], c1 = cols[Math.ceil(fk)], f = fk - Math.floor(fk);
      const cr = U.lerp(c0.r, c1.r, f), cg = U.lerp(c0.g, c1.g, f), cb = U.lerp(c0.b, c1.b, f);
      for (let s = 0; s < radial; s++) {
        const vi = (r * radial + s) * 3; vc[vi] = cr; vc[vi + 1] = cg; vc[vi + 2] = cb;
      }
    }
    tube.setAttribute("color", new THREE.BufferAttribute(vc, 3));
    const mesh = new THREE.Mesh(tube, new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.4, metalness: 0.12,
      emissive: 0x141414, emissiveIntensity: 0.5,
    }));
    group.add(mesh);

    // 95% 置信区间带 (lo~hi, 所选模型) —— 锚定于预测起点的半透明色带
    (function ciBand() {
      const st = [{ x: xAt(splitX - 1), lo: hist[splitX - 1], hi: hist[splitX - 1] }];
      model.future.forEach((c, j) => st.push({ x: xAt(splitX + j), lo: c.lo, hi: c.hi }));
      const verts = [];
      for (let j = 0; j < st.length - 1; j++) {
        const a = st[j], b = st[j + 1];
        const aL = [a.x, a.lo * HS, 0], aH = [a.x, a.hi * HS, 0];
        const bL = [b.x, b.lo * HS, 0], bH = [b.x, b.hi * HS, 0];
        verts.push(...aL, ...bL, ...aH, ...aH, ...bL, ...bH);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(verts), 3));
      group.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({
        color: futColor, transparent: true, opacity: 0.15,
        side: THREE.DoubleSide, depthWrite: false,
      })));
    })();

    // 预测段发光外壳 (突出预测结果)
    const futPts = pts.slice(splitX - 1);
    const glowMat = new THREE.MeshBasicMaterial({
      color: futColor, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    group.add(new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(futPts), futPts.length * 3, 2.9, 8, false),
      glowMat));

    // 年均温升温脊线 (回归直线)
    const aSlopeY = (D.trend.fitEnd - D.trend.fitStart);
    const trendGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(xAt(0), D.trend.fitStart * HS, 0),
      new THREE.Vector3(xAt(splitX - 1), D.trend.fitEnd * HS, 0),
    ]);
    group.add(new THREE.Line(trendGeo, new THREE.LineDashedMaterial(
      { color: 0xff5566, dashSize: 4, gapSize: 3 }).clone()));

    // 0℃ 基线
    const baseGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-halfW, 0, 0), new THREE.Vector3(halfW, 0, 0)]);
    group.add(new THREE.Line(baseGeo, new THREE.LineBasicMaterial(
      { color: 0x7fe9ff, transparent: true, opacity: 0.4 })));

    // “现在” 分隔面
    const sepX = xAt(splitX - 0.5);
    const sepG = new THREE.PlaneGeometry(2, 110);
    const sep = new THREE.Mesh(sepG, new THREE.MeshBasicMaterial(
      { color: 0xffc24d, transparent: true, opacity: 0.22, side: THREE.DoubleSide }));
    sep.position.set(sepX, 0, 0); group.add(sep);
    const nowL = U.makeLabel(THREE, "预测起点 →", { fontSize: 28, color: "#ffc24d", scale: 6.5 });
    nowL.position.set(sepX + 14, 50, 0); group.add(nowL);

    // 年份刻度: 历史 (每4年) + 预测 (2024/26/28/30)
    for (let y = 0; y < NY; y += 4) {
      const lb = U.makeLabel(THREE, "" + YEARS[y], { fontSize: 26, color: "#9fb6e6", scale: 5.2 });
      lb.position.set(xAt(y * 12), -34, 0); group.add(lb);
    }
    for (let yr = 0; yr <= (FM.endYear - FM.startYear); yr += 2) {
      const lb = U.makeLabel(THREE, "" + (FM.startYear + yr),
        { fontSize: 26, color: "#ffce8a", scale: 5.2 });
      lb.position.set(xAt(splitX + yr * 12), -34, 0); group.add(lb);
    }
    // 温度刻度
    for (let tv = -20; tv <= 30; tv += 10) {
      const lb = U.makeLabel(THREE, (tv > 0 ? "+" : "") + tv + "℃",
        { fontSize: 26, color: tv === 0 ? "#7fe9ff" : "#8fa6cf", scale: 5 });
      lb.position.set(-halfW - 16, tv * HS, 0); group.add(lb);
    }

    // 预测时间点查询标记 (发光球 + 落差虚线 + 数值标签)
    const qGroup = new THREE.Group(); group.add(qGroup);
    const qSphere = new THREE.Mesh(new THREE.SphereGeometry(3.6, 20, 16),
      new THREE.MeshStandardMaterial({ color: futColor, emissive: futColor, emissiveIntensity: 1.0, roughness: 0.3 }));
    const qRing = new THREE.Mesh(new THREE.RingGeometry(5, 6.6, 28),
      new THREE.MeshBasicMaterial({ color: futColor, transparent: true, opacity: 0.5, side: THREE.DoubleSide }));
    const qDropGeo = new THREE.BufferGeometry();
    const qDrop = new THREE.Line(qDropGeo, new THREE.LineDashedMaterial(
      { color: futColor, dashSize: 3, gapSize: 2.2, transparent: true, opacity: 0.7 }));
    qGroup.add(qSphere, qRing, qDrop);
    let qLabel = null;
    function setMarker(idx) {
      idx = U.clamp(idx, 0, model.future.length - 1);
      const f = model.future[idx], x = xAt(splitX + idx), y = f.val * HS;
      qSphere.position.set(x, y, 0); qRing.position.set(x, y, 0);
      qDropGeo.setFromPoints([new THREE.Vector3(x, y, 0), new THREE.Vector3(x, 0, 0)]);
      qDrop.computeLineDistances();
      if (qLabel) { qGroup.remove(qLabel); if (qLabel.material.map) qLabel.material.map.dispose(); qLabel.material.dispose(); }
      const yy = FM.startYear + Math.floor(idx / 12), mm = idx % 12 + 1;
      qLabel = U.makeLabel(THREE, yy + "·" + mm + "月  " + f.val.toFixed(1) + "℃",
        { fontSize: 30, color: "#ffffff", bg: "rgba(10,16,30,.82)", glow: true, scale: 7.2, depthTest: false });
      qLabel.position.set(x, y + 17, 0); qGroup.add(qLabel);
    }
    setMarker(fcQueryIdx);

    scene.add(group);
    const totalIndex = tube.index.count;
    const reveal = !keepCam;                       // 首次进入才播放揭示动画, 切换模型即时重绘
    tube.setDrawRange(0, reveal ? 0 : totalIndex);
    glowMat.opacity = reveal ? 0 : 0.22;
    const t0 = performance.now();
    current = {
      group, name: "forecast", queryUpdate: setMarker,
      update: () => {
        if (!reveal) return false;
        const k = prog01(t0, 2200);
        tube.setDrawRange(0, Math.floor(U.smooth(k) * totalIndex));
        glowMat.opacity = U.clamp((k - 0.5) / 0.5, 0, 1) * 0.22;
        return k < 1;
      },
      dispose: () => {},
    };
    if (!keepCam) frameView(0, 64, 178, 0, 2, 0);
  }

  /* ============================================================
   *  视图切换 + 右侧信息面板
   * ========================================================== */
  const D7_MIN = "2004-01-01", D7_MAX = "2023-12-25", DAY_MS = 86400000;
  const D7_MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  let d7Date = "2014-07-23", d7Resize = null;
  const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const yearOptions = YEARS.map(y => `<option value="${y}">${y}</option>`).join("");
  let calendarYear = 2023, calendarPick = { month: 6, day: 30 };
  let compareA = "2004-2013", compareB = "2014-2023";
  let probabilityState = { month: 7, op: ">=", threshold: 30 };
  let utilityState = { heat: 1000, saving: 1.0, price: 80, cost: 300 };

  function makeAnalyticPanel(cls) {
    const group = new THREE.Group(); scene.add(group);
    controls.enabled = false;
    stage.classList.add("analytics-mode");
    document.body.classList.add("analytics-active");
    const panel = document.createElement("div");
    panel.className = "analytics-panel " + cls;
    stage.appendChild(panel);
    return { group, panel };
  }

  function yearIdx(year) { return YEARS.indexOf(+year); }
  function monthDayIndex(month, day) { return MONTH_START[month - 1] + day - 1; }
  function dayTemp(year, month, day) {
    const yi = yearIdx(year);
    if (yi < 0 || day < 1 || day > DAYS_IN_MONTH[month - 1]) return null;
    return D.grid.avg[yi][monthDayIndex(month, day)];
  }
  function monthTemps(year, month) {
    const yi = yearIdx(year), start = MONTH_START[month - 1], len = DAYS_IN_MONTH[month - 1];
    return yi < 0 ? [] : D.grid.avg[yi].slice(start, start + len);
  }
  function monthAvg(year, month) {
    const vals = monthTemps(year, month);
    return vals.reduce((s, v) => s + v, 0) / vals.length;
  }
  function rangeYears(key) {
    const p = key.split("-").map(Number);
    return YEARS.filter(y => y >= p[0] && y <= p[1]);
  }
  function rangeMonthlyAvg(key) {
    const ys = rangeYears(key);
    return Array.from({ length: 12 }, (_, m) => {
      const v = ys.reduce((s, y) => s + monthAvg(y, m + 1), 0) / ys.length;
      return +v.toFixed(2);
    });
  }
  function dayHistory(month, day) {
    return YEARS.map(year => ({ year, value: dayTemp(year, month, day) })).filter(d => d.value != null);
  }
  function annualHDD(year) {
    const yi = yearIdx(year);
    if (yi < 0) return 0;
    return D.grid.avg[yi].reduce((s, t) => s + Math.max(18 - t, 0), 0);
  }
  function hddSeries() { return YEARS.map(year => ({ year, value: annualHDD(year) })); }
  function simpleLinear(points) {
    const n = points.length;
    const sx = points.reduce((s, p) => s + p.x, 0);
    const sy = points.reduce((s, p) => s + p.y, 0);
    const sxy = points.reduce((s, p) => s + p.x * p.y, 0);
    const sx2 = points.reduce((s, p) => s + p.x * p.x, 0);
    const b = (n * sxy - sx * sy) / Math.max(1e-9, n * sx2 - sx * sx);
    const a = sy / n - b * sx / n;
    return { a, b, at: x => a + b * x };
  }
  function allMonthValues(month) {
    const out = [];
    YEARS.forEach(year => monthTemps(year, month).forEach((value, day) => out.push({ year, day: day + 1, value })));
    return out;
  }
  function probabilityResult() {
    const vals = allMonthValues(probabilityState.month);
    const hit = vals.filter(d => probabilityState.op === ">=" ? d.value >= probabilityState.threshold : d.value <= probabilityState.threshold);
    return { vals, hit, pct: vals.length ? hit.length / vals.length * 100 : 0, daysPerYear: vals.length ? hit.length / NY : 0 };
  }
  function tempCSS(v) { return U.tempColorCSS((v - TMIN) / (TMAX - TMIN)); }

  function drawCanvas(canvas, painter) {
    const ctx = canvas.getContext("2d"), dpr = Math.min(devicePixelRatio || 1, 2);
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return false;
    canvas.width = W * dpr; canvas.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    painter(ctx, W, H);
    return true;
  }
  function drawAxes(ctx, W, H, pad, ymin, ymax, ydec) {
    const Y = v => pad.t + (ymax - v) * (H - pad.t - pad.b) / (ymax - ymin);
    ctx.strokeStyle = "rgba(120,160,230,.15)";
    ctx.fillStyle = "rgba(185,205,235,.72)";
    ctx.font = '10px "Segoe UI","Microsoft YaHei",sans-serif';
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (let i = 0; i <= 4; i++) {
      const val = ymin + (ymax - ymin) * i / 4, y = Y(val);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
      ctx.fillText(val.toFixed(ydec || 0), pad.l - 7, y);
    }
    if (ymin < 0 && ymax > 0) {
      ctx.strokeStyle = "rgba(180,200,240,.35)";
      ctx.beginPath(); ctx.moveTo(pad.l, Y(0)); ctx.lineTo(W - pad.r, Y(0)); ctx.stroke();
    }
    return Y;
  }
  function drawStageLine(canvas, series, opts) {
    opts = opts || {};
    drawCanvas(canvas, (ctx, W, H) => {
      const pad = opts.pad || { l: 50, r: 28, t: 24, b: 38 };
      const all = series.flatMap(s => s.data.map(p => p.y));
      let ymin = opts.ymin != null ? opts.ymin : Math.min(...all);
      let ymax = opts.ymax != null ? opts.ymax : Math.max(...all);
      const py = Math.max(1, (ymax - ymin) * .12); ymin -= py; ymax += py;
      if (opts.includeZero) { ymin = Math.min(ymin, 0); ymax = Math.max(ymax, 0); }
      const Y = drawAxes(ctx, W, H, pad, ymin, ymax, opts.ydec);
      const xmin = opts.xmin != null ? opts.xmin : Math.min(...series.flatMap(s => s.data.map(p => p.x)));
      const xmax = opts.xmax != null ? opts.xmax : Math.max(...series.flatMap(s => s.data.map(p => p.x)));
      const X = x => pad.l + (x - xmin) * (W - pad.l - pad.r) / Math.max(1, xmax - xmin);
      series.forEach(s => {
        ctx.strokeStyle = s.color; ctx.lineWidth = s.width || 2.4; ctx.setLineDash(s.dashed ? [6, 5] : []);
        ctx.beginPath(); s.data.forEach((p, i) => i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))); ctx.stroke();
        ctx.setLineDash([]);
        if (s.dots) {
          ctx.fillStyle = s.color;
          s.data.forEach(p => { ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), s.dots, 0, 7); ctx.fill(); });
        }
      });
      ctx.fillStyle = "rgba(185,205,235,.72)"; ctx.textAlign = "center"; ctx.textBaseline = "top";
      (opts.labels || []).forEach(l => ctx.fillText(l.label, X(l.x), H - pad.b + 10));
    });
  }
  function drawStageBars(canvas, data, opts) {
    opts = opts || {};
    drawCanvas(canvas, (ctx, W, H) => {
      const pad = opts.pad || { l: 48, r: 24, t: 26, b: 38 };
      let ymin = opts.ymin != null ? opts.ymin : Math.min(0, ...data.map(d => d.value));
      let ymax = opts.ymax != null ? opts.ymax : Math.max(...data.map(d => d.value));
      const py = Math.max(1, (ymax - ymin) * .1); ymin -= py; ymax += py;
      const Y = drawAxes(ctx, W, H, pad, ymin, ymax, opts.ydec);
      const n = data.length, pw = W - pad.l - pad.r, bw = Math.max(3, pw / n * (opts.barRatio || .62));
      data.forEach((d, i) => {
        const x = pad.l + pw * (i + .5) / n;
        const y0 = Y(0), y1 = Y(d.value), h = Math.max(1, Math.abs(y1 - y0));
        ctx.fillStyle = d.color || (d.value >= 0 ? "#c96c55" : "#5b93cc");
        U.roundRect(ctx, x - bw / 2, Math.min(y0, y1), bw, h, 2); ctx.fill();
      });
      ctx.fillStyle = "rgba(185,205,235,.72)"; ctx.textAlign = "center"; ctx.textBaseline = "top";
      (opts.labels || []).forEach(l => {
        const i = data.findIndex(d => d.label === l.x || d.year === l.x);
        if (i >= 0) ctx.fillText(l.label || l.x, pad.l + pw * (i + .5) / n, H - pad.b + 10);
      });
    });
  }

  function utcDate(s) { return new Date(s + "T00:00:00Z"); }
  function isoDate(d) { return d.toISOString().slice(0, 10); }
  function addDays(d, n) { return new Date(d.getTime() + n * DAY_MS); }
  function d7Index(d) {
    const m = d.getUTCMonth(), day = d.getUTCDate();
    if (m === 1 && day === 29) return 58.5;
    return D7_MONTH_START[m] + day - 1;
  }
  function d7GridValue(row, idx) {
    if (idx % 1) return (row[Math.floor(idx)] + row[Math.ceil(idx)]) / 2;
    return row[idx];
  }
  function d7Actual(d) {
    const yi = d.getUTCFullYear() - YEARS[0];
    if (yi < 0 || yi >= NY) return null;
    return d7GridValue(D.grid.avg[yi], d7Index(d));
  }
  function d7Climate(idx, excludeYear) {
    let sum = 0, count = 0;
    for (let y = 0; y < NY; y++) {
      if (YEARS[y] === excludeYear) continue;
      for (let off = -7; off <= 7; off++) {
        let k = Math.round(idx) + off;
        k = (k % 365 + 365) % 365;
        sum += D.grid.avg[y][k]; count++;
      }
    }
    return count ? sum / count : 0;
  }
  function d7Baseline(d, excludeYear) {
    let base = d7Climate(d7Index(d), excludeYear);
    if (d.getUTCFullYear() >= 2024) {
      const perYear = (D.trend.annualWarmingPerDecade || 0) / 10;
      base += perYear * (d.getUTCFullYear() - 2013.5);
    }
    return base;
  }
  function d7Forecast(startISO) {
    const start = utcDate(startISO), phi = D.forecastDaily.phi;
    const prev = addDays(start, -1);
    const prevActual = d7Actual(prev);
    const firstYear = start.getUTCFullYear();
    let anom = prevActual == null ? 0 : prevActual - d7Baseline(prev, firstYear <= 2023 ? firstYear : null);
    const out = [];
    for (let i = 0; i < 7; i++) {
      const date = addDays(start, i), year = date.getUTCFullYear();
      const actual = d7Actual(date);
      const exclude = actual == null ? null : year;
      anom *= phi;
      const pred = d7Baseline(date, exclude) + anom;
      const sigma = D.forecastDaily.validation.rmse *
        Math.sqrt((1 - Math.pow(phi, 2 * (i + 1))) / Math.max(1e-6, 1 - phi * phi));
      out.push({ date, actual, pred, lo: pred - 1.96 * sigma, hi: pred + 1.96 * sigma });
    }
    return out;
  }
  function d7Metrics(rows) {
    const paired = rows.filter(r => r.actual != null);
    if (!paired.length) return null;
    const mae = paired.reduce((s, r) => s + Math.abs(r.actual - r.pred), 0) / paired.length;
    const rmse = Math.sqrt(paired.reduce((s, r) => s + Math.pow(r.actual - r.pred, 2), 0) / paired.length);
    return { mae, rmse, n: paired.length };
  }
  function d7TempColor(v) { return U.tempColorCSS(U.clamp((v - TMIN) / (TMAX - TMIN), 0, 1)); }
  function d7DateLabel(d) { return (d.getUTCMonth() + 1) + "月" + d.getUTCDate() + "日"; }
  function d7WeekLabel(d, i) {
    const weeks = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    return i === 0 ? "今天" : weeks[d.getUTCDay()];
  }
  function d7WeatherCode(d) {
    return W && W.byDate ? W.byDate[isoDate(d)] : "";
  }
  function d7WeatherState(code, temp) {
    code = (code || "000000").padEnd(6, "0");
    const fog = code[0] === "1", rain = code[1] === "1", snow = code[2] === "1";
    const hail = code[3] === "1", thunder = code[4] === "1", tornado = code[5] === "1";
    const tempCls = temp >= 28 ? "hot" : temp < 6 ? "cold" : temp < 18 ? "cool" : "";
    if (tornado) return { label: "强对流", cls: `storm ${tempCls}`, layers: '<i class="w7-storm"></i>' };
    if (thunder) return { label: rain ? "雷阵雨" : "雷暴", cls: `storm ${tempCls}`, layers: '<i class="w7-rain"></i><i class="w7-storm"></i>' };
    if (hail) return { label: rain ? "雨夹冰雹" : "冰雹", cls: `hail ${tempCls}`, layers: '<i class="w7-rain"></i><i class="w7-hail"></i>' };
    if (snow) return { label: rain ? "雨夹雪" : "降雪", cls: `snow ${tempCls}`, layers: '<i class="w7-snow"></i>' };
    if (rain) return { label: "降雨", cls: `rain ${tempCls}`, layers: '<i class="w7-rain"></i>' };
    if (fog) return { label: "雾", cls: `fog ${tempCls}`, layers: '<i class="w7-fog"></i>' };
    return { label: "晴/少云", cls: tempCls, layers: "" };
  }
  function updateWeather7(rows) {
    const widget = document.getElementById("weather7Widget");
    const list = document.getElementById("weather7List");
    const range = document.getElementById("weather7Range");
    if (!widget || !list || !range || !rows || rows.length < 7) return;
    range.textContent = d7DateLabel(rows[0].date) + " - " + d7DateLabel(rows[6].date);
    list.innerHTML = rows.map((r, i) => {
      const state = d7WeatherState(d7WeatherCode(r.date), r.pred);
      const note = state.label;
      return `<div class="w7-day" style="--c:${d7TempColor(r.pred)}">` +
        `<div class="w7-name">${d7WeekLabel(r.date, i)}</div>` +
        `<div class="w7-date">${d7DateLabel(r.date)}</div>` +
        `<div class="w7-symbol ${state.cls}" title="${state.label}">${state.layers}</div>` +
        `<div class="w7-temp">${r.pred.toFixed(1)}<small>°C</small></div>` +
        `<div class="w7-note">${note}</div></div>`;
    }).join("");
  }
  function d7Draw(canvas, rows) {
    const ctx = canvas.getContext("2d"), dpr = Math.min(devicePixelRatio || 1, 2);
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    canvas.width = W * dpr; canvas.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pad = { l: 46, r: 20, t: 22, b: 42 };
    const vals = rows.flatMap(r => [r.lo, r.hi, r.actual]).filter(v => v != null);
    let ymin = Math.floor(Math.min(...vals) / 5) * 5, ymax = Math.ceil(Math.max(...vals) / 5) * 5;
    if (ymax - ymin < 10) { ymin -= 5; ymax += 5; }
    const x = i => pad.l + i * (W - pad.l - pad.r) / 6;
    const y = v => pad.t + (ymax - v) * (H - pad.t - pad.b) / (ymax - ymin);
    ctx.clearRect(0, 0, W, H); ctx.font = '10px "Segoe UI","Microsoft YaHei"';
    ctx.strokeStyle = "rgba(120,160,230,.13)"; ctx.fillStyle = "#7185ad"; ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const val = ymin + (ymax - ymin) * i / 4, yy = y(val);
      ctx.beginPath(); ctx.moveTo(pad.l, yy); ctx.lineTo(W - pad.r, yy); ctx.stroke();
      ctx.textAlign = "right"; ctx.fillText(val.toFixed(0) + "°", pad.l - 8, yy + 3);
    }
    const grad = ctx.createLinearGradient(0, pad.t, 0, H - pad.b);
    grad.addColorStop(0, "rgba(255,176,83,.20)"); grad.addColorStop(1, "rgba(255,176,83,.025)");
    ctx.beginPath(); rows.forEach((r, i) => i ? ctx.lineTo(x(i), y(r.hi)) : ctx.moveTo(x(i), y(r.hi)));
    for (let i = rows.length - 1; i >= 0; i--) ctx.lineTo(x(i), y(rows[i].lo));
    ctx.closePath(); ctx.fillStyle = grad; ctx.fill();
    function line(key, color, dash) {
      let begun = false; ctx.beginPath();
      rows.forEach((r, i) => { if (r[key] == null) return; begun ? ctx.lineTo(x(i), y(r[key])) : ctx.moveTo(x(i), y(r[key])); begun = true; });
      ctx.strokeStyle = color; ctx.lineWidth = 2.4; ctx.setLineDash(dash || []); ctx.stroke(); ctx.setLineDash([]);
      rows.forEach((r, i) => { if (r[key] == null) return; ctx.beginPath(); ctx.arc(x(i), y(r[key]), 3.2, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill(); });
    }
    line("actual", "#5cc8ff"); line("pred", "#ffb053", [5, 4]);
    rows.forEach((r, i) => { ctx.fillStyle = "#7c91b8"; ctx.textAlign = "center"; ctx.fillText(d7DateLabel(r.date), x(i), H - 18); });
    canvas._d7 = { rows, x, y };
  }
  function d7BindTip(canvas, tip) {
    canvas.onpointermove = e => {
      if (!canvas._d7) return;
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      let idx = 0, best = Infinity;
      canvas._d7.rows.forEach((r, i) => { const dd = Math.abs(canvas._d7.x(i) - px); if (dd < best) { best = dd; idx = i; } });
      const r = canvas._d7.rows[idx];
      tip.innerHTML = `<b>${isoDate(r.date)}</b><br>预测 ${r.pred.toFixed(1)}℃` +
        (r.actual == null ? `<br>95%区间 ${r.lo.toFixed(1)}～${r.hi.toFixed(1)}℃` : `<br>实测 ${r.actual.toFixed(1)}℃ · 误差 ${(r.pred-r.actual).toFixed(1)}℃`);
      tip.style.display = "block"; tip.style.left = Math.min(rect.width - 160, Math.max(8, px + 12)) + "px";
      tip.style.top = Math.max(42, e.clientY - rect.top - 54) + "px";
    };
    canvas.onpointerleave = () => { tip.style.display = "none"; };
  }
  function d7Update(panel, startISO) {
    if (startISO < D7_MIN) startISO = D7_MIN;
    if (startISO > D7_MAX) startISO = D7_MAX;
    const input = panel.querySelector("#d7Date");
    if (input && input.value !== startISO) input.value = startISO;
    d7Date = startISO;
    const rows = d7Forecast(startISO), met = d7Metrics(rows);
    const futureOnly = rows.every(r => r.actual == null);
    const mixed = !futureOnly && rows.some(r => r.actual == null);
    const mode = panel.querySelector(".d7-mode");
    mode.textContent = futureOnly ? "超出历史范围" : mixed ? "实测 / 外推交界" : "历史回溯检验";
    mode.classList.toggle("future", futureOnly || mixed);
    panel.querySelector(".d7-days").innerHTML = rows.map((r, i) => {
      const err = r.actual == null ? "无实测 · 展示置信区间" : `实测 <b>${r.actual.toFixed(1)}℃</b> · Δ ${(r.pred-r.actual).toFixed(1)}`;
      return `<div class="d7-day" style="--c:${d7TempColor(r.pred)}"><div class="d7-dow">第 ${i+1} 天</div>` +
        `<div class="d7-md">${d7DateLabel(r.date)}</div><div class="d7-pred">${r.pred.toFixed(1)}<small>℃</small></div>` +
        `<div class="d7-actual">${err}</div></div>`;
    }).join("");
    const canvas = panel.querySelector(".d7-chart"), chartTip = panel.querySelector(".d7-tip");
    d7Draw(canvas, rows); d7BindTip(canvas, chartTip);
    updateWeather7(rows);
    infoPanel("daily7", { rows, met, futureOnly, mixed });
  }
  function buildDaily7() {
    const group = new THREE.Group(); scene.add(group);
    stage.classList.add("daily7-mode"); document.body.classList.add("daily7-active");
    const panel = document.createElement("div"); panel.className = "daily7-panel";
    panel.innerHTML = `<div class="d7-toolbar"><div class="d7-field"><label for="d7Date">7 天起始日期</label>` +
      `<input class="d7-date" id="d7Date" type="date" min="${D7_MIN}" max="${D7_MAX}" value="${d7Date}"></div>` +
      `<button class="d7-random" id="d7Random" type="button">随机抽取 7 天</button>` +
      `<div class="d7-range"><b>可选范围 ${D7_MIN} — ${D7_MAX}</b>仅显示 2004—2023 年历史实测回溯</div></div>` +
      `<div class="d7-chart-card"><div class="d7-card-head"><div><h3>日均温预测与实测对照</h3>` +
      `<div class="d7-legend"><span><i style="--c:#5cc8ff"></i>实测</span><span><i style="--c:#ffb053"></i>预测</span><span>浅色带为 95% 预测区间</span></div></div>` +
      `<span class="d7-mode"></span></div><canvas class="d7-chart"></canvas><div class="d7-tip"></div></div><div class="d7-days"></div>`;
    stage.appendChild(panel);
    panel.querySelector("#d7Date").addEventListener("change", e => d7Update(panel, e.target.value));
    panel.querySelector("#d7Random").addEventListener("click", () => {
      const min = utcDate(D7_MIN).getTime(), max = utcDate(D7_MAX).getTime();
      const t = min + Math.floor(Math.random() * (Math.floor((max-min)/DAY_MS) + 1)) * DAY_MS;
      const value = isoDate(new Date(t)); panel.querySelector("#d7Date").value = value; d7Update(panel, value);
    });
    d7Resize = () => { if (current && current.name === "daily7") d7Update(panel, d7Date); };
    current = { group, name: "daily7", update: () => false, dispose: () => { d7Resize = null; } };
    d7Update(panel, d7Date);
  }

  function buildCalendar() {
    const made = makeAnalyticPanel("calendar-view"), panel = made.panel;
    panel.innerHTML = `<div class="analytics-toolbar"><h2>气温档案 · 全年日历热力图</h2>` +
      `<div class="tool-row"><label>年份 <select id="calYear">${yearOptions}</select></label>` +
      `<span class="temp-legend"><i></i><b>冷</b><b>暖</b></span></div></div>` +
      `<section class="chart-card heatmap-card"><div class="card-head"><h3>气温档案 · 全年日历热力图</h3>` +
      `<small>点击任一天查看 2004—2023 的同日对比</small></div><div class="calendar-grid" id="calGrid"></div></section>` +
      `<section class="chart-card"><div class="card-head"><h3>历史上的同一天 · 2004—2023</h3>` +
      `<small id="sameDayLabel"></small></div><canvas id="sameDayChart" class="stage-chart"></canvas></section>`;
    panel.querySelector("#calYear").value = calendarYear;
    panel.querySelector("#calYear").addEventListener("change", e => { calendarYear = +e.target.value; updateCalendar(panel); });
    current = { group: made.group, name: "calendar", update: () => false, dispose: () => {} };
    updateCalendar(panel);
  }
  function updateCalendar(panel) {
    const grid = panel.querySelector("#calGrid");
    const months = [];
    for (let m = 1; m <= 12; m++) {
      const cells = monthTemps(calendarYear, m).map((v, i) => {
        const d = i + 1, on = calendarPick.month === m && calendarPick.day === d;
        return `<button class="cal-cell${on ? " on" : ""}" data-m="${m}" data-d="${d}" style="--c:${tempCSS(v)}" title="${calendarYear}-${m}-${d} ${v.toFixed(1)}℃"></button>`;
      }).join("");
      months.push(`<div class="cal-month"><b>${m}月</b><div class="cal-days">${cells}</div></div>`);
    }
    grid.innerHTML = months.join("");
    grid.querySelectorAll(".cal-cell").forEach(c => c.addEventListener("click", () => {
      calendarPick = { month: +c.dataset.m, day: +c.dataset.d };
      updateCalendar(panel);
    }));
    const hist = dayHistory(calendarPick.month, calendarPick.day);
    const vals = hist.map(d => d.value);
    const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
    panel.querySelector("#sameDayLabel").textContent =
      `${calendarPick.month}月${calendarPick.day}日 · 历年均值 ${avg.toFixed(1)}℃ · 金色=${calendarYear}`;
    drawStageBars(panel.querySelector("#sameDayChart"), hist.map(d => ({
      year: d.year, label: d.year, value: d.value, color: d.year === calendarYear ? "#ffd08a" : tempCSS(d.value),
    })), { ydec: 0, labels: [2004, 2008, 2012, 2016, 2020, 2023].map(x => ({ x, label: "" + x })) });
    infoPanel("calendar");
  }

  function buildCompare() {
    const made = makeAnalyticPanel("compare-view"), panel = made.panel;
    const opts = ["2004-2013", "2009-2018", "2014-2023"].map(v => `<option value="${v}">${v}</option>`).join("");
    panel.innerHTML = `<div class="analytics-toolbar"><h2>时段对比 · 逐月均温叠加</h2>` +
      `<div class="tool-row"><label>A <select id="cmpA">${opts}</select></label><span>对比</span>` +
      `<label>B <select id="cmpB">${opts}</select></label></div></div>` +
      `<section class="chart-card tall"><div class="card-head"><h3>时段对比 · 逐月均温叠加</h3>` +
      `<small>A/B 为所选年份范围的月均温</small></div><canvas id="cmpLine" class="stage-chart"></canvas></section>` +
      `<section class="chart-card"><div class="card-head"><h3>逐月差值（B - A，℃）</h3>` +
      `<small id="cmpSummary"></small></div><canvas id="cmpBars" class="stage-chart"></canvas></section>`;
    panel.querySelector("#cmpA").value = compareA;
    panel.querySelector("#cmpB").value = compareB;
    panel.querySelector("#cmpA").addEventListener("change", e => { compareA = e.target.value; updateCompare(panel); });
    panel.querySelector("#cmpB").addEventListener("change", e => { compareB = e.target.value; updateCompare(panel); });
    current = { group: made.group, name: "compare", update: () => false, dispose: () => {} };
    updateCompare(panel);
  }
  function updateCompare(panel) {
    const a = rangeMonthlyAvg(compareA), b = rangeMonthlyAvg(compareB);
    const diff = b.map((v, i) => +(v - a[i]).toFixed(2));
    drawStageLine(panel.querySelector("#cmpLine"), [
      { color: "#5cc8ff", width: 2.6, dots: 2.2, data: a.map((y, i) => ({ x: i + 1, y })) },
      { color: "#ffd08a", width: 2.6, dots: 2.2, data: b.map((y, i) => ({ x: i + 1, y })) },
    ], { xmin: 1, xmax: 12, ydec: 0, labels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(x => ({ x, label: "" + x })) });
    drawStageBars(panel.querySelector("#cmpBars"), diff.map((value, i) => ({
      label: i + 1, value, color: value >= 0 ? "#c96c55" : "#5b93cc",
    })), { ydec: 1, labels: [1, 3, 5, 7, 9, 12].map(x => ({ x, label: "" + x })) });
    const mean = diff.reduce((s, v) => s + v, 0) / diff.length;
    const maxI = diff.reduce((bi, v, i) => Math.abs(v) > Math.abs(diff[bi]) ? i : bi, 0);
    panel.querySelector("#cmpSummary").textContent = `年均差 ${mean >= 0 ? "+" : ""}${mean.toFixed(2)}℃ · 最大月差 ${maxI + 1}月 ${diff[maxI] >= 0 ? "+" : ""}${diff[maxI].toFixed(2)}℃`;
    infoPanel("compare");
  }

  function buildProbability() {
    const made = makeAnalyticPanel("probability-view"), panel = made.panel;
    const monthOptions = U.MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("");
    panel.innerHTML = `<div class="analytics-toolbar"><h2>气温概率查询 · 阈值与天数</h2>` +
      `<div class="tool-row"><label>月份 <select id="probMonth">${monthOptions}</select></label>` +
      `<label>日均温 <select id="probOp"><option value=">=">≥</option><option value="<=">≤</option></select></label>` +
      `<label><input id="probThreshold" type="number" step="1" min="-30" max="35"> ℃</label></div></div>` +
      `<section class="chart-card probability-card"><div class="prob-kpi"><b id="probPct">--</b>` +
      `<span id="probDesc">历史概率</span></div><canvas id="probHist" class="stage-chart"></canvas></section>`;
    panel.querySelector("#probMonth").value = probabilityState.month;
    panel.querySelector("#probOp").value = probabilityState.op;
    panel.querySelector("#probThreshold").value = probabilityState.threshold;
    panel.querySelectorAll("select,input").forEach(el => el.addEventListener("input", () => {
      probabilityState.month = +panel.querySelector("#probMonth").value;
      probabilityState.op = panel.querySelector("#probOp").value;
      probabilityState.threshold = +panel.querySelector("#probThreshold").value;
      updateProbability(panel);
    }));
    current = { group: made.group, name: "probability", update: () => false, dispose: () => {} };
    updateProbability(panel);
  }
  function updateProbability(panel) {
    const res = probabilityResult();
    panel.querySelector("#probPct").textContent = res.pct.toFixed(1) + "%";
    panel.querySelector("#probDesc").textContent = `${probabilityState.month}月日均温 ${probabilityState.op} ${probabilityState.threshold}℃ · 折合年均 ${res.daysPerYear.toFixed(1)} 天`;
    drawCanvas(panel.querySelector("#probHist"), (ctx, W, H) => {
      const vals = res.vals.map(d => d.value);
      const min = Math.floor(Math.min(...vals)), max = Math.ceil(Math.max(...vals));
      const bins = Array.from({ length: Math.max(8, max - min + 1) }, (_, i) => ({ x0: min + i, count: 0 }));
      vals.forEach(v => { const i = U.clamp(Math.floor(v - min), 0, bins.length - 1); bins[i].count++; });
      const pad = { l: 48, r: 28, t: 40, b: 36 };
      const ymax = Math.max(...bins.map(b => b.count));
      const Y = drawAxes(ctx, W, H, pad, 0, ymax, 0);
      const pw = W - pad.l - pad.r, bw = pw / bins.length * .9;
      bins.forEach((b, i) => {
        const x = pad.l + pw * (i + .5) / bins.length, h = Y(0) - Y(b.count);
        ctx.fillStyle = (probabilityState.op === ">=" ? b.x0 >= probabilityState.threshold : b.x0 <= probabilityState.threshold) ? "#ff6a3d" : "rgba(190,190,180,.26)";
        U.roundRect(ctx, x - bw / 2, Y(b.count), bw, Math.max(1, h), 2); ctx.fill();
      });
      const tx = pad.l + (probabilityState.threshold - min) * pw / Math.max(1, bins.length - 1);
      ctx.strokeStyle = "#f3f6ff"; ctx.setLineDash([4, 4]); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(tx, pad.t); ctx.lineTo(tx, H - pad.b); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = "#f3f6ff"; ctx.textAlign = "left"; ctx.textBaseline = "top"; ctx.fillText(probabilityState.threshold + "℃", tx + 5, pad.t + 4);
      ctx.fillStyle = "rgba(185,205,235,.72)"; ctx.textAlign = "center";
      [min, Math.round((min + max) / 2), max].forEach(v => ctx.fillText(v + "℃", pad.l + (v - min) * pw / Math.max(1, bins.length - 1), H - 22));
    });
    infoPanel("probability");
  }

  function buildUtility() {
    const made = makeAnalyticPanel("utility-view"), panel = made.panel;
    panel.innerHTML = `<div class="analytics-toolbar"><h2>应用价值 · 从气温数据到供暖调度与城市决策</h2></div>` +
      `<div class="kpi-grid" id="utilityKpis"></div>` +
      `<section class="chart-card"><div class="card-head"><h3>供暖能源优化 · 采暖度日(HDD) 逐年变化</h3>` +
      `<small>HDD = Σ max(18℃ - 日均温, 0)</small></div><canvas id="hddChart" class="stage-chart"></canvas></section>` +
      `<section class="chart-card utility-calc"><div><h3>成本-效益测算器 · 每 1000 万 GJ 年供热量</h3>` +
      `<div class="calc-controls"><label>年供热量(万GJ)<input id="uHeat" type="number" value="${utilityState.heat}"></label>` +
      `<label>节能比例 <input id="uSaving" type="range" min="0.5" max="2" step="0.1" value="${utilityState.saving}"><b id="uSavingVal"></b></label>` +
      `<label>单位热价(元/GJ)<input id="uPrice" type="number" value="${utilityState.price}"></label>` +
      `<label>年度试点成本(万元)<input id="uCost" type="range" min="0" max="600" step="10" value="${utilityState.cost}"><b id="uCostVal"></b></label></div></div>` +
      `<div class="calc-result" id="uResult"></div></section>` +
      `<section class="chart-card utility-society"><h3>社会效益 · 供暖保障风险降低</h3>` +
      `<p class="utility-note">基准：100 个重点供热单元、一个采暖季 10 次重点低温过程。</p>` +
      `<table class="utility-table"><thead><tr><th>情景</th><th>有效提前保障比例</th><th>采暖季提前保障单元/次数</th></tr></thead>` +
      `<tbody><tr><td>保守</td><td>10%</td><td>100</td></tr><tr><td>中性</td><td>20%</td><td><em>200</em></td></tr>` +
      `<tr><td>乐观</td><td>30%</td><td>300</td></tr></tbody></table></section>` +
      `<section class="chart-card"><h3>扩展应用方向</h3><div class="application-grid">` +
      `<article><b>极端气温风险管理</b><span>预警高/低温历史识别与趋势，为城市应急预案和资源配置提供背景。</span></article>` +
      `<article><b>数据要素价值链</b><span>数据采集、清洗治理、建模分析、变化研判、成本效益到决策支撑。</span></article>` +
      `<article><b>更多场景</b><span>能源调度、城市治理与应急、气象服务、农业、草原文旅、公共卫生。</span></article>` +
      `</div></section>`;
    ["uHeat", "uSaving", "uPrice", "uCost"].forEach(id => panel.querySelector("#" + id).addEventListener("input", () => updateUtility(panel)));
    current = { group: made.group, name: "utility", update: () => false, dispose: () => {} };
    updateUtility(panel);
  }
  function updateUtility(panel) {
    utilityState.heat = +panel.querySelector("#uHeat").value;
    utilityState.saving = +panel.querySelector("#uSaving").value;
    utilityState.price = +panel.querySelector("#uPrice").value;
    utilityState.cost = +panel.querySelector("#uCost").value;
    panel.querySelector("#uSavingVal").textContent = utilityState.saving.toFixed(1) + "%";
    panel.querySelector("#uCostVal").textContent = utilityState.cost.toFixed(0);
    const hdd = hddSeries();
    const lin = simpleLinear(hdd.map(d => ({ x: d.year, y: d.value })));
    drawStageBars(panel.querySelector("#hddChart"), hdd.map(d => ({ year: d.year, label: d.year, value: d.value, color: "#5c9bcc" })),
      { ydec: 0, ymin: Math.min(...hdd.map(d => d.value)) - 140, labels: [2004, 2008, 2012, 2016, 2020, 2023].map(x => ({ x, label: "" + x })) });
    const recent = hdd.slice(10).reduce((s, d) => s + d.value, 0) / 10;
    const former = hdd.slice(0, 10).reduce((s, d) => s + d.value, 0) / 10;
    const savedGJ = utilityState.heat * utilityState.saving / 100;
    const savedMoney = savedGJ * utilityState.price;
    const net = savedMoney - utilityState.cost;
    panel.querySelector("#utilityKpis").innerHTML =
      `<div class="u-kpi blue"><b>${recent.toFixed(0)}</b><span>后十年平均采暖度日 HDD</span></div>` +
      `<div class="u-kpi orange"><b>${((recent - former) / former * 100).toFixed(1)}%</b><span>较前十年下降，采暖需求减弱</span></div>` +
      `<div class="u-kpi yellow"><b>${lin.b.toFixed(0)}</b><span>HDD 线性斜率 / 年</span></div>` +
      `<div class="u-kpi green"><b>~${Math.round(net)}</b><span>中性情景净节约 / 万元</span></div>`;
    panel.querySelector("#uResult").innerHTML = `<dl><dt>年节约热量</dt><dd>${savedGJ.toFixed(0)} 万GJ</dd>` +
      `<dt>年节约金额</dt><dd>${savedMoney.toFixed(0)} 万元</dd><dt>净节约空间</dt><dd class="${net >= 0 ? "pos" : "neg"}">${net >= 0 ? "+" : ""}${net.toFixed(0)} 万元</dd></dl>`;
    infoPanel("utility");
  }

  const VIEWS = {
    terrain: { build: buildTerrain, title: "气候地形 · 20年逐日气温曲面",
      desc: "X 轴为一年中的日期、Z 轴为年份、高度与颜色同表日均温。横向起伏是四季循环，纵深方向缓慢抬升即 20 年升温趋势（经线性回归、Mann–Kendall 检验与 STL 分解共同验证）；夏脊高耸、冬谷深陷，半干旱气候的剧烈季节波动一览无余。" },
    spiral: { build: buildSpiral, title: "气候螺旋 · 月均温时空螺旋",
      desc: "每绕一圈为一年的 12 个月，半径与颜色表月均温（越暖越外凸越红），自下而上为 2004→2023。螺旋整体向外膨胀，直观呈现月度周期性与长期增温。" },
    extremes: { build: buildExtremes, title: "极端气温 · 高温/低温日数",
      desc: "采用本地化分位阈值（P90/P10）结合气象业务标准（≥35℃ / ≤−20℃）的双阈值体系界定极端事件。橙柱为逐年极端高温日数、蓝柱为极端低温日数。" },
    forecast: { build: buildForecast, title: "趋势预测 · SARIMA 月均温时序建模",
      desc: "彩色管为 2004—2023 实测月均温，金色段为 SARIMA 模型对 2024 年的预测、淡黄带为 95% 置信区间；红色虚线为年均温线性升温脊线，Holt–Winters 模型作交叉验证。" },
    daily7: { build: buildDaily7, title: "短期预测 · 任意连续 7 日",
      desc: "选择 2004—2023 年间任一连续 7 天，采用留一年气候态与 AR(1) 距平递推进行历史回溯检验，展示预测值与实测值的逐日对照。" },
    calendar: { build: buildCalendar, title: "气温档案 · 全年日历热力图",
      desc: "把某一年的 365 天逐日均温映射成日历热力图：行代表月份，列代表日期，冷暖颜色直接对应日均温。点击任意日期，可在下方查看 2004—2023 各年的同一天气温对比。" },
    compare: { build: buildCompare, title: "时段对比 · 逐月均温叠加",
      desc: "任选两个年份段叠加对比逐月均温曲线，并给出 B-A 的逐月差值。可用于识别后十年相对前十年的季节性升温、降温或波动差异。" },
    probability: { build: buildProbability, title: "气温概率查询 · 阈值与天数",
      desc: "基于 2004—2023 逐日均温的经验分布，查询某月日均温达到或低于指定阈值的历史发生概率，并折算为平均每年的天数。" },
    utility: { build: buildUtility, title: "应用价值 · 供暖调度与城市决策",
      desc: "把气温规律转化为可测算的供暖节能、采暖度日(HDD)逐年变化、成本-收益测算器和公共治理应用方向。均为情景测算，用于说明数据要素进入业务流程的价值空间。" },
  };

  // 等待画布完成布局再绘制 2D 迷你图 (规避加载期 clientWidth=0)
  function paintMini(drawFn, id) {
    id = id || "mc";
    let tries = 0;
    (function attempt() {
      const cv = document.getElementById(id);
      if (cv && cv.clientWidth > 0 && drawFn(cv) !== false) return;
      if (tries++ < 90) requestAnimationFrame(attempt);
    })();
  }

  function infoPanel(name, d7ctx) {
    const v = VIEWS[name];
    document.getElementById("viewTitle").textContent = v.title;
    const box = document.getElementById("infoBody");
    const ex = D.extremes, fm = D.forecastMonthly, fd = D.forecastDaily, tr = D.trend;
    let html = `<p class="desc">${v.desc}</p>`;

    if (name === "terrain") {
      const pt = P.trend;
      html += metricRow("升温速率", `${pt.ratePerYear} ℃/年（≈${pt.ratePerDecade} ℃/10年）`);
      html += metricRow("20年累计升温", `${pt.cumulative20yr} ℃`);
      html += metricRow("末十年较前十年", `+${pt.decadeDiff} ℃`);
      html += metricRow("Mann–Kendall 检验", `显著升温（p ${pt.mkP}）`);
      html += metricRow("四季升温（春/冬最显著）",
        `春 ${(pt.seasonRatePerYear.spring * 10).toFixed(2)} / 冬 ${(pt.seasonRatePerYear.winter * 10).toFixed(2)} ℃·10a⁻¹`);
      html += `<div class="mini"><div class="mini-t">年均温趋势 (℃)</div><canvas id="mc"></canvas></div>`;
      html += legend();
      paintMini((cv) => U.lineChart(cv, [{
        name: "年均温", color: "#ffb053", area: true, dots: 2.2,
        data: D.annual.map((a, i) => ({ x: a.year, y: a.avg })),
      }, {
        name: "趋势", color: "#ff5566", dashed: true, width: 1.6,
        data: [{ x: YEARS[0], y: tr.fitStart }, { x: YEARS[NY - 1], y: tr.fitEnd }],
      }], { ydec: 1, xlabels: [{ x: 2004, label: "2004" }, { x: 2013, label: "2013" }, { x: 2023, label: "2023" }] }));
    } else if (name === "spiral") {
      html += metricRow("最暖月气候态", climExtreme(true));
      html += metricRow("最冷月气候态", climExtreme(false));
      html += metricRow("年最大月差", monthSpread() + " ℃");
      html += `<div class="mini"><div class="mini-t">月气候态均温 (℃)</div><canvas id="mc"></canvas></div>`;
      html += legend();
      paintMini((cv) => U.barChart(cv,
        D.monthlyClim.map(m => ({
          label: m.month + "", value: m.avg,
          color: U.tempColorCSS((m.avg - TMIN) / (TMAX - TMIN)),
        })), { labelEvery: 1 }));
    } else if (name === "extremes") {
      const xp = P.extremes;
      html += metricRow("极端高温阈值", `P90 ${xp.hotP90}℃ 或 ≥${xp.hotBiz}℃`);
      html += metricRow("极端低温阈值", `P10 ${xp.coldP10}℃ 或 ≤${xp.coldBiz}℃`);
      html += metricRow("20年合计日数", `高温 ${xp.hotTotal} 天 / 低温 ${xp.coldTotal} 天`);
      html += metricRow("高温日数趋势", `${trendStr(xp.hotTrendPerYear)} 天/年（增强）`);
      html += metricRow("低温日数趋势", `${trendStr(xp.coldTrendPerYear)} 天/年（基本平稳）`);
      html += metricRow("低温×年均温", `r=${xp.corrLow.r}（p=${xp.corrLow.p}，显著负相关）`);
      html += metricRow("高温×年均温", `r=+${xp.corrHigh.r}（p=${xp.corrHigh.p}，弱正相关）`);
      html += `<div class="mini"><div class="mini-t">极端事件月分布（橙=高温 蓝=低温）</div><canvas id="mc"></canvas></div>`;
      paintMini((cv) => U.lineChart(cv, [
        { name: "高温", color: "#ff6a3d", area: true, dots: 2, data: ex.byMonth.map(m => ({ x: m.month, y: m.hot })) },
        { name: "低温", color: "#3d9bff", area: true, dots: 2, data: ex.byMonth.map(m => ({ x: m.month, y: m.cold })) },
      ], { ydec: 0, xmin: 1, xmax: 12, xlabels: [1, 3, 5, 7, 9, 11].map(m => ({ x: m, label: m + "月" })) }));
    } else if (name === "daily7") {
      const ctx = d7ctx || (() => {
        const rows = d7Forecast(d7Date), met = d7Metrics(rows);
        return { rows, met, futureOnly: rows.every(r => r.actual == null), mixed: rows.some(r => r.actual == null) && rows.some(r => r.actual != null) };
      })();
      const start = ctx.rows[0].date, finish = ctx.rows[6].date;
      html += `<div class="badge">${isoDate(start)} — ${isoDate(finish)}</div>`;
      html += metricRow("预测方法", "平滑气候态 + AR(1) 距平");
      html += metricRow("AR 系数 φ", D.forecastDaily.phi.toFixed(3));
      html += metricRow("模型验证 MAE", D.forecastDaily.validation.mae.toFixed(2) + " ℃");
      html += metricRow("模型验证 RMSE", D.forecastDaily.validation.rmse.toFixed(2) + " ℃");
      if (ctx.met) {
        html += metricRow("本时段 MAE", ctx.met.mae.toFixed(2) + " ℃");
        html += metricRow("本时段 RMSE", ctx.met.rmse.toFixed(2) + " ℃");
        html += metricRow("实测对照天数", ctx.met.n + " / 7 天");
      }
      html += `<p class="desc2" style="margin-top:14px">历史时段会排除目标年份再计算气候态，减少信息泄漏；当前日期选择范围已限定在 2004—2023 年。</p>`;
    } else if (name === "calendar") {
      const vals = dayHistory(calendarPick.month, calendarPick.day).map(d => d.value);
      const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
      const max = Math.max(...vals), min = Math.min(...vals);
      const spread = max - min;
      const picked = dayTemp(calendarYear, calendarPick.month, calendarPick.day);
      html += metricRow("当前年份/日期", `${calendarYear} 年 ${calendarPick.month}月${calendarPick.day}日`);
      html += metricRow("当日均温", `${picked.toFixed(1)} ℃`);
      html += metricRow("历史同日均值", `${avg.toFixed(1)} ℃`);
      html += metricRow("历史同日范围", `${min.toFixed(1)} ~ ${max.toFixed(1)} ℃`);
      html += metricRow("跨年波动", `${spread.toFixed(1)} ℃`);
      html += `<p class="desc2" style="margin-top:14px">日历热力图保留逐日尺度，适合定位异常日、节气附近的冷暖波动，以及同一日期在不同年份间的差异。</p>`;
    } else if (name === "compare") {
      const a = rangeMonthlyAvg(compareA), b = rangeMonthlyAvg(compareB), diff = b.map((v, i) => v - a[i]);
      const mean = diff.reduce((s, v) => s + v, 0) / diff.length;
      const warmI = diff.reduce((bi, v, i) => v > diff[bi] ? i : bi, 0);
      const coldI = diff.reduce((bi, v, i) => v < diff[bi] ? i : bi, 0);
      html += metricRow("A 时段", compareA);
      html += metricRow("B 时段", compareB);
      html += metricRow("逐月平均差", `${mean >= 0 ? "+" : ""}${mean.toFixed(2)} ℃`);
      html += metricRow("升温最明显月份", `${warmI + 1}月 ${diff[warmI] >= 0 ? "+" : ""}${diff[warmI].toFixed(2)} ℃`);
      html += metricRow("降温/差值最小月份", `${coldI + 1}月 ${diff[coldI] >= 0 ? "+" : ""}${diff[coldI].toFixed(2)} ℃`);
      html += `<p class="desc2" style="margin-top:14px">差值图中红色表示 B 时段偏暖，蓝色表示 B 时段偏冷。前后十年的默认对比对应论文中的阶段性升温判断。</p>`;
    } else if (name === "probability") {
      const r = probabilityResult();
      const hitYears = new Set(r.hit.map(d => d.year)).size;
      html += metricRow("查询月份", `${probabilityState.month}月`);
      html += metricRow("阈值条件", `日均温 ${probabilityState.op} ${probabilityState.threshold} ℃`);
      html += metricRow("命中天数", `${r.hit.length} / ${r.vals.length} 天`);
      html += metricRow("历史概率", `${r.pct.toFixed(2)} %`);
      html += metricRow("折合年均天数", `${r.daysPerYear.toFixed(2)} 天/年`);
      html += metricRow("涉及年份数", `${hitYears} / ${NY} 年`);
      html += `<p class="desc2" style="margin-top:14px">概率来自经验频率，适合辅助出行、供暖调度、阈值预警和极端天气筛查。样本限定为同一月份，避免季节混杂。</p>`;
    } else if (name === "utility") {
      const hdd = hddSeries();
      const recent = hdd.slice(10).reduce((s, d) => s + d.value, 0) / 10;
      const former = hdd.slice(0, 10).reduce((s, d) => s + d.value, 0) / 10;
      const savedGJ = utilityState.heat * utilityState.saving / 100;
      const savedMoney = savedGJ * utilityState.price;
      const net = savedMoney - utilityState.cost;
      html += metricRow("HDD 定义", "Σ max(18℃ - 日均温, 0)");
      html += metricRow("前十年平均 HDD", former.toFixed(0));
      html += metricRow("后十年平均 HDD", recent.toFixed(0));
      html += metricRow("HDD 变化", `${(recent - former).toFixed(0)}（${((recent - former) / former * 100).toFixed(1)}%）`);
      html += metricRow("当前节能情景", `${utilityState.saving.toFixed(1)}% · ${utilityState.heat} 万GJ`);
      html += metricRow("净节约空间", `${net >= 0 ? "+" : ""}${net.toFixed(0)} 万元`);
      html += `<p class="desc2" style="margin-top:14px">测算边界：HDD 由 2004—2023 日均温实时计算；供热量、热价和试点成本为情景参数，并非财政收益承诺。</p>`;
    } else if (name === "forecast") {
      const FM = D.forecastModels;
      const model = FM.models.find(m => m.key === fcModel) || FM.models[0];
      const a0 = model.annual[0], aN = model.annual[model.annual.length - 1], dW = aN - a0;
      const f12 = model.future.slice(0, 12).map(f => f.val);
      // 模型选择器
      html += `<div class="fcsel">` + FM.models.map(m =>
        `<button class="fcbtn${m.key === fcModel ? " on" : ""}" data-fcm="${m.key}" style="--c:${m.color}"><i></i>${m.name}</button>`
      ).join("") + `</div>`;
      // 预测时间点查询卡 (突出预测结果)
      const qf = model.future[fcQueryIdx];
      const qy = FM.startYear + Math.floor(fcQueryIdx / 12), qm = fcQueryIdx % 12 + 1;
      html += `<div class="fcq" style="--c:${model.color}">
        <div class="fcq-row"><span class="fcq-time" id="fcqTime">${qy} 年 ${qm} 月</span><span class="fcq-tag">预测查询</span></div>
        <div class="fcq-val" id="fcqVal">${qf.val.toFixed(1)}<i>℃</i></div>
        <div class="fcq-ci" id="fcqCi">95% 置信区间 ${qf.lo.toFixed(1)} ~ ${qf.hi.toFixed(1)} ℃</div>
        <input class="fcq-slider" id="fcqSlider" type="range" min="0" max="${model.future.length - 1}" value="${fcQueryIdx}">
        <div class="fcq-axis"><span>${FM.startYear}</span><span>${FM.startYear + 3}</span><span>${FM.endYear}</span></div>
      </div>`;
      html += `<div class="badge">${model.short}${model.paper ? " · 论文模型" : ""}</div>`;
      html += `<p class="desc2">${model.note}</p>`;
      html += metricRow("验证 MAE / RMSE", `${model.metrics.mae} / ${model.metrics.rmse} ℃`);
      html += metricRow("验证 sMAPE", `${model.metrics.smape} %`);
      html += metricRow(`${FM.startYear}→${FM.endYear} 年均温`,
        `${a0} → ${aN} ℃（${dW >= 0 ? "+" : ""}${dW.toFixed(2)}）`);
      html += metricRow("2024 月均温区间",
        `${Math.min(...f12).toFixed(1)} ~ ${Math.max(...f12).toFixed(1)} ℃`);
      if (model.key === "sarima") html += metricRow("一致性", "2024 预测与论文表5 吻合");
      html += `<div class="mini"><div class="mini-t">${FM.startYear}—${FM.endYear} 各模型年均温对比 (℃)</div><canvas id="mc"></canvas></div>`;
      html += `<div class="mini"><div class="mini-t">短期日均温：近60日实测 + 未来14日预测 (℃)</div><canvas id="mc2"></canvas></div>`;
      // ① 四模型年均温折线对比 (所选模型加粗)
      paintMini((cv) => {
        const yrs = []; for (let y = FM.startYear; y <= FM.endYear; y++) yrs.push(y);
        return U.lineChart(cv, FM.models.map(m => ({
          name: m.name, color: m.color, width: m.key === fcModel ? 2.6 : 1.2,
          dots: m.key === fcModel ? 2.4 : 0, dashed: !m.paper && m.key !== fcModel,
          data: m.annual.map((v, i) => ({ x: yrs[i], y: v })),
        })), { ydec: 1, xlabels: [FM.startYear, FM.startYear + 3, FM.endYear].map(x => ({ x, label: "" + x })) });
      }, "mc");
      // ② 短期日均温预测 (保留醒目)
      paintMini((cv) => {
        const rec = fd.recent.map((p, i) => ({ x: i, y: p.value }));
        const base = fd.recent.length - 1;
        const fserie = [{ x: base, y: fd.recent[base].value }].concat(
          fd.future.map((p, i) => ({ x: base + 1 + i, y: p.value })));
        return U.lineChart(cv, [
          { name: "实测", color: "#5cc8ff", width: 2, data: rec },
          { name: "预测", color: "#ffc24d", dashed: true, width: 2, dots: 2, data: fserie },
        ], { ydec: 0 });
      }, "mc2");
    }
    box.innerHTML = html;
    // 预测视图: 模型选择按钮 (仅 forecast 存在)
    box.querySelectorAll(".fcbtn").forEach(b => b.addEventListener("click", () => {
      if (b.dataset.fcm === fcModel) return;
      fcModel = b.dataset.fcm;
      clearView(); buildForecast(true); infoPanel("forecast"); kick();
    }));
    // 预测视图: 时间点查询滑杆 (实时更新读数与三维标记, 不重建场景)
    const sl = box.querySelector("#fcqSlider");
    if (sl) {
      const FM = D.forecastModels;
      const md = FM.models.find(m => m.key === fcModel) || FM.models[0];
      sl.addEventListener("input", () => {
        fcQueryIdx = +sl.value;
        const f = md.future[fcQueryIdx];
        const yy = FM.startYear + Math.floor(fcQueryIdx / 12), mm = fcQueryIdx % 12 + 1;
        box.querySelector("#fcqTime").textContent = yy + " 年 " + mm + " 月";
        box.querySelector("#fcqVal").innerHTML = f.val.toFixed(1) + "<i>℃</i>";
        box.querySelector("#fcqCi").textContent =
          "95% 置信区间 " + f.lo.toFixed(1) + " ~ " + f.hi.toFixed(1) + " ℃";
        if (current && current.queryUpdate) current.queryUpdate(fcQueryIdx);
        kick();
      });
    }
  }

  function metricRow(k, v) {
    return `<div class="mrow"><span class="mk">${k}</span><span class="mv">${v}</span></div>`;
  }
  function trendStr(v) { return (v > 0 ? "+" : "") + v; }
  function climExtreme(warm) {
    let best = D.monthlyClim[0];
    D.monthlyClim.forEach(m => { if (warm ? m.avg > best.avg : m.avg < best.avg) best = m; });
    return `${best.month}月 ${best.avg}℃`;
  }
  function monthSpread() {
    const a = D.monthlyClim.map(m => m.avg);
    return (Math.max(...a) - Math.min(...a)).toFixed(1);
  }
  function legend() {
    return `<div class="legend"><div class="lg-bar"></div>
      <div class="lg-lab"><span>${TMIN}℃</span><span>0℃</span><span>${TMAX}℃</span></div></div>`;
  }

  function switchView(name) {
    clearView();
    VIEWS[name].build();
    if (name !== "daily7") infoPanel(name);
    document.querySelectorAll(".tab").forEach(t =>
      t.classList.toggle("on", t.dataset.view === name));
    const hint = document.getElementById("viewHint");
    if (hint) {
      if (name === "daily7") hint.innerHTML = "选择起始日期，或随机抽取连续 7 天。<br>移动到折线节点可查看逐日预测详情。";
      else if (["calendar", "compare", "probability", "utility"].includes(name))
        hint.innerHTML = "在上方控件中切换年份、时段、阈值或情景参数。<br>图表会同步刷新右侧分析指标。";
      else hint.innerHTML = "🖱 拖拽旋转 · 滚轮缩放 · 右键平移<br>将鼠标移到「气候地形」曲面上可查看任一天的气温。";
    }
    if ((name === "daily7" || ["calendar", "compare", "probability", "utility"].includes(name)) && autoRot) {
      autoRot = false;
      document.getElementById("btnRotate").classList.remove("on");
    }
    hideTip();
    if (history.replaceState)
      history.replaceState(null, "", location.pathname + location.search + "#" + name);
    kick();
  }

  /* ---------------- 悬停拾取 (仅地形) ---------------- */
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
  const tip = document.getElementById("tip");
  function hideTip() { tip.style.display = "none"; }
  stage.addEventListener("pointermove", (e) => {
    if (!current || current.name !== "terrain" || !current.mesh) { hideTip(); return; }
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    ray.setFromCamera(mouse, camera);
    const hit = ray.intersectObject(current.mesh, false)[0];
    if (!hit) { hideTip(); return; }
    const p = hit.point;
    const i = Math.round(U.clamp(U.map(p.x, -HALFW, HALFW, 0, COLS - 1), 0, COLS - 1));
    const j = Math.round(U.clamp(U.map(p.z, -HALFD, HALFD, 0, NY - 1), 0, NY - 1));
    let mon = 11; for (let m = 0; m < 12; m++) if (i >= MONTH_START[m] && i < MONTH_START[m + 1]) { mon = m; break; }
    const day = i - MONTH_START[mon] + 1;
    const t = D.grid.avg[j][i];
    tip.innerHTML = `<b>${YEARS[j]} 年 ${mon + 1} 月 ${day} 日</b><br>日均温 <b style="color:${U.tempColorCSS((t - TMIN) / (TMAX - TMIN))}">${t.toFixed(1)} ℃</b>`;
    tip.style.display = "block";
    tip.style.left = (e.clientX - rect.left + 14) + "px";
    tip.style.top = (e.clientY - rect.top + 12) + "px";
  });
  stage.addEventListener("pointerleave", hideTip);

  /* ---------------- 主循环 (按需渲染: 空闲时不占用 GPU) ---------------- */
  let autoRot = false;
  let rafPending = false;
  controls.autoRotateSpeed = 0.6;
  function kick() { if (!rafPending) { rafPending = true; requestAnimationFrame(loop); } }
  controls.addEventListener("change", kick);   // 用户交互/阻尼时唤醒

  function loop() {
    rafPending = false;
    let active = false;
    if (transOn) {
      const e = U.smooth(prog01(transStart, TRANS_MS));
      camera.position.lerpVectors(camFrom, camTo, e);
      controls.target.lerpVectors(tgtFrom, tgtTo, e);
      if (e >= 1) transOn = false;
      active = true;
    }
    controls.autoRotate = autoRot && !transOn;
    if (controls.autoRotate) active = true;
    if (current && current.update && current.update() === true) active = true;
    controls.update();              // 阻尼时会派发 change → kick
    renderer.render(scene, camera);
    if (active) kick();             // 动画进行中则持续渲染
  }

  /* ---------------- UI 绑定 ---------------- */
  document.querySelectorAll(".tab").forEach(t =>
    t.addEventListener("click", () => switchView(t.dataset.view)));
  document.getElementById("btnRotate").addEventListener("click", (e) => {
    autoRot = !autoRot; e.currentTarget.classList.toggle("on", autoRot); kick();
  });
  document.getElementById("btnReset").addEventListener("click", () => {
    if (current) switchView(current.name);
  });
  window.addEventListener("hashchange", () => {
    const v = location.hash.replace("#", "");
    if (VIEWS[v] && (!current || current.name !== v)) switchView(v);
  });

  function resize() {
    const w = stage.clientWidth, h = stage.clientHeight;
    camera.aspect = w / h; camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    if (lastFrame) frameView(lastFrame[0], lastFrame[1], lastFrame[2],
      lastFrame[3], lastFrame[4], lastFrame[5], false);   // 即时重新取景
    if (d7Resize) d7Resize();
    kick();
  }
  window.addEventListener("resize", resize);

  /* ---------------- 顶部统计 + 启动 ---------------- */
  function fillStats() {
    U.countUp(document.getElementById("s-years"), D.meta.years.length, 0);
    U.countUp(document.getElementById("s-days"), D.meta.days, 0);
    U.countUp(document.getElementById("s-warm"), P.trend.cumulative20yr, 2);
    U.countUp(document.getElementById("s-models"), D.forecastModels.models.length, 0);
  }

  fillStats();
  const initView = location.hash.replace("#", "");
  switchView(VIEWS[initView] ? initView : "terrain");
  // 隐藏载入遮罩
  const ld = document.getElementById("loading");
  if (ld) setTimeout(() => { ld.style.opacity = 0; setTimeout(() => ld.remove(), 500); }, 350);

  console.log("呼和浩特气温可视化系统已就绪 ✓",
    `${D.meta.start}~${D.meta.end}, ${D.meta.days}天`);
})();
