function isPowerOfTwo(n) {
  return n > 0 && (n & (n - 1)) === 0;
}

/**
 * Iterative in-place Radix-2 Cooley-Tukey FFT on Float64Array buffers.
 * - `inverse = false`: forward unnormalized DFT (exp(-i * 2pi * k * n / N))
 * - `inverse = true`: inverse unnormalized DFT (exp(+i * 2pi * k * n / N))
 *
 * Length `re.length` MUST be a power of 2.
 */
function fftRadix2(re, im, inverse) {
  const N = re.length;
  if (N <= 1) {
    return;
  }

  // Bit-reversal permutation
  let j = 0;
  for (let i = 1; i < N; i++) {
    let bit = N >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tmpRe = re[i];
      re[i] = re[j];
      re[j] = tmpRe;
      const tmpIm = im[i];
      im[i] = im[j];
      im[j] = tmpIm;
    }
  }

  // Butterfly stages
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1;
    const angleStep = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(angleStep);
    const wStepIm = Math.sin(angleStep);

    for (let start = 0; start < N; start += len) {
      let wRe = 1;
      let wIm = 0;

      for (let k = 0; k < half; k++) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + half;

        const oddRe = re[oddIdx];
        const oddIm = im[oddIdx];
        const tRe = wRe * oddRe - wIm * oddIm;
        const tIm = wRe * oddIm + wIm * oddRe;

        re[oddIdx] = re[evenIdx] - tRe;
        im[oddIdx] = im[evenIdx] - tIm;
        re[evenIdx] += tRe;
        im[evenIdx] += tIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
}

/**
 * Computes an in-place Inverse Radix-2 FFT on pre-normalized Fourier bins
 * (`re[bin], im[bin]` where `bin = freq < 0 ? freq + N : freq`).
 * Reconstructs all N points simultaneously in O(N log N).
 *
 * @param {Float64Array} re
 * @param {Float64Array} im
 */
export function computeInverseFFT(re, im) {
  if (!isPowerOfTwo(re.length) || re.length !== im.length) {
    throw new Error(
      "computeInverseFFT: re and im must be equal-length power-of-2 arrays."
    );
  }
  fftRadix2(re, im, true);
}

/**
 * Computes the normalized single-chain complex Discrete Fourier Transform (DFT)
 * for a sequence of 2D path points treated as z_n = x_n + i * y_n.
 *
 * Uses O(N log N) Radix-2 FFT when N is a power of 2, and falls back to the
 * direct O(N^2) sum for arbitrary lengths.
 *
 * Returns coefficients sorted descending by amplitude:
 * Array<{ re: number, im: number, freq: number, amp: number, phase: number }>
 */
export function computeComplexDFT(points) {
  const N = points.length;
  if (N === 0) {
    return [];
  }

  const coefficients = new Array(N);

  if (isPowerOfTwo(N)) {
    const reBuf = new Float64Array(N);
    const imBuf = new Float64Array(N);
    for (let n = 0; n < N; n++) {
      reBuf[n] = points[n].x;
      imBuf[n] = points[n].y;
    }

    fftRadix2(reBuf, imBuf, false);

    const invN = 1 / N;
    for (let k = 0; k < N; k++) {
      const freq = k > N / 2 ? k - N : k;
      const re = reBuf[k] * invN;
      const im = imBuf[k] * invN;
      coefficients[k] = {
        re,
        im,
        freq,
        amp: Math.hypot(re, im),
        phase: Math.atan2(im, re),
      };
    }

    coefficients.sort((a, b) => b.amp - a.amp);
    return coefficients;
  }

  // Direct O(N^2) DFT fallback for non-power-of-2 point counts.
  const TWO_PI = Math.PI * 2;
  for (let k = 0; k < N; k++) {
    const freq = k > N / 2 ? k - N : k;
    let re = 0;
    let im = 0;

    for (let n = 0; n < N; n++) {
      const point = points[n];
      const angle = (TWO_PI * freq * n) / N;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      re += point.x * cosA + point.y * sinA;
      im += point.y * cosA - point.x * sinA;
    }

    re /= N;
    im /= N;

    coefficients[k] = {
      re,
      im,
      freq,
      amp: Math.hypot(re, im),
      phase: Math.atan2(im, re),
    };
  }

  coefficients.sort((a, b) => b.amp - a.amp);
  return coefficients;
}
