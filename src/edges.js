/**
 * Resizes an image source preserving aspect ratio (longest side <= maxDim),
 * composites it onto solid white (#FFFFFF) to avoid phantom dark borders on
 * transparent PNGs, and converts pixels to perceptual luminance grayscale.
 *
 * @param {HTMLImageElement | ImageBitmap | HTMLCanvasElement | OffscreenCanvas} img
 * @param {number} [maxDim=360]
 * @returns {{ width: number, height: number, gray: Float32Array }}
 */
export function imageToGrayscale(img, maxDim = 360) {
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;

  if (!srcWidth || !srcHeight || srcWidth <= 0 || srcHeight <= 0) {
    throw new Error("imageToGrayscale: image must have positive dimensions.");
  }
  if (!Number.isFinite(maxDim) || maxDim <= 0) {
    throw new Error("imageToGrayscale: maxDim must be a positive number.");
  }

  const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
  const width = Math.max(1, Math.round(srcWidth * scale));
  const height = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("imageToGrayscale: could not acquire 2D canvas context.");
  }

  // Paint solid white BEFORE drawing the image so transparent PNG pixels
  // (rgba 0,0,0,0) do not turn into black regions that trigger false edges.
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const rgba = ctx.getImageData(0, 0, width, height).data;
  const pixelCount = width * height;
  const gray = new Float32Array(pixelCount);

  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    const r = rgba[offset];
    const g = rgba[offset + 1];
    const b = rgba[offset + 2];
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  return { width, height, gray };
}

/**
 * Applies a normalized 3x3 Gaussian blur kernel (weights sum to 16) with
 * border clamping so edges do not darken toward zero.
 * Returns a new Float32Array without mutating the input array.
 *
 * @param {Float32Array} gray
 * @param {number} width
 * @param {number} height
 * @returns {Float32Array}
 */
export function gaussianBlur3x3(gray, width, height) {
  if (width <= 0 || height <= 0 || gray.length !== width * height) {
    throw new Error("gaussianBlur3x3: gray length must equal width * height.");
  }

  const blurred = new Float32Array(width * height);
  const maxX = width - 1;
  const maxY = height - 1;

  for (let y = 0; y < height; y++) {
    const yUp = y > 0 ? y - 1 : 0;
    const yDown = y < maxY ? y + 1 : maxY;
    const rowUp = yUp * width;
    const rowMid = y * width;
    const rowDown = yDown * width;

    for (let x = 0; x < width; x++) {
      const xLeft = x > 0 ? x - 1 : 0;
      const xRight = x < maxX ? x + 1 : maxX;

      // Kernel:
      // [ 1  2  1 ]
      // [ 2  4  2 ] / 16
      // [ 1  2  1 ]
      const sum =
        gray[rowUp + xLeft] +
        2 * gray[rowUp + x] +
        gray[rowUp + xRight] +
        2 * gray[rowMid + xLeft] +
        4 * gray[rowMid + x] +
        2 * gray[rowMid + xRight] +
        gray[rowDown + xLeft] +
        2 * gray[rowDown + x] +
        gray[rowDown + xRight];

      blurred[rowMid + x] = sum / 16;
    }
  }

  return blurred;
}

/**
 * Computes 3x3 Sobel gradient magnitudes and angles (in radians, [-PI, PI]).
 * Outer 1px border stays 0 to avoid asymmetric frame artifacts.
 *
 * @param {Float32Array} gray
 * @param {number} width
 * @param {number} height
 * @returns {{ mag: Float32Array, angle: Float32Array }}
 */
export function computeSobel(gray, width, height) {
  if (width <= 0 || height <= 0 || gray.length !== width * height) {
    throw new Error("computeSobel: gray length must equal width * height.");
  }

  const total = width * height;
  const mag = new Float32Array(total);
  const angle = new Float32Array(total);

  for (let y = 1; y < height - 1; y++) {
    const rowUp = (y - 1) * width;
    const rowMid = y * width;
    const rowDown = (y + 1) * width;

    for (let x = 1; x < width - 1; x++) {
      const tl = gray[rowUp + x - 1];
      const t = gray[rowUp + x];
      const tr = gray[rowUp + x + 1];
      const l = gray[rowMid + x - 1];
      const r = gray[rowMid + x + 1];
      const bl = gray[rowDown + x - 1];
      const b = gray[rowDown + x];
      const br = gray[rowDown + x + 1];

      // Gx = [-1 0 1; -2 0 2; -1 0 1], Gy = [-1 -2 -1; 0 0 0; 1 2 1]
      const gx = -tl + tr - 2 * l + 2 * r - bl + br;
      const gy = -tl - 2 * t - tr + bl + 2 * b + br;

      const idx = rowMid + x;
      mag[idx] = Math.hypot(gx, gy);
      angle[idx] = Math.atan2(gy, gx);
    }
  }

  return { mag, angle };
}

/**
 * Thins Sobel gradient magnitudes down to 1px ridges by suppressing any pixel
 * that is not a local maximum along its quantized gradient direction
 * (0, 45, 90, or 135 degrees in image coordinates where +y points down).
 *
 * @param {Float32Array} mag
 * @param {Float32Array} angle
 * @param {number} width
 * @param {number} height
 * @returns {Float32Array}
 */
export function nonMaxSuppression(mag, angle, width, height) {
  const total = width * height;
  if (
    width <= 0 ||
    height <= 0 ||
    mag.length !== total ||
    angle.length !== total
  ) {
    throw new Error(
      "nonMaxSuppression: mag and angle lengths must equal width * height."
    );
  }

  const suppressed = new Float32Array(total);
  const RAD_TO_DEG = 180 / Math.PI;

  for (let y = 1; y < height - 1; y++) {
    const rowUp = (y - 1) * width;
    const rowMid = y * width;
    const rowDown = (y + 1) * width;

    for (let x = 1; x < width - 1; x++) {
      const idx = rowMid + x;
      const m = mag[idx];
      if (m === 0) {
        continue;
      }

      // Fold negative angles into [0, 180) because ridge checks are undirected.
      let deg = angle[idx] * RAD_TO_DEG;
      if (deg < 0) {
        deg += 180;
      }

      let q = 0;
      let r = 0;

      if (deg < 22.5 || deg >= 157.5) {
        // 0 deg: horizontal gradient (vertical edge) -> compare left & right
        q = mag[rowMid + x - 1];
        r = mag[rowMid + x + 1];
      } else if (deg < 67.5) {
        // 45 deg: top-left to bottom-right gradient -> (+y is down)
        q = mag[rowUp + x - 1];
        r = mag[rowDown + x + 1];
      } else if (deg < 112.5) {
        // 90 deg: vertical gradient (horizontal edge) -> compare top & bottom
        q = mag[rowUp + x];
        r = mag[rowDown + x];
      } else {
        // 135 deg: top-right to bottom-left gradient -> (+y is down)
        q = mag[rowUp + x + 1];
        r = mag[rowDown + x - 1];
      }

      // Using >= on one side and > on the other collapses sharp 2px step-edge
      // plateaus (e.g. unblurred black square on white) to a single 1px ridge.
      if (m >= q && m > r) {
        suppressed[idx] = m;
      }
    }
  }

  return suppressed;
}

/**
 * Links weak edge pixels touching strong edge pixels using an iterative
 * 8-neighbor stack (no recursion). Returns a binary Uint8Array containing
 * only 1 (edge) and 0 (background).
 *
 * @param {Float32Array} nms
 * @param {number} width
 * @param {number} height
 * @param {number} low
 * @param {number} high
 * @returns {Uint8Array}
 */
export function hysteresisThreshold(nms, width, height, low, high) {
  const total = width * height;
  if (width <= 0 || height <= 0 || nms.length !== total) {
    throw new Error(
      "hysteresisThreshold: nms length must equal width * height."
    );
  }

  const lo = Math.min(low, high);
  const hi = Math.max(low, high);

  // 0 = background, 1 = confirmed edge, 2 = weak candidate
  const edges = new Uint8Array(total);
  const stack = [];

  // Pass 1: classify strong edges (seeded onto stack) vs. weak candidates.
  // Checking val > 0 ensures flat zero images never emit edges even at low=0.
  for (let i = 0; i < total; i++) {
    const val = nms[i];
    if (val > 0 && val >= hi) {
      edges[i] = 1;
      stack.push(i);
    } else if (val > 0 && val >= lo) {
      edges[i] = 2;
    }
  }

  // Pass 2: iteratively promote any weak pixel 8-connected to a strong pixel.
  while (stack.length > 0) {
    const idx = stack.pop();
    const x = idx % width;
    const y = (idx - x) / width;

    const yStart = y > 0 ? y - 1 : 0;
    const yEnd = y < height - 1 ? y + 1 : height - 1;
    const xStart = x > 0 ? x - 1 : 0;
    const xEnd = x < width - 1 ? x + 1 : width - 1;

    for (let ny = yStart; ny <= yEnd; ny++) {
      const rowOffset = ny * width;
      for (let nx = xStart; nx <= xEnd; nx++) {
        if (nx === x && ny === y) {
          continue;
        }
        const nIdx = rowOffset + nx;
        if (edges[nIdx] === 2) {
          edges[nIdx] = 1;
          stack.push(nIdx);
        }
      }
    }
  }

  // Pass 3: drop any remaining isolated weak candidates back to 0.
  for (let i = 0; i < total; i++) {
    if (edges[i] === 2) {
      edges[i] = 0;
    }
  }

  return edges;
}

/**
 * Runs the full Canny-style edge extraction pipeline on an image source and
 * returns the binary edge map contract: { width, height, edges: Uint8Array }.
 *
 * @param {HTMLImageElement | ImageBitmap | HTMLCanvasElement | OffscreenCanvas} img
 * @param {{ lowThreshold?: number, highThreshold?: number, maxDim?: number }} [options]
 * @returns {{ width: number, height: number, edges: Uint8Array }}
 */
export function extractEdgeMap(img, options = {}) {
  const { lowThreshold = 40, highThreshold = 100, maxDim = 360 } = options;
  const { width, height, gray } = imageToGrayscale(img, maxDim);
  const blurred = gaussianBlur3x3(gray, width, height);
  const { mag, angle } = computeSobel(blurred, width, height);
  const nms = nonMaxSuppression(mag, angle, width, height);
  const edges = hysteresisThreshold(
    nms,
    width,
    height,
    lowThreshold,
    highThreshold
  );
  return { width, height, edges };
}
