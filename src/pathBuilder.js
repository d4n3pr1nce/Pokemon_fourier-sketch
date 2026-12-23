// 8-neighbor offsets ordered 4-connected first (N, E, S, W), then diagonals.
// Preferring orthogonal steps prevents cutting diagonally past corner pixels.
const NEIGHBOR_OFFSETS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
];

/**
 * Extracts 8-connected edge pixels into ordered polylines using an explicit
 * iterative stack (no recursion). Splits branches onto the stack so each
 * returned polyline is continuously connected with no internal teleport jumps.
 * Discards noise specks shorter than `minLength`.
 *
 * @param {{ width: number, height: number, edges: Uint8Array }} edgeMap
 * @param {number} [minLength=6]
 * @returns {Array<Array<{ x: number, y: number }>>}
 */
export function extractStrokes(edgeMap, minLength = 6) {
  const { width, height, edges } = edgeMap;
  const total = width * height;
  if (width <= 0 || height <= 0 || !edges || edges.length !== total) {
    throw new Error(
      "extractStrokes: edgeMap.edges length must equal width * height."
    );
  }

  const visited = new Uint8Array(total);
  const strokes = [];
  const branchStack = [];

  for (let startIdx = 0; startIdx < total; startIdx++) {
    if (edges[startIdx] !== 1 || visited[startIdx] === 1) {
      continue;
    }

    branchStack.push(startIdx);

    while (branchStack.length > 0) {
      const seedIdx = branchStack.pop();
      if (visited[seedIdx] === 1) {
        continue;
      }

      const stroke = [];
      let curr = seedIdx;

      // Follow one unbroken chain pixel-by-pixel; push extra branch neighbors
      // onto branchStack so they start their own clean polylines.
      while (curr !== -1) {
        visited[curr] = 1;
        const x = curr % width;
        const y = (curr - x) / width;
        stroke.push({ x, y });

        let nextCurr = -1;

        for (let i = 0; i < NEIGHBOR_OFFSETS.length; i++) {
          const [dx, dy] = NEIGHBOR_OFFSETS[i];
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
            continue;
          }
          const nIdx = ny * width + nx;
          if (edges[nIdx] !== 1 || visited[nIdx] === 1) {
            continue;
          }

          if (nextCurr === -1) {
            nextCurr = nIdx;
          } else {
            branchStack.push(nIdx);
          }
        }

        curr = nextCurr;
      }

      if (stroke.length >= minLength) {
        strokes.push(stroke);
      }
    }
  }

  return strokes;
}

/**
 * Orders strokes greedily by nearest endpoint, checking BOTH start and end of
 * every unvisited stroke (reversing traversal if the end is closer).
 * Inserts linearly interpolated `penDown: false` bridge points between jumps
 * and marks stroke pixels `penDown: true`. Does not mutate input arrays.
 *
 * @param {Array<Array<{ x: number, y: number }>>} strokes
 * @returns {Array<{ x: number, y: number, penDown: boolean }>}
 */
export function orderAndStitchStrokes(strokes) {
  if (!Array.isArray(strokes) || strokes.length === 0) {
    return [];
  }

  const valid = strokes.filter((s) => Array.isArray(s) && s.length > 0);
  if (valid.length === 0) {
    return [];
  }

  const used = new Uint8Array(valid.length);
  const stitched = [];

  // Seed with the first stroke in forward order.
  used[0] = 1;
  appendStroke(stitched, valid[0], false);

  for (let step = 1; step < valid.length; step++) {
    const current = stitched[stitched.length - 1];
    let bestIdx = -1;
    let bestReverse = false;
    let bestDistSq = Infinity;

    for (let i = 0; i < valid.length; i++) {
      if (used[i] === 1) {
        continue;
      }
      const candidate = valid[i];
      const startPt = candidate[0];
      const endPt = candidate[candidate.length - 1];

      const dStart = distSq(current, startPt);
      if (dStart < bestDistSq) {
        bestDistSq = dStart;
        bestIdx = i;
        bestReverse = false;
      }

      const dEnd = distSq(current, endPt);
      if (dEnd < bestDistSq) {
        bestDistSq = dEnd;
        bestIdx = i;
        bestReverse = true;
      }
    }

    used[bestIdx] = 1;
    const nextStroke = valid[bestIdx];
    const targetStart = bestReverse
      ? nextStroke[nextStroke.length - 1]
      : nextStroke[0];

    appendBridge(stitched, current, targetStart);
    appendStroke(stitched, nextStroke, bestReverse);
  }

  return stitched;
}

function distSq(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return dx * dx + dy * dy;
}

function appendStroke(target, stroke, reverse) {
  if (reverse) {
    for (let i = stroke.length - 1; i >= 0; i--) {
      const p = stroke[i];
      target.push({ x: p.x, y: p.y, penDown: true });
    }
  } else {
    for (let i = 0; i < stroke.length; i++) {
      const p = stroke[i];
      target.push({ x: p.x, y: p.y, penDown: true });
    }
  }
}

function appendBridge(target, from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const gap = Math.hypot(dx, dy);

  // Always insert at least 1 pen-up separator between distinct strokes, and
  // space longer jumps at ~1px intervals so DFT sees smooth transitions.
  const bridgeCount = Math.max(1, Math.ceil(gap) - 1);

  for (let i = 1; i <= bridgeCount; i++) {
    const t = i / (bridgeCount + 1);
    target.push({
      x: from.x + dx * t,
      y: from.y + dy * t,
      penDown: false,
    });
  }
}

/**
 * Resamples a polyline uniformly by cumulative arc length while preserving
 * `penDown` flags, then centers it around (0, 0) and uniformly scales it so
 * its furthest point sits at `targetRadius`.
 *
 * @param {Array<{ x: number, y: number, penDown?: boolean }>} rawPoints
 * @param {number} [targetCount=1024]
 * @param {number} [targetRadius=180]
 * @returns {Array<{ x: number, y: number, penDown: boolean }>}
 */
export function resampleAndNormalize(
  rawPoints,
  targetCount = 1024,
  targetRadius = 180
) {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0 || targetCount <= 0) {
    return [];
  }

  const n = rawPoints.length;
  if (n === 1) {
    const pd = rawPoints[0].penDown !== false;
    return Array.from({ length: targetCount }, () => ({
      x: 0,
      y: 0,
      penDown: pd,
    }));
  }

  const cumLen = new Float64Array(n);
  cumLen[0] = 0;
  for (let i = 1; i < n; i++) {
    const prev = rawPoints[i - 1];
    const curr = rawPoints[i];
    cumLen[i] = cumLen[i - 1] + Math.hypot(curr.x - prev.x, curr.y - prev.y);
  }

  const totalLength = cumLen[n - 1];
  if (totalLength === 0) {
    const pd = rawPoints[0].penDown !== false;
    return Array.from({ length: targetCount }, () => ({
      x: 0,
      y: 0,
      penDown: pd,
    }));
  }

  const sampled = new Array(targetCount);
  let seg = 0;

  for (let i = 0; i < targetCount; i++) {
    // Periodic spacing over [0, totalLength) avoids duplicating start and end.
    const targetDist = (i / targetCount) * totalLength;

    while (seg < n - 2 && cumLen[seg + 1] < targetDist) {
      seg++;
    }

    const p0 = rawPoints[seg];
    const p1 = rawPoints[seg + 1];
    const segLen = cumLen[seg + 1] - cumLen[seg];
    const t = segLen > 0 ? (targetDist - cumLen[seg]) / segLen : 0;

    const penDown =
      t === 0
        ? p0.penDown !== false
        : p0.penDown !== false && p1.penDown !== false;

    sampled[i] = {
      x: p0.x + (p1.x - p0.x) * t,
      y: p0.y + (p1.y - p0.y) * t,
      penDown,
    };
  }

  // Center around the bounding-box midpoint so symmetric art sits at (0, 0).
  const { centerX, centerY, scale } = computeNormalizationTransform(
    sampled,
    targetRadius
  );

  for (let i = 0; i < targetCount; i++) {
    sampled[i].x = (sampled[i].x - centerX) * scale;
    sampled[i].y = (sampled[i].y - centerY) * scale;
  }

  return sampled;
}

function computeNormalizationTransform(points, targetRadius) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  let maxDist = 0;
  for (let i = 0; i < points.length; i++) {
    const dist = Math.hypot(points[i].x - centerX, points[i].y - centerY);
    if (dist > maxDist) {
      maxDist = dist;
    }
  }

  const scale = maxDist > 0 ? targetRadius / maxDist : 1;
  return { centerX, centerY, scale };
}

function appendHermiteBridge(target, from, to, t0, t1) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const gap = Math.hypot(dx, dy);

  const bridgeCount = Math.max(1, Math.ceil(gap) - 1);
  // Clamp tangent handle length so bridges ease gently without wild overshoot.
  const handleLen = gap * 0.35;
  const m0x = t0.x * handleLen;
  const m0y = t0.y * handleLen;
  const m1x = t1.x * handleLen;
  const m1y = t1.y * handleLen;

  for (let i = 1; i <= bridgeCount; i++) {
    const t = i / (bridgeCount + 1);
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    target.push({
      x: h00 * from.x + h10 * m0x + h01 * to.x + h11 * m1x,
      y: h00 * from.y + h10 * m0y + h01 * to.y + h11 * m1y,
      penDown: false,
    });
  }
}

function computeEndpointTangent(stroke, atEnd, reverse) {
  const len = stroke.length;
  if (len < 2) {
    return { x: 0, y: 0 };
  }

  const span = Math.min(4, len - 1);
  let dx = 0;
  let dy = 0;

  if ((!atEnd && !reverse) || (atEnd && reverse)) {
    // Tangent oriented along traversal leaving index 0 (or reversed end).
    const p0 = stroke[0];
    const p1 = stroke[span];
    dx = p1.x - p0.x;
    dy = p1.y - p0.y;
  } else {
    const p0 = stroke[len - 1 - span];
    const p1 = stroke[len - 1];
    dx = p1.x - p0.x;
    dy = p1.y - p0.y;
  }

  if (reverse) {
    dx = -dx;
    dy = -dy;
  }

  const mag = Math.hypot(dx, dy);
  return mag > 1e-6 ? { x: dx / mag, y: dy / mag } : { x: 0, y: 0 };
}

function cloneReversed(stroke) {
  const out = new Array(stroke.length);
  for (let i = 0; i < stroke.length; i++) {
    out[i] = stroke[stroke.length - 1 - i];
  }
  return out;
}

/**
 * Welds stroke pairs whose endpoints sit within `maxGap` pixels so small
 * Canny breaks turn back into single unbroken strokes without pen-up bridges.
 */
function mergeNearbyStrokes(strokes, maxGap = 3) {
  if (strokes.length <= 1 || maxGap <= 0) {
    return strokes.map((s) => s.slice());
  }

  const maxGapSq = maxGap * maxGap;
  const pool = strokes.filter((s) => s.length > 0).map((s) => s.slice());
  let mergedAny = true;

  while (mergedAny && pool.length > 1) {
    mergedAny = false;

    for (let i = 0; i < pool.length; i++) {
      const a = pool[i];
      if (!a) continue;

      let bestJ = -1;
      let bestMode = ""; // "ae-bs" | "ae-be" | "as-bs" | "as-be"
      let bestDistSq = maxGapSq;

      const aStart = a[0];
      const aEnd = a[a.length - 1];

      for (let j = i + 1; j < pool.length; j++) {
        const b = pool[j];
        if (!b) continue;

        const bStart = b[0];
        const bEnd = b[b.length - 1];

        const d1 = distSq(aEnd, bStart);
        if (d1 <= bestDistSq) {
          bestDistSq = d1;
          bestJ = j;
          bestMode = "ae-bs";
        }
        const d2 = distSq(aEnd, bEnd);
        if (d2 <= bestDistSq) {
          bestDistSq = d2;
          bestJ = j;
          bestMode = "ae-be";
        }
        const d3 = distSq(aStart, bEnd);
        if (d3 <= bestDistSq) {
          bestDistSq = d3;
          bestJ = j;
          bestMode = "as-be";
        }
        const d4 = distSq(aStart, bStart);
        if (d4 <= bestDistSq) {
          bestDistSq = d4;
          bestJ = j;
          bestMode = "as-bs";
        }
      }

      if (bestJ !== -1) {
        const b = pool[bestJ];
        let joined;
        if (bestMode === "ae-bs") {
          joined = a.concat(b);
        } else if (bestMode === "ae-be") {
          joined = a.concat(cloneReversed(b));
        } else if (bestMode === "as-be") {
          joined = b.concat(a);
        } else {
          joined = cloneReversed(b).concat(a);
        }
        pool[i] = joined;
        pool[bestJ] = null;
        mergedAny = true;
      }
    }

    if (mergedAny) {
      let writeIdx = 0;
      for (let readIdx = 0; readIdx < pool.length; readIdx++) {
        if (pool[readIdx] !== null) {
          pool[writeIdx++] = pool[readIdx];
        }
      }
      pool.length = writeIdx;
    }
  }

  return pool;
}

function getOrderedStart(item) {
  return item.reverse
    ? item.stroke[item.stroke.length - 1]
    : item.stroke[0];
}

function getOrderedEnd(item) {
  return item.reverse
    ? item.stroke[0]
    : item.stroke[item.stroke.length - 1];
}

function buildGreedyOrder(strokes) {
  const used = new Uint8Array(strokes.length);
  const ordered = [];

  used[0] = 1;
  ordered.push({ stroke: strokes[0], reverse: false });

  for (let step = 1; step < strokes.length; step++) {
    const current = getOrderedEnd(ordered[ordered.length - 1]);
    let bestIdx = -1;
    let bestReverse = false;
    let bestDistSq = Infinity;

    for (let i = 0; i < strokes.length; i++) {
      if (used[i] === 1) continue;
      const s = strokes[i];
      const dStart = distSq(current, s[0]);
      if (dStart < bestDistSq) {
        bestDistSq = dStart;
        bestIdx = i;
        bestReverse = false;
      }
      const dEnd = distSq(current, s[s.length - 1]);
      if (dEnd < bestDistSq) {
        bestDistSq = dEnd;
        bestIdx = i;
        bestReverse = true;
      }
    }

    used[bestIdx] = 1;
    ordered.push({ stroke: strokes[bestIdx], reverse: bestReverse });
  }

  return ordered;
}

/**
 * Untangles crossed pen-up jumps in the closed stroke tour using bounded 2-opt
 * reversals (preserving each stroke's exact geometry while reducing jumpRatio).
 */
function optimizeStrokeOrder2Opt(ordered, maxPasses = 8) {
  const M = ordered.length;
  if (M < 3) {
    return ordered;
  }

  const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

  for (let pass = 0; pass < maxPasses; pass++) {
    let improved = false;

    for (let i = 0; i < M - 1; i++) {
      const aEnd = getOrderedEnd(ordered[i]);
      const bStart = getOrderedStart(ordered[i + 1]);

      for (let j = i + 2; j < M; j++) {
        // Skip reversing the entire tour (no edge change).
        if (i === 0 && j === M - 1) continue;

        const cEnd = getOrderedEnd(ordered[j]);
        const dStart = getOrderedStart(ordered[(j + 1) % M]);

        const oldCost = dist(aEnd, bStart) + dist(cEnd, dStart);
        const newCost = dist(aEnd, cEnd) + dist(bStart, dStart);

        if (newCost + 1e-6 < oldCost) {
          // Reverse sub-slice [i+1 .. j] and flip each stroke's traversal direction.
          let left = i + 1;
          let right = j;
          while (left <= right) {
            if (left === right) {
              ordered[left].reverse = !ordered[left].reverse;
            } else {
              const tmp = ordered[left];
              ordered[left] = ordered[right];
              ordered[right] = tmp;
              ordered[left].reverse = !ordered[left].reverse;
              ordered[right].reverse = !ordered[right].reverse;
            }
            left++;
            right--;
          }
          improved = true;
          break;
        }
      }

      if (improved) {
        break;
      }
    }

    if (!improved) {
      break;
    }
  }

  return ordered;
}

/**
 * Full single-chain path-building pipeline:
 * 1. Extract 8-connected strokes & prune specks (< minStrokeLength)
 * 2. Merge broken endpoints within `mergeGap` px
 * 3. Greedy nearest-neighbor + 2-opt tour optimization
 * 4. Smooth C1 Hermite `penDown: false` bridges (reduces Gibbs ringing)
 * 5. Uniform periodic arc-length resampling to `targetCount` centered at (0, 0)
 *
 * Also returns `transform: { centerX, centerY, scale }` mapping raw edge-map
 * pixel coordinates into normalized Fourier coordinates for exact overlays.
 *
 * @param {{ width: number, height: number, edges: Uint8Array }} edgeMap
 * @param {{ minStrokeLength?: number, targetCount?: number, targetRadius?: number, mergeGap?: number }} [options]
 * @returns {{
 *   points: Array<{ x: number, y: number, penDown: boolean }>,
 *   strokeCount: number,
 *   jumpRatio: number,
 *   transform: { centerX: number, centerY: number, scale: number } | null
 * }}
 */
export function buildFourierPath(edgeMap, options = {}) {
  const {
    minStrokeLength = 10,
    targetCount = 2048,
    targetRadius = 180,
    mergeGap = 3,
  } = options;

  const rawStrokes = extractStrokes(edgeMap, minStrokeLength);
  if (rawStrokes.length === 0) {
    return { points: [], strokeCount: 0, jumpRatio: 0, transform: null };
  }

  const strokes = mergeNearbyStrokes(rawStrokes, mergeGap);
  const ordered = optimizeStrokeOrder2Opt(buildGreedyOrder(strokes));

  const stitched = [];
  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i];
    if (i > 0) {
      const prevItem = ordered[i - 1];
      const fromPt = getOrderedEnd(prevItem);
      const toPt = getOrderedStart(item);
      const t0 = computeEndpointTangent(prevItem.stroke, true, prevItem.reverse);
      const t1 = computeEndpointTangent(item.stroke, false, item.reverse);
      appendHermiteBridge(stitched, fromPt, toPt, t0, t1);
    }
    appendStroke(stitched, item.stroke, item.reverse);
  }

  // Close the periodic loop back to the starting point with a smooth C1 bridge.
  if (ordered.length > 0 && stitched.length > 1) {
    const firstItem = ordered[0];
    const lastItem = ordered[ordered.length - 1];
    const lastPt = getOrderedEnd(lastItem);
    const firstPt = getOrderedStart(firstItem);
    const closingGap = Math.hypot(firstPt.x - lastPt.x, firstPt.y - lastPt.y);
    if (closingGap > 0.5) {
      const t0 = computeEndpointTangent(lastItem.stroke, true, lastItem.reverse);
      const t1 = computeEndpointTangent(
        firstItem.stroke,
        false,
        firstItem.reverse
      );
      appendHermiteBridge(stitched, lastPt, firstPt, t0, t1);
    }
    stitched.push({ x: firstPt.x, y: firstPt.y, penDown: false });
  }

  // Record the exact pre-normalized transform so overlays align pixel-for-pixel.
  const rawSampled = resampleArcLength(stitched, targetCount);
  const transform = computeNormalizationTransform(rawSampled, targetRadius);
  const points = rawSampled.map((p) => ({
    x: (p.x - transform.centerX) * transform.scale,
    y: (p.y - transform.centerY) * transform.scale,
    penDown: p.penDown,
  }));

  let penUpCount = 0;
  for (let i = 0; i < points.length; i++) {
    if (!points[i].penDown) {
      penUpCount++;
    }
  }

  const jumpRatio = points.length > 0 ? penUpCount / points.length : 0;

  return {
    points,
    strokeCount: strokes.length,
    jumpRatio,
    transform,
  };
}

function resampleArcLength(rawPoints, targetCount) {
  const n = rawPoints.length;
  if (n === 0 || targetCount <= 0) {
    return [];
  }
  if (n === 1) {
    const pd = rawPoints[0].penDown !== false;
    return Array.from({ length: targetCount }, () => ({
      x: rawPoints[0].x,
      y: rawPoints[0].y,
      penDown: pd,
    }));
  }

  const cumLen = new Float64Array(n);
  cumLen[0] = 0;
  for (let i = 1; i < n; i++) {
    const prev = rawPoints[i - 1];
    const curr = rawPoints[i];
    cumLen[i] = cumLen[i - 1] + Math.hypot(curr.x - prev.x, curr.y - prev.y);
  }

  const totalLength = cumLen[n - 1];
  if (totalLength === 0) {
    const pd = rawPoints[0].penDown !== false;
    return Array.from({ length: targetCount }, () => ({
      x: rawPoints[0].x,
      y: rawPoints[0].y,
      penDown: pd,
    }));
  }

  const sampled = new Array(targetCount);
  let seg = 0;

  for (let i = 0; i < targetCount; i++) {
    const targetDist = (i / targetCount) * totalLength;
    while (seg < n - 2 && cumLen[seg + 1] < targetDist) {
      seg++;
    }

    const p0 = rawPoints[seg];
    const p1 = rawPoints[seg + 1];
    const segLen = cumLen[seg + 1] - cumLen[seg];
    const t = segLen > 0 ? (targetDist - cumLen[seg]) / segLen : 0;
    const penDown =
      t === 0
        ? p0.penDown !== false
        : p0.penDown !== false && p1.penDown !== false;

    sampled[i] = {
      x: p0.x + (p1.x - p0.x) * t,
      y: p0.y + (p1.y - p0.y) * t,
      penDown,
    };
  }

  return sampled;
}
