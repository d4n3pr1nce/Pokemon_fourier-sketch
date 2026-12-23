export const UPLOAD_PRESETS = {
  LINE_ART: "line-art",
  PHOTO: "photo",
};

const SUPPORTED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const SUPPORTED_EXTENSIONS = /\.(png|jpe?g|webp)$/i;

/**
 * Checks whether a dropped or picked File is a supported PNG, JPG, or WebP.
 * Falls back to filename extension if a browser omits `file.type`.
 *
 * @param {File | null | undefined} file
 * @returns {boolean}
 */
export function isSupportedImageFile(file) {
  if (!file) {
    return false;
  }
  const mime = String(file.type || "").toLowerCase();
  if (SUPPORTED_MIME_TYPES.has(mime)) {
    return true;
  }
  if (!mime && typeof file.name === "string") {
    return SUPPORTED_EXTENSIONS.test(file.name);
  }
  return false;
}

/**
 * Composites an image source (cutout or transparent PNG) onto a solid #FFFFFF
 * canvas before Canny edge detection so transparent regions never turn black.
 *
 * @param {HTMLImageElement | ImageBitmap | HTMLCanvasElement | OffscreenCanvas} source
 * @returns {HTMLCanvasElement}
 */
export function compositeOntoWhite(source) {
  const width = source?.naturalWidth || source?.width;
  const height = source?.naturalHeight || source?.height;
  if (!width || !height || width <= 0 || height <= 0) {
    throw new Error("compositeOntoWhite: source must have positive dimensions.");
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("compositeOntoWhite: could not acquire 2D canvas context.");
  }

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

function loadImageFromUrl(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error("Could not decode the selected image file."));
    img.src = url;
  });
}

async function normalizeCutoutToSource(cutout) {
  if (!cutout) {
    throw new Error("Background remover returned an empty result.");
  }

  // If the adapter returned a Blob (common for @imgly/background-removal),
  // decode it via a temporary object URL and revoke it right after loading.
  if (typeof Blob !== "undefined" && cutout instanceof Blob) {
    const blobUrl = URL.createObjectURL(cutout);
    try {
      return await loadImageFromUrl(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  return cutout;
}

/**
 * Procedural controller for Upload Image mode:
 * - Validates PNG, JPG, and WebP files
 * - Manages object URL cleanup
 * - Supports two presets:
 *   1. "line-art" -> straight to edges.js Canny
 *   2. "photo" -> lazy adapter hook (no guessed CDN URLs) + #FFFFFF composite
 */
export function createUploadController({
  backgroundRemover = null,
  backgroundRemoverUrl = null,
} = {}) {
  let currentFile = null;
  let currentImage = null;
  let activeObjectUrl = null;
  let preset = UPLOAD_PRESETS.LINE_ART;
  let removerFn = typeof backgroundRemover === "function" ? backgroundRemover : null;
  let removerModuleUrl =
    typeof backgroundRemoverUrl === "string" && backgroundRemoverUrl.trim()
      ? backgroundRemoverUrl.trim()
      : null;
  let cachedCutoutCanvas = null;
  let loadToken = 0;

  function revokeActiveUrl() {
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
    }
  }

  function registerBackgroundRemover(fnOrUrl) {
    cachedCutoutCanvas = null;
    if (typeof fnOrUrl === "function") {
      removerFn = fnOrUrl;
      removerModuleUrl = null;
      return;
    }
    if (typeof fnOrUrl === "string" && fnOrUrl.trim()) {
      removerFn = null;
      removerModuleUrl = fnOrUrl.trim();
      return;
    }
    removerFn = null;
    removerModuleUrl = null;
  }

  function setPreset(nextPreset) {
    preset =
      nextPreset === UPLOAD_PRESETS.PHOTO
        ? UPLOAD_PRESETS.PHOTO
        : UPLOAD_PRESETS.LINE_ART;
    return preset;
  }

  function getState() {
    return {
      hasImage: Boolean(currentImage),
      fileName: currentFile ? currentFile.name : null,
      preset,
      hasBackgroundRemover: Boolean(removerFn || removerModuleUrl),
    };
  }

  async function loadFile(file) {
    if (!isSupportedImageFile(file)) {
      return {
        ok: false,
        reason: "unsupported-type",
        message: "Unsupported file type. Please choose a PNG, JPG, or WebP image.",
      };
    }

    const token = ++loadToken;
    const url = URL.createObjectURL(file);

    try {
      const img = await loadImageFromUrl(url);
      if (token !== loadToken) {
        URL.revokeObjectURL(url);
        return { ok: false, reason: "cancelled" };
      }

      revokeActiveUrl();
      activeObjectUrl = url;
      currentFile = file;
      currentImage = img;
      cachedCutoutCanvas = null;

      return {
        ok: true,
        fileName: file.name,
        image: img,
      };
    } catch (err) {
      URL.revokeObjectURL(url);
      if (token !== loadToken) {
        return { ok: false, reason: "cancelled" };
      }
      return {
        ok: false,
        reason: "decode-error",
        message: err?.message || "Could not load image file.",
      };
    }
  }

  async function resolveBackgroundRemover() {
    if (removerFn) {
      return removerFn;
    }
    if (!removerModuleUrl) {
      return null;
    }

    // Lazy-loaded ONLY when Photo preset is actively run by the user.
    const mod = await import(/* @vite-ignore */ removerModuleUrl);
    const candidate =
      typeof mod?.default === "function"
        ? mod.default
        : typeof mod?.removeBackground === "function"
          ? mod.removeBackground
          : null;

    if (!candidate) {
      throw new Error(
        "Configured background-removal module does not export a default or removeBackground function."
      );
    }

    removerFn = candidate;
    return removerFn;
  }

  /**
   * Returns the image source ready for `extractEdgeMap`:
   * - "line-art": returns the loaded image directly
   * - "photo": lazily isolates the subject via the adapter hook and composites
   *   the cutout onto solid #FFFFFF before Canny. Returns a graceful non-throwing
   *   `no-adapter` result when no verified module is configured.
   */
  async function prepareImageForCanny() {
    if (!currentImage) {
      return {
        ok: false,
        reason: "no-image",
        message: "Drop or choose a PNG, JPG, or WebP image first.",
      };
    }

    if (preset === UPLOAD_PRESETS.LINE_ART) {
      return {
        ok: true,
        source: currentImage,
        presetUsed: UPLOAD_PRESETS.LINE_ART,
      };
    }

    // Reuse cached white-composited cutout when tweaking Canny sliders.
    if (cachedCutoutCanvas) {
      return {
        ok: true,
        source: cachedCutoutCanvas,
        presetUsed: UPLOAD_PRESETS.PHOTO,
      };
    }

    let remover = null;
    try {
      remover = await resolveBackgroundRemover();
    } catch (err) {
      return {
        ok: false,
        reason: "adapter-error",
        message:
          err?.message ||
          "Could not load the configured background-removal module. Switch to Line Art to run directly through Canny.",
      };
    }

    if (!remover) {
      return {
        ok: false,
        reason: "no-adapter",
        message:
          'No background-removal module is configured yet. Switch to "Line Art / Logo / Clean Background" to run directly through Canny, or plug in a verified ESM module via registerBackgroundRemover(fn).',
      };
    }

    try {
      const cutout = await remover(currentFile || currentImage);
      const decodedCutout = await normalizeCutoutToSource(cutout);
      cachedCutoutCanvas = compositeOntoWhite(decodedCutout);
      return {
        ok: true,
        source: cachedCutoutCanvas,
        presetUsed: UPLOAD_PRESETS.PHOTO,
      };
    } catch (err) {
      return {
        ok: false,
        reason: "adapter-error",
        message:
          err?.message ||
          "Background removal failed. Switch to Line Art to run directly through Canny.",
      };
    }
  }

  function getRawImage() {
    return currentImage;
  }

  function destroy() {
    loadToken++;
    revokeActiveUrl();
    currentFile = null;
    currentImage = null;
    cachedCutoutCanvas = null;
  }

  return {
    registerBackgroundRemover,
    setPreset,
    getState,
    getRawImage,
    loadFile,
    prepareImageForCanny,
    destroy,
  };
}
