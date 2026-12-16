// MazeRunner 웹 화면 - 서버(server.py)의 /api/* 를 호출해 미로를 만들고 그린다.
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const BIT = { T: 1, R: 2, B: 4, L: 8 };
  const DIR = { T: [0, -1], R: [1, 0], B: [0, 1], L: [-1, 0] };

  const st = {
    file: null, imageId: null, point: null,
    maze: null, styled: null, styledImg: null, backgroundImg: null, baseWalls: null,
    view: "maze", mazeView: "maze",
    play: null, savedMode: null, busy: false,
  };

  const cv = $("#cv"), ctx = cv.getContext("2d");

  // ------------------------------------------------------------ 서버 통신
  async function api(path, opts = {}) {
    const res = await fetch(path, opts);
    let data = null;
    try { data = await res.json(); } catch (_) { /* 응답이 JSON 이 아님 */ }
    if (!res.ok) throw new Error((data && data.detail) || `서버 오류 (${res.status})`);
    return data;
  }
  async function checkHealth() {
    const el = $("#status"), txt = el.querySelector("span");
    try {
      await api("/api/health");
      el.className = "status ok";
      txt.textContent = "서버 연결됨";
    } catch (_) {
      el.className = "status bad"; txt.textContent = "서버 연결 안 됨";
    }
  }

  // ------------------------------------------------------------ ① 이미지 입력
  const drop = $("#drop"), fileIn = $("#file");
  const clearPointBtn = $("#clearPoint");
  const cameraDialog = $("#cameraDialog"), cameraPreview = $("#cameraPreview");
  const cameraStatus = $("#cameraStatus"), capturePhoto = $("#capturePhoto");
  let cameraRequest = null;
  let cameraStream = null;

  function clearPoint() {
    st.point = null;
    $("#pin").hidden = true;
    clearPointBtn.hidden = true;
  }

  clearPointBtn.addEventListener("click", () => {
    clearPoint();
    note("선택을 취소했어요. 다음에 미로를 만들 때 물체를 자동으로 찾습니다.");
  });
  function setFile(f) {
    if (st.busy || !f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { toast("JPG · PNG · WEBP 이미지만 올릴 수 있어요.", true); return; }
    st.file = f; st.imageId = null; st.savedMode = null;
    clearPoint();
    stopPlay();
    st.maze = st.styled = st.styledImg = st.backgroundImg = st.baseWalls = null;
    resetMazeZoom();
    const preview = $("#previewImg");
    if (preview.src.startsWith("blob:")) URL.revokeObjectURL(preview.src);
    preview.src = URL.createObjectURL(f);
    ["#newBtn", "#saveBtn", "#printBtn", "#playBtn",
     '.tab[data-view="answer"]', '.tab[data-view="styled"]'].forEach(s => $(s).disabled = true);
    $("#empty").hidden = false;
    $$("#info dd").forEach(item => {
      item.textContent = "-";
      item.className = "";
    });
    setView("maze");
    $("#dropEmpty").hidden = true; $("#dropPreview").hidden = false; $("#pinHint").hidden = false;
    $("#genBtn").disabled = false;
    note("난이도와 벽 재질을 고른 뒤 미로 생성하기를 눌러 주세요.");
  }
  fileIn.addEventListener("change", () => {
    setFile(fileIn.files[0]);
    fileIn.value = "";
  });
  const chooseImage = $("#chooseImage");
  if (chooseImage?.tagName === "BUTTON") {
    chooseImage.addEventListener("click", () => fileIn.click());
  }
  function setCameraStatus(message, error = false) {
    cameraStatus.textContent = message;
    cameraStatus.hidden = !message;
    cameraStatus.classList.toggle("err", error);
  }

  function stopWebCamera() {
    cameraRequest = null;
    cameraStream?.getTracks().forEach(track => track.stop());
    cameraStream = null;
    if (cameraPreview) {
      cameraPreview.srcObject = null;
      cameraPreview.hidden = true;
    }
    if (capturePhoto) capturePhoto.disabled = true;
  }

  async function openWebCamera() {
    if (st.busy || cameraDialog?.open) return;
    if (!cameraDialog?.showModal || !cameraPreview || !cameraStatus || !capturePhoto) {
      note("카메라 화면을 열지 못했어요. 페이지를 새로고침한 뒤 다시 눌러 주세요.", true);
      return;
    }
    cameraDialog.showModal();
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraStatus(window.isSecureContext === false
        ? "현재 접속 주소에서는 카메라를 사용할 수 없어요. 저장된 사진은 ‘이미지 불러오기’에서 선택할 수 있어요."
        : "이 브라우저에서는 카메라를 사용할 수 없어요.", true);
      return;
    }
    const request = {};
    cameraRequest = request;
    setCameraStatus("카메라를 여는 중이에요.");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: "user" }, width: { ideal: 1280 } }
      });
      if (cameraRequest !== request || !cameraDialog.open) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      cameraStream = stream;
      cameraPreview.srcObject = stream;
      cameraPreview.hidden = false;
      await cameraPreview.play();
      if (cameraRequest !== request || !cameraDialog.open) return;
      capturePhoto.disabled = false;
      setCameraStatus("");
    } catch (error) {
      if (cameraRequest !== request || !cameraDialog.open) return;
      stopWebCamera();
      const message = error.name === "NotAllowedError"
        ? "브라우저에서 카메라 권한을 허용한 뒤 다시 열어 주세요."
        : error.name === "NotFoundError" ? "사용할 수 있는 카메라가 없어요."
        : "카메라를 열지 못했어요. 다른 앱에서 사용 중인지 확인해 주세요.";
      setCameraStatus(message, true);
    }
  }

  $("#takePhoto").addEventListener("click", openWebCamera);
  cameraDialog?.addEventListener("close", () => {
    if (!cameraDialog.open) stopWebCamera();
  });
  window.addEventListener("pagehide", stopWebCamera);
  capturePhoto?.addEventListener("click", () => {
    const request = cameraRequest;
    const { videoWidth: width, videoHeight: height } = cameraPreview;
    if (!request || !width || !height || capturePhoto.disabled) return;
    capturePhoto.disabled = true;
    const picture = document.createElement("canvas");
    const scale = Math.min(1, 1280 / Math.max(width, height));
    picture.width = Math.round(width * scale);
    picture.height = Math.round(height * scale);
    picture.getContext("2d").drawImage(cameraPreview, 0, 0, picture.width, picture.height);
    picture.toBlob(blob => {
      if (cameraRequest !== request || !cameraDialog.open) return;
      if (!blob) {
        setCameraStatus("사진을 찍지 못했어요. 다시 시도해 주세요.", true);
        capturePhoto.disabled = false;
        return;
      }
      stopWebCamera();
      cameraDialog.close();
      setFile(new File([blob], "maze-photo.jpg", { type: "image/jpeg" }));
    }, "image/jpeg", 0.9);
  });
  ["dragenter", "dragover"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove("drag"); }));
  drop.addEventListener("drop", (ev) => setFile(ev.dataTransfer.files[0]));
  drop.addEventListener("click", (ev) => {
    if (ev.target === fileIn || $("#dropPreview").hidden) return;           // 빈 상태면 파일 선택 창
    ev.preventDefault();                              // 사진이 있으면: 클릭 = 물체 위치 지정
    const img = $("#previewImg"), r = img.getBoundingClientRect();
    if (st.busy || ev.target !== img) return;
    const x = (ev.clientX - r.left) / r.width;
    const y = (ev.clientY - r.top) / r.height;
    if (st.point && Math.hypot((x - st.point[0]) * r.width, (y - st.point[1]) * r.height) <= 9) {
      clearPointBtn.click();
      return;
    }
    st.point = [x, y];
    clearPointBtn.hidden = false;
    const pin = $("#pin"), pr = $("#dropPreview").getBoundingClientRect();
    pin.style.left = ev.clientX - pr.left + "px"; pin.style.top = ev.clientY - pr.top + "px"; pin.hidden = false;
  });

  // ------------------------------------------------------------ 미로 생성
  function level() { return $('input[name="level"]:checked').value; }

  async function generate({ fogMode = null } = {}) {
    if (st.busy || (!st.file && !st.imageId)) return;
    const point = st.point;
    const difficulty = fogMode ? st.maze.level : level();
    const withStyle = Boolean(tilePreset.value);
    busy(true, withStyle ? ["seg", "maze", "style"] : ["seg", "maze"], "물체를 분리하고 미로를 만드는 중…");
    if (fogMode) clearRun(); else stopPlay();
    const fd = new FormData();
    if (st.imageId) fd.append("image_id", st.imageId); else fd.append("file", st.file);
    if (point) { fd.append("point_x", point[0]); fd.append("point_y", point[1]); }
    fd.append("level", difficulty);
    try {
      const m = await api("/api/maze", { method: "POST", body: fd });
      st.imageId = m.image_id; st.file = null; st.savedMode = null;
      st.maze = m; st.styled = null; st.styledImg = null; st.baseWalls = null;
      st.backgroundImg = await loadImg(m.cutout).catch(() => null);
      enableResult();
      setView("maze");
      fillInfo();
      note(`${m.level_label} 미로를 만들었어요. (${m.seconds}초)`);
      if (withStyle) showTiledMaze();
      busy(false);
      if (fogMode) startPlay(fogMode);
    } catch (e) {
      busy(false);
      note(e.message, true);
      toast(e.message, true);
    }
  }

  $("#genBtn").addEventListener("click", () => generate());
  $("#newBtn").addEventListener("click", () => generate());
  $$('input[name="level"]').forEach((r) => r.addEventListener("change", () => {
    if (st.maze) note("난이도를 바꿨어요. ↻ 새 미로 또는 미로 생성하기를 누르면 적용돼요.");
  }));

  function enableResult() {
    resetMazeZoom();
    ["#saveBtn", "#printBtn", "#playBtn"].forEach(s => $(s).disabled = false);
    $("#newBtn").disabled = !st.file && !st.imageId;
    $('.tab[data-view="answer"]').disabled = false;
    $('.tab[data-view="styled"]').disabled = true;
    $("#empty").hidden = true;
  }

  function fillInfo() {
    $("#info [data-k=level]").textContent = st.maze.level_label;
    $("#info [data-k=cells]").textContent = `${st.maze.cells}칸`;
    $("#info [data-k=mat]").textContent = st.styled?.name_ko || "사진 색";
  }

  // ------------------------------------------------------------ 보기 전환 / 그리기
  $("#tabs").addEventListener("click", (ev) => {
    const t = ev.target.closest(".tab");
    if (t && !t.disabled) setView(t.dataset.view);
  });
  let answerFrame = null;
  let answerProgress = 1;

  function setView(v) {
    if (answerFrame !== null) {
      cancelAnimationFrame(answerFrame);
      answerFrame = null;
    }
    answerProgress = 1;
    if (v === "answer") clearFogScroll();
    if (v === "answer" && st.play && !st.play.done) {
      st.play.revealed = true;
      $("#playStatus").textContent = "정답을 확인한 시도는 최고 기록에 반영되지 않아요.";
    }
    if (v !== "answer") st.mazeView = v;
    st.view = v;
    $$(".tab").forEach((t) => t.classList.toggle("on", t.dataset.view === v));
    if (v === "answer" && st.maze && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      answerProgress = 0;
      const duration = Math.max(900, Math.min(4800, st.maze.path.length * 45));
      let start;
      function trace(now) {
        start ??= now;
        answerProgress = Math.min(1, (now - start) / duration);
        answerFrame = answerProgress < 1 ? requestAnimationFrame(trace) : null;
        draw();
      }
      answerFrame = requestAnimationFrame(trace);
    }
    draw();
  }

  function geom(maze = st.maze, W = cv.width) {
    const N = maze.N, pad = W * 0.09;
    const k = (W - 2 * pad) / N;
    return { W, N, pad, k, X: (x) => pad + x * k, Y: (y) => pad + y * k };
  }

  const ZOOM_LEVELS = [1, 1.25, 1.5, 2];
  const FOG_SCROLL_MS = 100;
  let fogScrollFrame = null;
  let zoomIndex = 0;
  let zoomCenter = null;
  let mazeDrag = null;

  function updateZoomControls() {
    $("#mazeZoomControls").hidden = !st.maze;
    $("#zoomValue").textContent = ZOOM_LEVELS[zoomIndex] + "×";
    $("#zoomOut").disabled = $("#zoomReset").disabled = zoomIndex === 0;
    $("#zoomIn").disabled = zoomIndex === ZOOM_LEVELS.length - 1;
    cv.classList.toggle("zoomed", zoomIndex > 0);
  }

  function resetMazeZoom() {
    zoomIndex = 0;
    zoomCenter = null;
    mazeDrag = null;
    updateZoomControls();
  }

  function activePlayer() {
    const run = st.play;
    return run && (!run.done || run.fogScroll) && st.view !== "answer" ? run : null;
  }

  function clearFogScroll() {
    if (fogScrollFrame !== null) cancelAnimationFrame(fogScrollFrame);
    fogScrollFrame = null;
    if (st.play) st.play.fogScroll = null;
  }

  function wallDistance(a, b) {
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }

  function fogScrollPosition(run, now) {
    const motion = run.fogScroll;
    if (!motion) return run;
    const progress = Math.min(1, Math.max(0, (now - motion.start) / FOG_SCROLL_MS));
    let remaining = motion.distance * (1 - (1 - progress) ** 2);
    let from = motion.from;
    for (const [index, point] of motion.points.entries()) {
      const length = wallDistance(from, point);
      if (remaining < length) {
        const t = remaining / length;
        return {
          x: from.x + (point.x - from.x) * t,
          y: from.y + (point.y - from.y) * t,
          index
        };
      }
      from = point;
      remaining -= length;
    }
    return { x: run.x, y: run.y, index: motion.points.length };
  }

  function startFogScroll(run, x, y, now) {
    const current = fogScrollPosition(run, now);
    const from = { x: current.x, y: current.y };
    // Keep any upcoming corner when a new key arrives during the scroll.
    const points = run.fogScroll?.points.slice(current.index) ?? [];
    points.push({ x, y });
    const distance = points.reduce((total, point, i) =>
      total + wallDistance(i === 0 ? from : points[i - 1], point), 0);
    run.fogScroll = { from, points, distance, start: now };
    if (fogScrollFrame === null) fogScrollFrame = requestAnimationFrame(animateFogScroll);
  }

  function animateFogScroll(now) {
    fogScrollFrame = null;
    const run = st.play;
    if (!run?.fogScroll) return;
    if (now >= run.fogScroll.start + FOG_SCROLL_MS) run.fogScroll = null;
    else fogScrollFrame = requestAnimationFrame(animateFogScroll);
    draw({ now });
  }

  function setMazeZoom(index) {
    zoomIndex = Math.max(0, Math.min(index, ZOOM_LEVELS.length - 1));
    if (!zoomIndex) zoomCenter = null;
    updateZoomControls();
    draw();
    if (activePlayer()) cv.focus({ preventScroll: true });
  }

  $("#zoomOut").addEventListener("click", () => setMazeZoom(zoomIndex - 1));
  $("#zoomIn").addEventListener("click", () => setMazeZoom(zoomIndex + 1));
  $("#zoomReset").addEventListener("click", () => setMazeZoom(0));
  cv.addEventListener("pointerdown", event => {
    if (!st.maze || st.busy || !zoomIndex || activePlayer() || event.button !== 0 || mazeDrag) return;
    const rect = cv.getBoundingClientRect();
    const camera = cameraFor(geom(), null, ZOOM_LEVELS[zoomIndex]);
    mazeDrag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      center: [camera.left + camera.width / 2, camera.top + camera.height / 2],
      stepX: camera.width / rect.width, stepY: camera.height / rect.height };
    cv.setPointerCapture(event.pointerId);
  });
  cv.addEventListener("pointermove", event => {
    if (!mazeDrag || event.pointerId !== mazeDrag.id || activePlayer()) return;
    const { x, y, center, stepX, stepY } = mazeDrag;
    zoomCenter = [center[0] - (event.clientX - x) * stepX, center[1] - (event.clientY - y) * stepY];
    draw();
  });
  cv.addEventListener("lostpointercapture", event => {
    if (event.pointerId === mazeDrag?.id) mazeDrag = null;
  });

  function draw(opts = {}) {
    const showPlayer = opts.player !== false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
    if (!st.maze) return;
    const g = geom(), m = st.maze;
    const p = st.play;
    const active = activePlayer();
    const fogged = active && active.mode !== "normal";
    const baseScale = active?.mode === "fog-zoom" ? Math.max(1, cv.width / (g.k * 6.8)) : 1;
    const scale = baseScale * (opts.fit ? 1 : ZOOM_LEVELS[zoomIndex]);
    const position = active?.fogScroll && !opts.fit
      ? fogScrollPosition(active, opts.now ?? performance.now())
      : active;
    const camera = scale > 1 ? cameraFor(g, position, scale) : null;
    if (camera) {
      ctx.save();
      ctx.setTransform(camera.scale, 0, 0, camera.scale,
                       -camera.left * camera.scale, -camera.top * camera.scale);
    }

    const styled = st.mazeView === "styled" && st.styledImg;
    if ($("#backgroundChk").checked) drawBackground(ctx, g, st.backgroundImg);
    if (styled) {
      drawTiledWalls(ctx, g, m, st.styledImg, st.styled.tilePadding);
    } else {
      st.baseWalls ??= buildBaseWalls(g, m);
      ctx.drawImage(st.baseWalls, 0, 0);
    }
    if (st.view === "answer") drawPath(g, m.path, Boolean(styled), opts.fullAnswer ? 1 : answerProgress);
    drawGate(g, m.entrance, "입구", "#1f9a5b", false);
    drawGate(g, m.exit, "출구", "#e0474c", true);
    if (fogged) drawFog(g, camera, position);
    if (p && showPlayer && st.view !== "answer") drawPlayer(g, position ?? p);
    if (camera) ctx.restore();
  }

  function drawBackground(target, g, image) {
    if (!image) return;
    const size = g.N * g.k;
    target.save();
    target.globalAlpha = 0.22;
    target.drawImage(image, g.pad, g.pad, size, size);
    target.restore();
  }

  function buildBaseWalls(g, maze) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = g.W;
    const walls = canvas.getContext("2d");
    const wallRatio = { easy: 0.22, normal: 0.27, hard: 0.32 }[maze.level] ?? 0.27;
    walls.lineCap = "square";
    walls.lineWidth = g.k * wallRatio;
    for (const [x1, y1, x2, y2, color] of maze.segments) {
      walls.strokeStyle = softenWallColor(color);
      walls.beginPath();
      walls.moveTo(g.X(x1), g.Y(y1));
      walls.lineTo(g.X(x2), g.Y(y2));
      walls.stroke();
    }
    return canvas;
  }

  function softenWallColor(color) {
    if (!/^#[0-9a-f]{6}$/i.test(color)) return "#536074";
    const rgb = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16));
    const brightness = rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114;
    const channels = rgb.map(channel => {
      const softened = (channel * 0.84 + brightness * 0.16) * 0.86 + 15;
      return Math.round(softened / 12) * 12;
    });
    return `rgb(${channels.join(", ")})`;
  }

  function cellC(g, x, y) { return [g.X(x + 0.5), g.Y(y + 0.5)]; }
  function gatePt(g, c, dist) {
    const [dx, dy] = DIR[c.side], [cx, cy] = cellC(g, c.x, c.y);
    return [cx + dx * g.k * dist, cy + dy * g.k * dist];
  }

  function drawPath(g, path, onStyled, progress) {
    if (progress <= 0) return;
    const pts = [gatePt(g, st.maze.entrance, 0.9), ...path.map(([x, y]) => cellC(g, x, y)), gatePt(g, st.maze.exit, 0.9)];
    const end = progress * (pts.length - 1);
    const complete = Math.floor(end);
    const visible = pts.slice(0, complete + 1);
    if (complete < pts.length - 1) {
      const [x, y] = pts[complete];
      const [nx, ny] = pts[complete + 1];
      visible.push([x + (nx - x) * (end - complete), y + (ny - y) * (end - complete)]);
    }
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    const line = (w, c) => {
      ctx.lineWidth = w; ctx.strokeStyle = c; ctx.beginPath();
      visible.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
    };
    if (onStyled) line(Math.max(7, g.k * 0.34), "rgba(255,255,255,.9)");
    line(Math.max(4, g.k * 0.2), onStyled ? "#e0474c" : "rgba(224,71,76,.85)");
  }

  function cameraFor(g, player, scale) {
    const width = cv.width / scale;
    const height = cv.height / scale;
    const [x, y] = player ? cellC(g, player.x, player.y) : zoomCenter ?? [cv.width / 2, cv.height / 2];
    const left = x - width / 2;
    const top = y - height / 2;
    return {
      scale, width, height,
      left: player ? left : Math.max(0, Math.min(left, cv.width - width)),
      top: player ? top : Math.max(0, Math.min(top, cv.height - height))
    };
  }

  function drawFog(g, camera, player = st.play, target = ctx) {
    const [x, y] = cellC(g, player.x, player.y);
    const radius = g.k * 2.35;
    const feather = g.k * 0.1;
    const shade = target.createRadialGradient(x, y, radius - feather, x, y, radius + feather);
    shade.addColorStop(0, "rgba(23, 37, 61, 0)");
    shade.addColorStop(1, "#17253d");
    target.fillStyle = shade;
    target.fillRect(camera?.left ?? 0, camera?.top ?? 0, camera?.width ?? g.W, camera?.height ?? g.W);
  }

  function drawPlayer(g, position) {
    const p = st.play;
    if (p.mode === "normal" && p.trail.length > 1) {
      ctx.lineJoin = "round"; ctx.lineCap = "round";
      ctx.lineWidth = Math.max(4, g.k * 0.22); ctx.strokeStyle = "rgba(47,102,192,.35)";
      ctx.beginPath();
      p.trail.forEach(([x, y], i) => { const [px, py] = cellC(g, x, y); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
      ctx.stroke();
    }
    const [px, py] = cellC(g, position.x, position.y);
    ctx.fillStyle = "#2f66c0"; ctx.strokeStyle = "#fff"; ctx.lineWidth = Math.max(3, g.k * 0.1);
    ctx.beginPath(); ctx.arc(px, py, Math.max(6, g.k * 0.3), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }

  function drawGate(g, c, label, color, isExit) {
    const [dx, dy] = DIR[c.side];
    const fs = Math.round(g.W * 0.026);
    ctx.font = `700 ${fs}px Pretendard, "Malgun Gothic", sans-serif`;
    ctx.fillStyle = color; ctx.strokeStyle = color;
    if (isExit) {               // 바깥쪽을 가리키는 화살표
      const [ax, ay] = gatePt(g, c, 0.7), [bx, by] = gatePt(g, c, 1.6);
      ctx.lineWidth = Math.max(4, g.W * 0.005); ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      const h = g.W * 0.014, nx = -dy, ny = dx;
      ctx.beginPath(); ctx.moveTo(bx + dx * h, by + dy * h);
      ctx.lineTo(bx - dx * h * 0.4 + nx * h, by - dy * h * 0.4 + ny * h);
      ctx.lineTo(bx - dx * h * 0.4 - nx * h, by - dy * h * 0.4 - ny * h); ctx.closePath(); ctx.fill();
    } else {
      const [ax, ay] = gatePt(g, c, 1.1);
      ctx.beginPath(); ctx.arc(ax, ay, g.W * 0.009, 0, Math.PI * 2); ctx.fill();
    }
    const [lx, ly] = gatePt(g, c, isExit ? 1.3 : 1.1);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const off = fs * 1.1;
    if (dx !== 0) ctx.fillText(label, lx, ly - off);
    else ctx.fillText(label, lx + (fs * 2.2), ly);
  }

  // ------------------------------------------------------------ 정답 / 플레이
  const modeLabels = { normal: "일반 모드", fog: "안개 모드 · 기본", "fog-zoom": "안개 모드 · 확대" };
  const recordCache = new Map();
  let clock = null;

  function recordKey(maze, mode) {
    const gates = [maze.entrance, maze.exit].map(({ x, y, side }) => [x, y, side]);
    return "maze-runner:best:v1:" + JSON.stringify([mode, maze.walls, gates]);
  }
  function readBest(key) {
    if (recordCache.has(key)) return recordCache.get(key);
    try {
      const value = Number(localStorage.getItem(key));
      if (Number.isFinite(value) && value > 0) return value;
    } catch {
      // Session records still work when browser storage is unavailable.
    }
    return null;
  }
  const formatTime = ms => (ms / 1000).toFixed(1) + "초";

  function setPlayPanel(open) {
    $("#playPanel").hidden = !open;
    $("#playBtn").setAttribute("aria-expanded", String(open));
    $("#playModes").hidden = Boolean(st.play);
    $("#playRun").hidden = !st.play;
  }
  function startPlay(mode) {
    if (st.busy || !st.maze) return;
    clearFogScroll();
    clearInterval(clock);
    const { x, y } = st.maze.entrance;
    st.play = { x, y, mode, trail: [[x, y]], started: null, done: false, revealed: false,
                key: recordKey(st.maze, mode), recordReady: false };
    setPlayPanel(true);
    $("#stage").classList.add("playing");
    $("#playTitle").textContent = "게임 플레이";
    $("#playModeName").textContent = modeLabels[mode];
    $("#saveRun").hidden = true;
    $("#mazeTitleField").hidden = $("#recordMazeTitle").disabled = true;
    $("#recordMazeTitle").value = "";
    $("#recordNickname").value = "";
    $("#recordNickname").disabled = false;
    $("#recordFeedback").hidden = true;
    showRanking([]);
    refreshRanking(st.play);
    $("#elapsedLabel").textContent = "경과 시간";
    $("#elapsedTime").textContent = formatTime(0);
    $("#playStatus").textContent = "방향키 또는 WASD로 시작하세요.";
    updateBest();
    setView(st.mazeView);
    cv.tabIndex = 0;
    cv.focus({ preventScroll: true });
  }
  function updateBest() {
    const best = readBest(st.play.key);
    $("#bestTime").textContent = best === null ? "—" : formatTime(best);
  }
  function clearRun() {
    clearInterval(clock);
    clock = null;
    clearFogScroll();
    st.play = null;
    $("#stage").classList.remove("playing");
  }
  function stopPlay() {
    clearRun();
    setPlayPanel(false);
    setFogModes(false);
    if (st.maze) {
      if (st.view === "answer") setView(st.mazeView); else draw();
    }
  }
  function finishRun(now) {
    const p = st.play;
    p.done = true;
    clearInterval(clock);
    clock = null;
    const elapsed = Math.max(1, now - p.started);
    p.elapsed = elapsed;
    const best = readBest(p.key);
    let message = "탈출 성공!";
    if (p.revealed) {
      message += " 정답을 확인한 시도예요.";
    } else if (best === null || elapsed < best) {
      recordCache.set(p.key, elapsed);
      try {
        localStorage.setItem(p.key, String(elapsed));
      } catch {
        // The best time remains available for the current page session.
      }
      message += " 신기록!";
    }
    $("#playTitle").textContent = "완주 결과";
    $("#elapsedLabel").textContent = "이번 기록";
    $("#elapsedTime").textContent = formatTime(elapsed);
    $("#playStatus").textContent = message;
    $("#nicknameField").hidden = p.revealed;
    $("#saveRunBtn").textContent = p.revealed ? "미로만 저장" : "미로와 기록 저장";
    $("#saveRunBtn").disabled = !p.recordReady;
    $("#saveRun").hidden = false;
    updateBest();
  }

  $("#playBtn").addEventListener("click", () => {
    if (st.busy || !st.maze) return;
    if ($("#playPanel").hidden) {
      if (st.savedMode) {
        startPlay(st.savedMode);
        return;
      }
      $("#playTitle").textContent = "게임 플레이";
      setPlayPanel(true);
      $("#normalPlay").focus();
    } else {
      stopPlay();
    }
  });
  $("#closePlay").addEventListener("click", () => {
    if (st.busy) return;
    stopPlay();
    $("#playBtn").focus();
  });
  $("#normalPlay").addEventListener("click", () => startPlay("normal"));
  function setFogModes(open) {
    $("#fogModes").hidden = !open;
    $("#fogPlay").setAttribute("aria-expanded", String(open));
  }
  $("#fogPlay").addEventListener("click", () => setFogModes($("#fogModes").hidden));
  $("#fogStandard").addEventListener("click", () => generate({ fogMode: "fog" }));
  $("#fogZoom").addEventListener("click", () => generate({ fogMode: "fog-zoom" }));
  $("#retryPlay").addEventListener("click", () => {
    if (st.play) startPlay(st.play.mode);
  });

  const KEYS = { ArrowUp: "T", ArrowRight: "R", ArrowDown: "B", ArrowLeft: "L", w: "T", d: "R", s: "B", a: "L" };
  document.addEventListener("keydown", ev => {
    const p = st.play;
    if (!p || p.done || st.busy || $("#savedMazesDialog").open ||
        /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(ev.target.tagName) || ev.target.isContentEditable) return;
    const side = KEYS[ev.key] || KEYS[ev.key.toLowerCase()];
    if (!side || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    ev.preventDefault();
    if (st.maze.walls[p.y][p.x] & BIT[side]) return;
    const [dx, dy] = DIR[side], nx = p.x + dx, ny = p.y + dy;
    if (ny < 0 || nx < 0 || ny >= st.maze.N || nx >= st.maze.N || st.maze.walls[ny][nx] < 0) return;
    const now = performance.now();
    if (p.started === null) {
      p.started = now;
      clock = setInterval(() => {
        $("#elapsedTime").textContent = formatTime(performance.now() - p.started);
      }, 100);
      if (!p.revealed) $("#playStatus").textContent = "출구까지 이동하세요.";
    }
    if (p.mode === "fog-zoom" && st.view !== "answer") startFogScroll(p, nx, ny, now);
    p.x = nx;
    p.y = ny;
    const last = p.trail.at(-2);
    if (last?.[0] === nx && last[1] === ny) p.trail.pop();
    else p.trail.push([nx, ny]);
    if (nx === st.maze.exit.x && ny === st.maze.exit.y) finishRun(now);
    draw({ now });
  });

  function showRanking(scores) {
    $("#mazeRanking").hidden = scores.length === 0;
    const ranking = $("#rankingEntries");
    ranking.replaceChildren();
    for (const { nickname, time } of scores) {
      const row = document.createElement("li");
      const elapsed = document.createElement("span");
      row.textContent = nickname;
      elapsed.textContent = formatTime(time);
      row.appendChild(elapsed);
      ranking.appendChild(row);
    }
  }

  function showRunRecord(run, entry) {
    const canTitle = !entry && !run.saved;
    $("#mazeTitleField").hidden = $("#recordMazeTitle").disabled = !canTitle;
    showRanking(entry?.scores ?? []);
  }

  async function refreshRanking(run) {
    let entry;
    try {
      entry = await mazeRecords.read(run.key);
    } catch {
      // Playing remains available if this browser blocks storage.
    }
    if (st.play !== run) return;
    run.recordReady = true;
    showRunRecord(run, entry);
    if (run.done && !run.saved) $("#saveRunBtn").disabled = false;
  }

  $("#saveRun").addEventListener("submit", async event => {
    event.preventDefault();
    const run = st.play;
    const button = $("#saveRunBtn");
    if (!run?.done || run.saved || st.busy || button.disabled) return;
    button.disabled = true;
    const { N, S, cell, level, level_label, cells, walls, segments, path, entrance, exit } = st.maze;
    const maze = { N, S, cell, level, level_label, cells, walls, segments, path, entrance, exit };
    const titleInput = $("#recordMazeTitle");
    const title = titleInput.disabled ? "" : titleInput.value.trim().slice(0, 30);
    const background = st.backgroundImg?.src ?? st.maze.cutout ?? null;
    const nickname = $("#recordNickname").value.trim().slice(0, 20) || "익명";
    const appearance = st.mazeView === "styled" && st.styled
      ? { preset: tilePreset.value, backing: tilePreset.value === "custom" ? tileBacking.value : "current",
          continuous: st.styled.continuous,
          pixels: Array.from(tile.getImageData(0, 0, 16, 16).data) }
      : null;
    const feedback = $("#recordFeedback");
    try {
      const { entry, improved } = await mazeRecords.save({ id: run.key, mode: run.mode, maze, appearance, title, background },
          nickname, run.revealed ? null : run.elapsed);
      run.saved = true;
      if (st.play !== run) return;
      $("#recordNickname").disabled = true;
      showRunRecord(run, entry);
      feedback.textContent = run.revealed ? "미로를 저장했어요. 정답을 본 시도는 순위에 반영되지 않아요."
        : improved ? "미로와 기록을 저장했어요." : "기존에 저장한 더 빠른 기록을 유지했어요.";
      feedback.hidden = false;
    } catch {
      if (st.play === run) {
        feedback.textContent = "미로를 저장하지 못했어요. 브라우저 저장 공간을 확인해 주세요.";
        feedback.hidden = false;
      }
    } finally {
      if (st.play === run) button.disabled = Boolean(run.saved);
    }
  });

  function playSavedMaze(entry) {
    stopPlay();
    st.file = st.imageId = st.backgroundImg = st.baseWalls = st.styled = st.styledImg = null;
    st.maze = entry.maze;
    st.savedMode = entry.mode;
    clearPoint();
    const preview = $("#previewImg");
    if (preview.src.startsWith("blob:")) URL.revokeObjectURL(preview.src);
    preview.removeAttribute("src");
    $("#dropEmpty").hidden = false;
    $("#dropPreview").hidden = $("#pinHint").hidden = true;
    $("#genBtn").disabled = true;
    $('[name="level"][value="' + entry.maze.level + '"]').checked = true;
    enableResult();
    setView("maze");
    const appearance = entry.appearance;
    tilePreset.value = appearance?.preset ?? "";
    if (appearance) {
      if (!tilePreset.value) tilePreset.value = "custom";
      if (tilePreset.value === "custom") tileBacking.value = appearance.backing ?? "current";
      tile.putImageData(new ImageData(Uint8ClampedArray.from(appearance.pixels), 16, 16), 0, 0);
      previewTile();
      showTiledMaze(appearance.continuous ?? false);
    }
    fillInfo();
    note("저장한 미로를 열었어요. 새 미로를 만들려면 사진을 골라 주세요.");
    $("#savedMazesDialog").close();
    if (entry.background) {
      $("#backgroundChk").checked = true;
      loadImg(entry.background).then(image => {
        if (st.maze !== entry.maze) return;
        st.backgroundImg = image;
        draw();
      }, () => {});
    }
    startPlay(entry.mode);
  }

  const SAVED_PAGE_SIZE = 6;
  const savedTime = new Intl.DateTimeFormat("ko-KR", {
    month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit"
  });
  let savedEntries = [];
  let savedPage = 0;
  let savedLoad = 0;

  function drawSavedPreview(entry) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 240;
    canvas.classList.toggle("fog-preview", entry.mode !== "normal");
    canvas.setAttribute("aria-hidden", "true");
    if (entry.background) {
      loadImg(entry.background).then(
        image => paintSavedPreview(canvas, entry, image),
        () => paintSavedPreview(canvas, entry)
      );
    } else {
      paintSavedPreview(canvas, entry);
    }
    return canvas;
  }

  function paintSavedPreview(canvas, entry, background) {
    const target = canvas.getContext("2d");
    const maze = entry.maze;
    const g = geom(maze, canvas.width);
    target.fillStyle = "#fff";
    target.fillRect(0, 0, canvas.width, canvas.height);
    drawBackground(target, g, background);
    if (entry.appearance?.pixels?.length === 16 * 16 * 4) {
      const source = document.createElement("canvas");
      source.width = source.height = 16;
      source.getContext("2d").putImageData(
        new ImageData(Uint8ClampedArray.from(entry.appearance.pixels), 16, 16), 0, 0
      );
      const tiled = document.createElement("canvas");
      const padding = renderTileLayer(maze, tiled, source, entry.appearance.backing, entry.appearance.continuous);
      drawTiledWalls(target, g, maze, tiled, padding);
    } else {
      target.drawImage(buildBaseWalls(g, maze), 0, 0);
    }

    function dot(cell, color) {
      const [x, y] = cellC(g, cell.x, cell.y);
      target.fillStyle = color;
      target.beginPath();
      target.arc(x, y, Math.max(2, g.k * 0.25), 0, 2 * Math.PI);
      target.fill();
    }
    if (entry.mode === "normal") {
      dot(maze.entrance, "#1f9a5b");
      dot(maze.exit, "#e0474c");
    } else {
      drawFog(g, null, maze.entrance, target);
      dot(maze.entrance, "#2f66c0");
    }
  }

  function savedMazeCard(entry) {
    const card = document.createElement("li");
    const title = document.createElement("h3");
    const info = document.createElement("p");
    const play = document.createElement("button");
    const label = document.createElement("span");
    const ranks = document.createElement("ol");
    const remove = document.createElement("button");

    card.className = "saved-maze-card";
    title.textContent = entry.title || "제목 없는 미로";
    info.textContent = `${entry.maze.level_label} · ${entry.maze.cells}칸 · ${modeLabels[entry.mode]} · 완주 ${entry.scores.length}명 · ${savedTime.format(entry.savedAt)}`;
    play.type = "button";
    play.className = "btn-soft saved-maze-preview";
    play.setAttribute("aria-label", `${title.textContent}, ${info.textContent}, 다시 플레이`);
    label.textContent = "다시 플레이";
    play.append(drawSavedPreview(entry), label);
    play.addEventListener("click", () => playSavedMaze(entry));

    ranks.className = "saved-maze-ranks";
    ranks.setAttribute("aria-label", "상위 3명");
    for (let i = 0; i < 3; i++) {
      const row = document.createElement("li");
      const rank = document.createElement("b");
      const name = document.createElement("span");
      const time = document.createElement("span");
      const score = entry.scores[i];
      rank.textContent = `${i + 1}위`;
      name.className = "rank-name";
      name.textContent = score?.nickname ?? "—";
      if (score) name.title = score.nickname;
      time.className = "rank-time";
      time.textContent = score ? formatTime(score.time) : "—";
      row.append(rank, name, time);
      ranks.appendChild(row);
    }
    remove.type = "button";
    remove.className = "btn-soft saved-maze-delete";
    remove.textContent = "삭제";
    remove.setAttribute("aria-label", title.textContent + " 삭제");
    remove.addEventListener("click", () => deleteSavedMaze(entry, title.textContent, remove));
    card.append(title, info, play, ranks, remove);
    return card;
  }

  async function deleteSavedMaze(entry, title, button) {
    if (!window.confirm("“" + title + "” 미로와 저장된 기록을 삭제할까요?")) return;
    const load = savedLoad;
    const dialog = $("#savedMazesDialog");
    const status = $("#savedMazesStatus");
    button.disabled = true;
    try {
      await mazeRecords.remove(entry.id);
    } catch {
      button.disabled = false;
      if (load === savedLoad && dialog.open) {
        status.textContent = "미로를 삭제하지 못했어요. 다시 시도해 주세요.";
        status.hidden = false;
      }
      return;
    }
    recordCache.delete(entry.id);
    try {
      localStorage.removeItem(entry.id);
    } catch {
      // The saved maze and its leaderboard were removed from IndexedDB.
    }
    const run = st.play;
    if (run?.key === entry.id) {
      showRunRecord(run, null);
      updateBest();
    }
    if (load !== savedLoad || !dialog.open) return;
    savedEntries = savedEntries.filter(saved => saved.id !== entry.id);
    renderSavedPage();
    $("#savedMazeSort").disabled = savedEntries.length === 0;
    status.textContent = savedEntries.length
      ? "미로와 저장된 기록을 삭제했어요."
      : "저장한 미로가 없어요.";
    status.hidden = false;
    (dialog.querySelector(".saved-maze-preview") ?? dialog.querySelector(".game-close")).focus();
  }

  function renderSavedPage() {
    const byFinishers = $("#savedMazeSort").value === "finishers";
    const entries = [...savedEntries].sort((a, b) =>
      (byFinishers ? b.scores.length - a.scores.length : 0) || b.savedAt - a.savedAt
    );
    const pages = Math.max(1, Math.ceil(entries.length / SAVED_PAGE_SIZE));
    savedPage = Math.max(0, Math.min(savedPage, pages - 1));
    const start = savedPage * SAVED_PAGE_SIZE;
    $("#savedMazeList").replaceChildren(...entries.slice(start, start + SAVED_PAGE_SIZE).map(savedMazeCard));
    $("#savedMazePages").hidden = pages === 1;
    $("#savedMazePage").textContent = `${savedPage + 1} / ${pages} 페이지`;
    $("#savedMazePrev").disabled = savedPage === 0;
    $("#savedMazeNext").disabled = savedPage === pages - 1;
    $("#savedMazesDialog").scrollTop = 0;
  }

  $("#savedMazeSort").addEventListener("change", () => { savedPage = 0; renderSavedPage(); });
  $("#savedMazePrev").addEventListener("click", () => { savedPage--; renderSavedPage(); });
  $("#savedMazeNext").addEventListener("click", () => { savedPage++; renderSavedPage(); });

  $("#savedMazesBtn").addEventListener("click", async () => {
    const dialog = $("#savedMazesDialog");
    const sort = $("#savedMazeSort");
    const status = $("#savedMazesStatus");
    const load = ++savedLoad;
    savedEntries = [];
    savedPage = 0;
    $("#savedMazeList").replaceChildren();
    $("#savedMazePages").hidden = true;
    sort.disabled = true;
    status.hidden = false;
    status.textContent = "저장한 미로를 불러오는 중…";
    dialog.showModal();
    try {
      const entries = await mazeRecords.read();
      if (load !== savedLoad || !dialog.open) return;
      savedEntries = entries;
      renderSavedPage();
      status.hidden = entries.length > 0;
      if (!status.hidden) status.textContent = "완주 화면에서 미로를 저장하면 여기에 표시돼요.";
      sort.disabled = entries.length === 0;
    } catch {
      if (load === savedLoad && dialog.open) status.textContent = "저장한 미로를 불러오지 못했어요.";
    }
  });

  // ------------------------------------------------------------ 저장 / 인쇄
  function snapshot() { draw({ player: false, fullAnswer: true, fit: true }); const u = cv.toDataURL("image/png"); draw(); return u; }
  $("#saveBtn").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = snapshot();
    a.download = `mazerunner_${st.maze.level}_${st.view}.png`;
    a.click();
  });
  $("#printBtn").addEventListener("click", () => {
    $("#printImg").src = snapshot();
    setTimeout(() => window.print(), 50);
  });

  // ------------------------------------------------------------ 공통
  function busy(on, steps = [], text = "") {
    st.busy = on;
    $("#busy").hidden = !on;
    $("#genBtn").disabled = on || (!st.file && !st.imageId);
    ["#file", "#takePhoto", "#clearPoint", "#tilePreset", "#tileBacking", "#clearTile", "#tileFile"].forEach(s => $(s).disabled = on);
    if (chooseImage?.tagName === "BUTTON") chooseImage.disabled = on;
    $("#playBtn").disabled = on || !st.maze;
    $("#newBtn").disabled = on || !st.maze || (!st.file && !st.imageId);
    $("#savedMazesBtn").disabled = on;
    ["#normalPlay", "#fogPlay", "#fogStandard", "#fogZoom", "#closePlay", "#retryPlay"].forEach(s => $(s).disabled = on);
    if (!on) return;
    $$("#steps li").forEach((li) => { li.className = steps.includes(li.dataset.step) ? "" : "skip"; });
    if (steps[0]) stepNow(steps[0]);
    $("#busyText").textContent = text || "처리 중…";
  }
  function stepNow(step) {
    let passed = true;
    $$("#steps li").forEach((li) => {
      if (li.classList.contains("skip")) return;
      if (li.dataset.step === step) { li.className = "now"; passed = false; }
      else li.className = passed ? "done" : "";
    });
  }
  let toastT;
  function toast(msg, err = false) {
    const t = $("#toast");
    t.textContent = msg; t.className = "toast" + (err ? " err" : ""); t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 4200);
  }
  function note(msg, err = false) { const n = $("#leftNote"); n.textContent = msg; n.className = "note" + (err ? " err" : ""); }
  function loadImg(src) {
    return new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
  }

  const tilePreset = $("#tilePreset");
  const tileBacking = $("#tileBacking");
  const editor = $("#tileEditor");
  const edit = editor.getContext("2d");
  const sample = document.createElement("canvas");
  const custom = document.createElement("canvas");
  sample.width = sample.height = custom.width = custom.height = 16;
  const tile = sample.getContext("2d");
  const draft = custom.getContext("2d");
  const paintColor = $("#paintColor");
  const erase = $("#erase");
  function createPreset(name) {
    tile.clearRect(0, 0, 16, 16);
    const rect = (color, x, y, w, h) => {
      tile.fillStyle = color;
      tile.fillRect(x, y, w, h);
    };
    if (name === "brick") {
      rect("#ae8b7b", 0, 0, 16, 16);
      rect("#ab6654", 0, 1, 14, 7);
      rect("#b4715e", 0, 9, 6, 7);
      rect("#b4715e", 8, 9, 8, 7);
      rect("#bd7f6a", 0, 1, 14, 2);
      rect("#c38873", 0, 9, 6, 2);
      rect("#c38873", 8, 9, 8, 2);
    } else if (name === "stone") {
      rect("#a4adb4", 0, 0, 16, 16);
      rect("#838e96", 2, 1, 12, 14);
      rect("#838e96", 0, 3, 16, 10);
      rect("#96a1a9", 3, 3, 10, 3);
      rect("#8c989f", 2, 6, 8, 3);
      rect("#76838d", 7, 11, 7, 3);
    } else if (name === "wood") {
      rect("#a17656", 0, 0, 16, 16);
      rect("#b38c6b", 0, 2, 16, 12);
      rect("#bf9977", 0, 3, 16, 2);
      rect("#a78161", 4, 8, 9, 2);
      rect("#a78161", 0, 12, 4, 2);
      rect("#a78161", 12, 12, 4, 2);
    } else if (name === "ice") {
      rect("#83afc3", 0, 0, 16, 16);
      for (let y = 0; y < 16; y++) rect("#a3c9da", 0, y, 16 - y, 1);
    } else if (name === "candy") {
      rect("#f5d4de", 0, 0, 16, 16);
      const stripeWidth = 7;
      for (let y = 0; y < 16; y++) {
        const x = (16 - y) % 16;
        const width = Math.min(stripeWidth, 16 - x);
        rect("#dc99b0", x, y, width, 1);
        if (width < stripeWidth) rect("#dc99b0", 0, y, stripeWidth - width, 1);
      }
    }
  }
  function previewTile() {
    edit.clearRect(0, 0, 256, 256);
    edit.imageSmoothingEnabled = false;
    edit.drawImage(sample, 0, 0, 256, 256);
    edit.beginPath();
    for (let pos = 16; pos < 256; pos += 16) {
      edit.moveTo(pos + 0.5, 0);
      edit.lineTo(pos + 0.5, 256);
      edit.moveTo(0, pos + 0.5);
      edit.lineTo(256, pos + 0.5);
    }
    edit.strokeStyle = "rgba(40, 30, 24, 0.3)";
    edit.stroke();
  }
  function applyTile() {
    previewTile();
    if (st.maze && !st.busy) showTiledMaze();
  }

  function showTiledMaze(continuous = ["brick", "stone", "wood", "candy"].includes(tilePreset.value)) {
    const backing = tilePreset.value === "custom" ? tileBacking.value : "current";
    const padding = renderTileLayer(st.maze, tileLayer, sample, backing, continuous);
    st.styled = { name_ko: tilePreset.selectedOptions[0].textContent, tilePadding: padding, continuous };
    st.styledImg = tileLayer;
    $('.tab[data-view="styled"]').disabled = false;
    setView("styled");
    fillInfo();
  }
  const tileLayer = document.createElement("canvas");
  function drawTiledWalls(target, g, maze, image, padding) {
    const size = g.k * g.N;
    const offset = padding * size / maze.S;
    target.imageSmoothingEnabled = false;
    target.drawImage(image, g.pad - offset, g.pad - offset, size + 2 * offset, size + 2 * offset);
    target.imageSmoothingEnabled = true;
  }

  function renderTileLayer(m, surface, source, backing, continuous = false) {
    const width = Math.max(5, Math.round(m.cell * 0.35));
    const offset = Math.floor(width / 2);
    const origin = n => n * m.cell + width - offset;
    surface.width = surface.height = m.S + 2 * width;
    const layer = surface.getContext("2d");
    layer.imageSmoothingEnabled = false;
    if (continuous) {
      const scaled = document.createElement("canvas");
      scaled.width = scaled.height = width;
      const tileContext = scaled.getContext("2d");
      tileContext.imageSmoothingEnabled = false;
      tileContext.drawImage(source, 0, 0, width, width);
      // Both directions share one pattern origin, including at wall junctions.
      layer.fillStyle = layer.createPattern(scaled, "repeat");
      for (const [x1, y1, x2, y2] of m.segments) {
        layer.fillRect(origin(x1), origin(y1), (x2 - x1) * m.cell + width, (y2 - y1) * m.cell + width);
      }
      return width;
    }

    const baseColor = backing === "transparent" ? null : backing === "black" ? "#000000" : "#514039";
    function stamp(x, y, w, h) {
      if (baseColor) {
        layer.fillStyle = baseColor;
        layer.fillRect(x, y, w, h);
      }
      layer.save();
      layer.beginPath();
      layer.rect(x, y, w, h);
      layer.clip();
      layer.drawImage(source, x, y, width, width);
      layer.restore();
    }
    const vertices = new Set();
    for (const [x1, y1, x2, y2] of m.segments) {
      vertices.add(`${x1},${y1}`);
      vertices.add(`${x2},${y2}`);
      const horizontal = y1 === y2;
      for (let pos = width; pos < m.cell; pos += width) {
        const remaining = Math.min(width, m.cell - pos);
        stamp(origin(x1) + (horizontal ? pos : 0),
              origin(y1) + (horizontal ? 0 : pos),
              horizontal ? remaining : width, horizontal ? width : remaining);
      }
    }
    for (const vertex of vertices) {
      const [x, y] = vertex.split(",").map(Number);
      stamp(origin(x), origin(y), width, width);
    }
    return width;
  }
  tilePreset.addEventListener("change", () => {
    if (!tilePreset.value) {
      st.styled = null;
      st.styledImg = null;
      $('.tab[data-view="styled"]').disabled = true;
      if (st.maze) {
        setView("maze");
        fillInfo();
      }
      return;
    }
    if (tilePreset.value === "custom") {
      tile.clearRect(0, 0, 16, 16);
      tile.drawImage(custom, 0, 0);
      $("#tileTools").open = true;
    } else {
      createPreset(tilePreset.value);
    }
    applyTile();
  });
  tileBacking.addEventListener("change", () => {
    if (tilePreset.value === "custom" && st.maze && !st.busy) showTiledMaze();
  });
  function saveDraft() {
    draft.clearRect(0, 0, 16, 16);
    draft.drawImage(sample, 0, 0);
    tilePreset.value = "custom";
    applyTile();
  }
  let pointer = null;
  let previous = null;
  function paintTile(event) {
    const bounds = editor.getBoundingClientRect();
    const x = Math.max(0, Math.min(15, Math.floor((event.clientX - bounds.left) * 16 / bounds.width)));
    const y = Math.max(0, Math.min(15, Math.floor((event.clientY - bounds.top) * 16 / bounds.height)));
    const [startX, startY] = previous ?? [x, y];
    const steps = Math.max(1, Math.abs(x - startX), Math.abs(y - startY));
    tile.fillStyle = paintColor.value;
    for (let step = 0; step <= steps; step++) {
      const col = Math.round(startX + (x - startX) * step / steps);
      const row = Math.round(startY + (y - startY) * step / steps);
      if (erase.checked) tile.clearRect(col, row, 1, 1);
      else tile.fillRect(col, row, 1, 1);
    }
    previous = [x, y];
    saveDraft();
  }
  editor.addEventListener("pointerdown", event => {
    if (st.busy || pointer !== null || event.button !== 0) return;
    pointer = event.pointerId;
    editor.setPointerCapture(pointer);
    paintTile(event);
  });
  editor.addEventListener("pointermove", event => {
    if (!st.busy && event.pointerId === pointer) paintTile(event);
  });
  editor.addEventListener("lostpointercapture", event => {
    if (event.pointerId === pointer) {
      pointer = null;
      previous = null;
    }
  });
  $("#clearTile").addEventListener("click", () => {
    tile.clearRect(0, 0, 16, 16);
    saveDraft();
  });
  $("#saveTile").addEventListener("click", () => {
    const link = document.createElement("a");
    link.href = sample.toDataURL("image/png");
    link.download = "maze-wall-16x16.png";
    link.click();
  });
  $("#tileFile").addEventListener("change", async event => {
    const input = event.currentTarget;
    const file = input.files[0];
    if (!file) return;
    try {
      const image = await createImageBitmap(file);
      try {
        if (input.files[0] !== file) return;
        if (image.width !== 16 || image.height !== 16) {
          toast("16×16 픽셀 PNG를 골라 주세요.", true);
          return;
        }
        tile.clearRect(0, 0, 16, 16);
        tile.drawImage(image, 0, 0);
        saveDraft();
      } finally {
        image.close();
      }
    } catch {
      toast("타일 이미지를 열지 못했어요.", true);
    } finally {
      if (input.files[0] === file) input.value = "";
    }
  });
  previewTile();

  $("#backgroundChk").addEventListener("change", () => draw());

  // 시작
  checkHealth(); setInterval(checkHealth, 30000);
  draw();
})();
















