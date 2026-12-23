import { computeInverseFFT } from "./dft.js";

const TWO_PI = Math.PI * 2;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 12;
const FOLLOW_TIP_DEFAULT_ZOOM = 3;

function clampZoom(value) {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));
}

/**
 * Creates a HiDPI-aware epicycle animation renderer for a single complex DFT chain.
 *
 * Data contracts:
 * - points: Array<{ x: number, y: number, penDown: boolean }>
 * - coeffs: Array<{ re: number, im: number, freq: number, amp: number, phase: number }>
 */
export function createEpicycleRenderer(canvas, initialOptions = {}) {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not acquire 2D canvas context.");
  }

  const state = {
    points: [],
    coeffs: [],
    reX: new Float64Array(0),
    reY: new Float64Array(0),
    boundsRadius: 180,
    edgeOverlayCanvas: null,
    edgeWidth: 0,
    edgeHeight: 0,
    edgeTransform: null,
    revealArtwork: null,
    revealAlpha: 0,
    revealTargetAlpha: 0,
    k: initialOptions.k ?? 280,
    speed: initialOptions.speed ?? 0.8,
    showEpicycles: initialOptions.showEpicycles ?? true,
    showEdgeMap: initialOptions.showEdgeMap ?? false,
    hidePenUp: initialOptions.hidePenUp ?? true,
    time: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    followTip: false,
    lastTip: null,
    rafId: null,
    lastFrameTime: 0,
    width: 0,
    height: 0,
    dpr: 1,
  };

  const onViewChange =
    typeof initialOptions.onViewChange === "function"
      ? initialOptions.onViewChange
      : null;

  function emitViewChange() {
    if (onViewChange) {
      onViewChange(getViewState());
    }
  }

  function getViewState() {
    return {
      zoom: state.zoom,
      panX: state.panX,
      panY: state.panY,
      followTip: state.followTip,
    };
  }

  function getBaseScale() {
    const padding = 0.72;
    const halfMinDim = Math.min(state.width, state.height) / 2;
    return (halfMinDim * padding) / state.boundsRadius;
  }

  function zoomAtScreenPoint(nextZoom, sx, sy) {
    resize();
    const clamped = clampZoom(nextZoom);
    if (Math.abs(clamped - state.zoom) < 1e-4) {
      return;
    }

    const cx = state.width / 2;
    const cy = state.height / 2;
    const baseScale = getBaseScale();
    const oldScale = baseScale * state.zoom;
    const newScale = baseScale * clamped;

    // Keep the exact world point under (sx, sy) pinned in screen space.
    const wx = (sx - cx - state.panX) / oldScale;
    const wy = (sy - cy - state.panY) / oldScale;

    state.zoom = clamped;
    if (!state.followTip) {
      state.panX = sx - cx - wx * newScale;
      state.panY = sy - cy - wy * newScale;
    } else if (state.lastTip) {
      state.panX = -state.lastTip.x * newScale;
      state.panY = -state.lastTip.y * newScale;
    }

    emitViewChange();
    renderFrame();
  }

  function setZoom(nextZoom) {
    zoomAtScreenPoint(nextZoom, state.width / 2, state.height / 2);
  }

  function resetView() {
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    state.followTip = false;
    emitViewChange();
    renderFrame();
  }

  function setFollowTip(enabled) {
    const nextEnabled = Boolean(enabled);
    if (!nextEnabled) {
      resetView();
      return;
    }
    state.followTip = true;
    if (state.zoom < 1.25) {
      state.zoom = FOLLOW_TIP_DEFAULT_ZOOM;
    }
    if (state.lastTip) {
      const viewScale = getBaseScale() * state.zoom;
      state.panX = -state.lastTip.x * viewScale;
      state.panY = -state.lastTip.y * viewScale;
    }
    emitViewChange();
    renderFrame();
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (width === state.width && height === state.height && dpr === state.dpr) {
      return;
    }

    state.width = width;
    state.height = height;
    state.dpr = dpr;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
  }

  function computeBoundsRadius(points) {
    let maxDist = 0;
    for (let i = 0; i < points.length; i++) {
      const dist = Math.hypot(points[i].x, points[i].y);
      if (dist > maxDist) {
        maxDist = dist;
      }
    }
    return maxDist > 0 ? maxDist : 1;
  }

  function getActiveK() {
    if (state.coeffs.length === 0) {
      return 0;
    }
    return Math.max(1, Math.min(Math.floor(state.k), state.coeffs.length));
  }

  // Precompute the K-term reconstructed curve whenever K or data changes.
  // Uses O(N log N) Inverse FFT for power-of-2 N so dragging K up to 2048
  // stays silky smooth at 60 fps with zero per-point object allocations.
  function rebuildReconstructed() {
    const N = state.points.length;
    const activeK = getActiveK();
    if (N === 0 || activeK === 0) {
      state.reX = new Float64Array(0);
      state.reY = new Float64Array(0);
      return;
    }

    if (N > 0 && (N & (N - 1)) === 0) {
      const reBuf = new Float64Array(N);
      const imBuf = new Float64Array(N);
      for (let j = 0; j < activeK; j++) {
        const c = state.coeffs[j];
        const bin = c.freq < 0 ? c.freq + N : c.freq;
        reBuf[bin] = c.re;
        imBuf[bin] = c.im;
      }
      computeInverseFFT(reBuf, imBuf);
      state.reX = reBuf;
      state.reY = imBuf;
      return;
    }

    const reX = new Float64Array(N);
    const reY = new Float64Array(N);
    for (let n = 0; n < N; n++) {
      const t = (TWO_PI * n) / N;
      let x = 0;
      let y = 0;
      for (let j = 0; j < activeK; j++) {
        const c = state.coeffs[j];
        const angle = c.freq * t + c.phase;
        x += c.amp * Math.cos(angle);
        y += c.amp * Math.sin(angle);
      }
      reX[n] = x;
      reY[n] = y;
    }
    state.reX = reX;
    state.reY = reY;
  }

  function setData(points, coeffs) {
    state.points = points;
    state.coeffs = coeffs;
    state.boundsRadius =
      points.length > 0 ? computeBoundsRadius(points) : 180;
    state.k =
      coeffs.length > 0 ? Math.max(1, Math.min(state.k, coeffs.length)) : 0;
    state.time = 0;
    rebuildReconstructed();
    renderFrame();
  }

  /**
   * Caches a binary edge map on an offscreen canvas so toggling Show Edge Map
   * draws crisply with zero per-frame pixel loops. When `transform` is given
   * ({ centerX, centerY, scale }), the map aligns pixel-for-pixel behind the
   * normalized Fourier curve.
   */
  function setEdgeMap(edgeMap, transform = null) {
    if (!edgeMap || !edgeMap.edges || edgeMap.width <= 0 || edgeMap.height <= 0) {
      state.edgeOverlayCanvas = null;
      state.edgeWidth = 0;
      state.edgeHeight = 0;
      state.edgeTransform = null;
      renderFrame();
      return;
    }

    const { width, height, edges } = edgeMap;
    const off = document.createElement("canvas");
    off.width = width;
    off.height = height;
    const offCtx = off.getContext("2d");

    if (offCtx) {
      const imgData = offCtx.createImageData(width, height);
      const pixels = imgData.data;
      for (let i = 0; i < edges.length; i++) {
        if (edges[i] === 1) {
          const offset = i * 4;
          pixels[offset] = 56;
          pixels[offset + 1] = 189;
          pixels[offset + 2] = 248;
          pixels[offset + 3] = 165;
        }
      }
      offCtx.putImageData(imgData, 0, 0);
    }

    state.edgeOverlayCanvas = off;
    state.edgeWidth = width;
    state.edgeHeight = height;
    state.edgeTransform = transform;
    renderFrame();
  }

  /**
   * Crossfades the real official artwork behind the Fourier line drawing
   * using the exact same `edgeTransform` alignment rectangle. Pass `null` to
   * clear immediately (e.g., when starting a new guessing round).
   */
  function setRevealArtwork(img, targetAlpha = 0.85) {
    if (!img) {
      state.revealArtwork = null;
      state.revealAlpha = 0;
      state.revealTargetAlpha = 0;
      renderFrame();
      return;
    }

    state.revealArtwork = img;
    state.revealTargetAlpha = Math.max(0, Math.min(1, targetAlpha));
    state.revealAlpha = state.rafId === null ? state.revealTargetAlpha : 0;
    renderFrame();
  }

  function setOptions(partial = {}) {
    let kChanged = false;
    if (typeof partial.k === "number" && partial.k !== state.k) {
      state.k = partial.k;
      kChanged = true;
    }
    if (typeof partial.speed === "number") {
      state.speed = partial.speed;
    }
    if (typeof partial.showEpicycles === "boolean") {
      state.showEpicycles = partial.showEpicycles;
    }
    if (typeof partial.showEdgeMap === "boolean") {
      state.showEdgeMap = partial.showEdgeMap;
    }
    if (typeof partial.hidePenUp === "boolean") {
      state.hidePenUp = partial.hidePenUp;
    }
    if (kChanged) {
      rebuildReconstructed();
    }
    renderFrame();
  }

  function reset() {
    state.time = 0;
    renderFrame();
  }

  function isSegmentPenDown(prevIndex, currIndex) {
    const points = state.points;
    return Boolean(points[prevIndex]?.penDown && points[currIndex]?.penDown);
  }

  function drawGrid(cx, cy, scale) {
    ctx.save();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;

    // Crosshair axes through origin (0, 0)
    ctx.beginPath();
    ctx.moveTo(0, cy);
    ctx.lineTo(state.width, cy);
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, state.height);
    ctx.stroke();

    // Subtle reference ring at the path's outer radius
    ctx.beginPath();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.arc(cx, cy, state.boundsRadius * scale, 0, TWO_PI);
    ctx.stroke();
    ctx.restore();
  }

  function drawPolyline(cx, cy, scale, limitIndex, liveTip, style) {
    const reX = state.reX;
    const reY = state.reY;
    const N = reX.length;
    if (N === 0) {
      return;
    }

    const end = Math.max(0, Math.min(limitIndex, N - 1));

    // Pass 1: Pen-down segments
    ctx.save();
    ctx.strokeStyle = style.penDownColor;
    ctx.lineWidth = style.penDownWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();

    let drawing = false;
    for (let i = 1; i <= end; i++) {
      if (isSegmentPenDown(i - 1, i)) {
        if (!drawing) {
          ctx.moveTo(cx + reX[i - 1] * scale, cy + reY[i - 1] * scale);
          drawing = true;
        }
        ctx.lineTo(cx + reX[i] * scale, cy + reY[i] * scale);
      } else {
        drawing = false;
      }
    }

    if (liveTip && end + 1 < N && isSegmentPenDown(end, end + 1)) {
      if (!drawing) {
        ctx.moveTo(cx + reX[end] * scale, cy + reY[end] * scale);
      }
      ctx.lineTo(cx + liveTip.x * scale, cy + liveTip.y * scale);
    }

    // When drawing the full closed loop, also check the closing wrap segment.
    if (!liveTip && end === N - 1 && isSegmentPenDown(N - 1, 0)) {
      ctx.moveTo(cx + reX[N - 1] * scale, cy + reY[N - 1] * scale);
      ctx.lineTo(cx + reX[0] * scale, cy + reY[0] * scale);
    }

    ctx.stroke();
    ctx.restore();

    // Pass 2: Pen-up bridge segments (only if user wants to see them)
    if (state.hidePenUp) {
      return;
    }

    ctx.save();
    ctx.strokeStyle = style.penUpColor;
    ctx.lineWidth = style.penUpWidth;
    ctx.setLineDash([5, 5]);
    ctx.lineCap = "round";
    ctx.beginPath();

    for (let i = 1; i <= end; i++) {
      if (!isSegmentPenDown(i - 1, i)) {
        ctx.moveTo(cx + reX[i - 1] * scale, cy + reY[i - 1] * scale);
        ctx.lineTo(cx + reX[i] * scale, cy + reY[i] * scale);
      }
    }

    if (liveTip && end + 1 < N && !isSegmentPenDown(end, end + 1)) {
      ctx.moveTo(cx + reX[end] * scale, cy + reY[end] * scale);
      ctx.lineTo(cx + liveTip.x * scale, cy + liveTip.y * scale);
    }

    if (!liveTip && end === N - 1 && !isSegmentPenDown(N - 1, 0)) {
      ctx.moveTo(cx + reX[N - 1] * scale, cy + reY[N - 1] * scale);
      ctx.lineTo(cx + reX[0] * scale, cy + reY[0] * scale);
    }

    ctx.stroke();
    ctx.restore();
  }

  function drawEpicycles(cx, cy, scale, t) {
    const activeK = getActiveK();
    let x = 0;
    let y = 0;

    for (let j = 0; j < activeK; j++) {
      const c = state.coeffs[j];
      const prevX = x;
      const prevY = y;
      const angle = c.freq * t + c.phase;

      x += c.amp * Math.cos(angle);
      y += c.amp * Math.sin(angle);

      if (!state.showEpicycles) {
        continue;
      }

      const screenPrevX = cx + prevX * scale;
      const screenPrevY = cy + prevY * scale;
      const screenCurrX = cx + x * scale;
      const screenCurrY = cy + y * scale;
      const radius = c.amp * scale;

      if (radius >= 0.75) {
        ctx.beginPath();
        ctx.strokeStyle = "rgba(56, 189, 248, 0.22)";
        ctx.lineWidth = 1;
        ctx.arc(screenPrevX, screenPrevY, radius, 0, TWO_PI);
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.strokeStyle = "rgba(125, 211, 252, 0.55)";
      ctx.lineWidth = 1.1;
      ctx.moveTo(screenPrevX, screenPrevY);
      ctx.lineTo(screenCurrX, screenCurrY);
      ctx.stroke();
    }

    // Draw the final tip dot
    const tipScreenX = cx + x * scale;
    const tipScreenY = cy + y * scale;
    ctx.save();
    ctx.fillStyle = "#f8fafc";
    ctx.shadowColor = "#38bdf8";
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.arc(tipScreenX, tipScreenY, 4, 0, TWO_PI);
    ctx.fill();
    ctx.restore();

    return { x, y };
  }

  function renderFrame() {
    resize();
    ctx.save();
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

    // Background clear
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(0, 0, state.width, state.height);

    const cx = state.width / 2;
    const cy = state.height / 2;
    const baseScale = getBaseScale();
    const scale = baseScale * state.zoom;
    const viewCx = cx + state.panX;
    const viewCy = cy + state.panY;

    drawGrid(viewCx, viewCy, scale);

    if (state.revealArtwork && state.revealAlpha > 0) {
      drawAlignedArtwork(viewCx, viewCy, scale);
    }

    if (state.showEdgeMap && state.edgeOverlayCanvas) {
      drawEdgeOverlay(viewCx, viewCy, scale);
    }

    if (state.reX.length === 0) {
      state.lastTip = null;
      ctx.restore();
      return;
    }

    const N = state.reX.length;
    const normalizedProgress = (state.time % TWO_PI) / TWO_PI;
    const currentIndex = Math.min(N - 1, Math.floor(normalizedProgress * N));

    // Faint preview of full K-term approximation so K slider changes are
    // immediately visible across the entire face and eyes.
    drawPolyline(viewCx, viewCy, scale, N - 1, null, {
      penDownColor: "rgba(56, 189, 248, 0.24)",
      penDownWidth: 1.75,
      penUpColor: "rgba(251, 146, 60, 0.26)",
      penUpWidth: 1.15,
    });

    // Live epicycle chain evaluated continuously at exact angle t
    const liveTip = drawEpicycles(viewCx, viewCy, scale, state.time);
    state.lastTip = liveTip;

    // Bright active ink trace drawn from t = 0 up to current angle t
    drawPolyline(viewCx, viewCy, scale, currentIndex, liveTip, {
      penDownColor: "#f8fafc",
      penDownWidth: 2.5,
      penUpColor: "rgba(251, 146, 60, 0.78)",
      penUpWidth: 1.5,
    });

    ctx.restore();
  }

  function drawAlignedArtwork(cx, cy, scale) {
    const img = state.revealArtwork;
    if (!img) {
      return;
    }

    ctx.save();
    ctx.globalAlpha = state.revealAlpha;

    if (state.edgeTransform && state.edgeWidth > 0 && state.edgeHeight > 0) {
      const { centerX, centerY, scale: normScale } = state.edgeTransform;
      const totalScale = normScale * scale;
      const drawX = cx - (centerX + 0.5) * totalScale;
      const drawY = cy - (centerY + 0.5) * totalScale;
      const drawW = state.edgeWidth * totalScale;
      const drawH = state.edgeHeight * totalScale;
      ctx.drawImage(img, drawX, drawY, drawW, drawH);
    } else {
      const imgW = img.naturalWidth || img.width || 1;
      const imgH = img.naturalHeight || img.height || 1;
      const fit = Math.min((state.width * 0.72) / imgW, (state.height * 0.72) / imgH);
      const drawW = imgW * fit;
      const drawH = imgH * fit;
      ctx.drawImage(img, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
    }

    ctx.restore();
  }

  function drawEdgeOverlay(cx, cy, scale) {
    const off = state.edgeOverlayCanvas;
    if (!off) {
      return;
    }

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    if (state.edgeTransform && state.points.length > 0) {
      const { centerX, centerY, scale: normScale } = state.edgeTransform;
      const totalScale = normScale * scale;
      const drawX = cx - (centerX + 0.5) * totalScale;
      const drawY = cy - (centerY + 0.5) * totalScale;
      const drawW = state.edgeWidth * totalScale;
      const drawH = state.edgeHeight * totalScale;
      ctx.drawImage(off, drawX, drawY, drawW, drawH);
    } else {
      // Preview mode before drawing (or when blank): fit cleanly in viewport.
      const maxW = state.width * 0.78;
      const maxH = state.height * 0.78;
      const fit = Math.min(maxW / state.edgeWidth, maxH / state.edgeHeight);
      const drawW = state.edgeWidth * fit;
      const drawH = state.edgeHeight * fit;
      ctx.drawImage(off, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
    }

    ctx.restore();
  }

  function tick(timestamp) {
    if (state.lastFrameTime === 0) {
      state.lastFrameTime = timestamp;
    }
    const deltaSeconds = Math.min((timestamp - state.lastFrameTime) / 1000, 0.05);
    state.lastFrameTime = timestamp;

    // Smoothly ramp reveal artwork opacity over ~0.9s.
    if (state.revealArtwork && state.revealAlpha < state.revealTargetAlpha) {
      state.revealAlpha = Math.min(
        state.revealTargetAlpha,
        state.revealAlpha + deltaSeconds / 0.9
      );
    }

    // One full loop takes ~8 seconds at speed = 1.0
    const angularVelocity = (TWO_PI / 8) * state.speed;
    state.time = (state.time + deltaSeconds * angularVelocity) % TWO_PI;

    // Smooth frame-rate-independent camera tracking when Follow Tip is active.
    if (state.followTip && state.lastTip) {
      const viewScale = getBaseScale() * state.zoom;
      const targetPanX = -state.lastTip.x * viewScale;
      const targetPanY = -state.lastTip.y * viewScale;
      const damping = 1 - Math.exp(-deltaSeconds * 8);
      state.panX += (targetPanX - state.panX) * damping;
      state.panY += (targetPanY - state.panY) * damping;
    }

    renderFrame();
    state.rafId = window.requestAnimationFrame(tick);
  }

  function start() {
    if (state.rafId !== null) {
      return;
    }
    state.lastFrameTime = 0;
    state.rafId = window.requestAnimationFrame(tick);
  }

  function stop() {
    if (state.rafId !== null) {
      window.cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
  }

  // ---- Interactive Zoom, Drag-to-Pan & Pinch-to-Zoom ----
  const activePointers = new Map();
  let lastPinchDist = 0;

  function getCanvasLocalPoint(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  function getPinchMetrics() {
    const pts = Array.from(activePointers.values());
    const dx = pts[1].x - pts[0].x;
    const dy = pts[1].y - pts[0].y;
    return {
      dist: Math.hypot(dx, dy),
      midX: (pts[0].x + pts[1].x) / 2,
      midY: (pts[0].y + pts[1].y) / 2,
    };
  }

  function handleWheel(evt) {
    evt.preventDefault();
    const pt = getCanvasLocalPoint(evt.clientX, evt.clientY);
    const factor = evt.deltaY < 0 ? 1.15 : 1 / 1.15;
    zoomAtScreenPoint(state.zoom * factor, pt.x, pt.y);
  }

  function handlePointerDown(evt) {
    if (evt.pointerType === "mouse" && evt.button !== 0) {
      return;
    }
    const pt = getCanvasLocalPoint(evt.clientX, evt.clientY);
    activePointers.set(evt.pointerId, pt);
    canvas.setPointerCapture?.(evt.pointerId);

    if (activePointers.size === 1) {
      canvas.classList.add("is-panning");
    } else if (activePointers.size === 2) {
      lastPinchDist = getPinchMetrics().dist;
    }
  }

  function handlePointerMove(evt) {
    const prev = activePointers.get(evt.pointerId);
    if (!prev) {
      return;
    }
    const curr = getCanvasLocalPoint(evt.clientX, evt.clientY);
    activePointers.set(evt.pointerId, curr);

    if (activePointers.size === 1) {
      const dx = curr.x - prev.x;
      const dy = curr.y - prev.y;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        if (state.followTip) {
          state.followTip = false;
          emitViewChange();
        }
        state.panX += dx;
        state.panY += dy;
        renderFrame();
      }
    } else if (activePointers.size === 2) {
      const { dist, midX, midY } = getPinchMetrics();
      if (lastPinchDist > 4 && dist > 4) {
        if (state.followTip) {
          state.followTip = false;
        }
        zoomAtScreenPoint(state.zoom * (dist / lastPinchDist), midX, midY);
      }
      lastPinchDist = dist;
    }
  }

  function handlePointerUp(evt) {
    activePointers.delete(evt.pointerId);
    if (activePointers.size < 2) {
      lastPinchDist = 0;
    }
    if (activePointers.size === 0) {
      canvas.classList.remove("is-panning");
    }
  }

  function handleDoubleClick() {
    resetView();
  }

  canvas.addEventListener("wheel", handleWheel, { passive: false });
  canvas.addEventListener("pointerdown", handlePointerDown);
  canvas.addEventListener("pointermove", handlePointerMove);
  canvas.addEventListener("pointerup", handlePointerUp);
  canvas.addEventListener("pointercancel", handlePointerUp);
  canvas.addEventListener("dblclick", handleDoubleClick);

  let pendingResizeRaf = null;
  const scheduleResizeRender = () => {
    if (pendingResizeRaf !== null) {
      return;
    }
    pendingResizeRaf = window.requestAnimationFrame(() => {
      pendingResizeRaf = null;
      renderFrame();
    });
  };

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(scheduleResizeRender)
      : null;

  if (resizeObserver) {
    resizeObserver.observe(canvas);
  } else {
    window.addEventListener("resize", scheduleResizeRender);
  }

  return {
    setData,
    setEdgeMap,
    setRevealArtwork,
    setOptions,
    setZoom,
    resetView,
    setFollowTip,
    getViewState,
    reset,
    start,
    stop,
    destroy() {
      stop();
      canvas.removeEventListener("wheel", handleWheel);
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerup", handlePointerUp);
      canvas.removeEventListener("pointercancel", handlePointerUp);
      canvas.removeEventListener("dblclick", handleDoubleClick);
      if (pendingResizeRaf !== null) {
        window.cancelAnimationFrame(pendingResizeRaf);
        pendingResizeRaf = null;
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
      } else {
        window.removeEventListener("resize", scheduleResizeRender);
      }
    },
  };
}
