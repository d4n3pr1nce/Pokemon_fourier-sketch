# Fourier Line-Art Studio

A zero-backend, zero-framework web application built with HTML, CSS, and vanilla ES Modules (`type="module"`). It extracts **full line drawings** (both outer outlines and interior details) and animates them using a **single unbroken complex Fourier epicycle chain**.

---

## Features

### 1. Upload Image Mode
- **Instant startup preview:** Opens with a bundled logo (`assets/default-logo.png`) actively tracing on arrival.
- **Drag & drop / file picker:** Supports PNG, JPG, and WebP (transparent PNGs are automatically composited onto solid `#FFFFFF` to prevent dark border artifacts).
- **Live Canny controls:** Tune **Canny Low** and **Canny High** thresholds, inspect edge-density guidance, and click **Re-process Edges** to update.
- **Visual overlays:** Toggle **Show Source / Reveal Comparison**, **Show Edge Map**, **Show Epicycles**, and **Hide Pen-Up Jumps**, and scrub **Coefficients (K)** smoothly from `1` to `2048`.
- **Two presets:**
  - *Line Art / Logo / Clean Background* — runs straight through Canny edge extraction.
  - *Photo (Isolate Main Subject First)* — lazy-loaded adapter hook (`window.registerBackgroundRemover`) that composites cutouts onto `#FFFFFF` before Canny.

### 2. Pokémon Guessing Game Mode
- **All 10 National Pokédex regions (`#1–#1025`):** Kanto, Johto, Hoenn, Sinnoh, Unova, Kalos, Alola, Galar, Hisui, and Paldea.
- **Progressive error-reduction ladder:** Starts at `Attempt 1/5 • K = 8` and steps up `K = [8, 20, 45, 100, 220]` with each wrong guess.
- **Strict anti-spoiler isolation:** Neither the Pokémon's name nor its artwork is exposed in the DOM until `revealed`.
- **Cached autocomplete & typo protection:** Fetches PokéAPI's name list once per session; typos and duplicate guesses never burn attempts.
- **Reveal crossfade:** On a win, 5th wrong guess, or **Give Up**, `K` jumps to `2048 / 2048` and the official artwork crossfades pixel-for-pixel behind the Fourier trace, with a **Play Again** button.

### 3. Interactive Drawer Camera
- **Zoom (`0.5×` – `12×`):** Scroll wheel (anchored at cursor), two-finger pinch, or `+` / `−` toolbar buttons.
- **Pan & Reset:** Drag to pan around fine details; double-click the canvas or click **`100%`** to re-center.
- **Follow Tip:** Automatically zooms to `300%` and tracks the glowing drawing tip up close; turning **Follow Tip** off returns cleanly to `100%` center.

---

## Full Line-Art Pipeline

```text
Image (PNG/JPG/WebP or PokéAPI Official Artwork)
  ├─► 1. Preprocessing & Canny Edge Detection (src/edges.js)
  │     Resize (max 360 px) → #FFFFFF composite → Grayscale (Float32Array)
  │     → 3×3 Gaussian blur → Sobel gradients → Non-max suppression (1 px ridges)
  │     → Iterative 8-neighbor hysteresis thresholding
  │
  ├─► 2. Stroke Extraction & Stitching (src/pathBuilder.js)
  │     Explicit-stack 8-neighbor DFS → Prune specks (< 10 px)
  │     → Merge broken endpoints (≤ 3 px) → Greedy NN + 2-opt tour optimization
  │     → Smooth C¹ Hermite pen-up bridges (penDown: false)
  │     → Uniform periodic arc-length resampling (N = 2048, centered at (0, 0))
  │
  ├─► 3. Signed-Frequency Complex FFT (src/dft.js)
  │     Encode zₙ = xₙ + i·yₙ → Iterative O(N log N) Radix-2 Cooley-Tukey FFT
  │     → Signed frequencies (freq = k > N / 2 ? k - N : k) → Sort desc by amp
  │
  └─► 4. Epicycle Renderer (src/canvas.js)
        Inverse Radix-2 FFT curve cache → Tip-to-tail rotating circles
        → Aligned Edge Map & Artwork crossfades → Zoom / Pan / Follow Tip
```

### Understanding Canny Low & High Thresholds
- **High Threshold:** Brightness jumps stronger than this are kept immediately as definite lines.
- **Low Threshold:** Jumps weaker than this are discarded as noise; jumps between **Low** and **High** are kept only if they connect to a definite line above **High**.

---

## Project Structure

```text
├── index.html               # Layout, mode switcher, canvas stage, controls
├── styles.css               # Responsive dark-studio theme & mobile layout
├── README.md                # Project documentation & deployment guide
├── assets/
│   └── default-logo.png     # Default logo auto-loaded on startup
└── src/
    ├── dft.js               # Forward & inverse Radix-2 FFT + direct DFT fallback
    ├── edges.js             # White composite, grayscale, blur, Sobel, NMS, hysteresis
    ├── pathBuilder.js       # Iterative DFS, merging, 2-opt, C¹ Hermite bridges, resampling
    ├── canvas.js            # Epicycle renderer, Inverse FFT cache, zoom/pan/Follow Tip
    ├── game.js              # PokéAPI client (#1–#1025), CORS loader, game state & autocomplete
    ├── upload.js            # File validation, presets, lazy background-remover adapter hook
    └── main.js              # Wires modes, controls, stats, edge warnings, and spinners
```

---

## Run Locally

Serve the root folder over HTTP (required for ES Modules):

```bash
# Python
python -m http.server 8000

# Node (no install)
npx serve .
```

Then open `http://localhost:8000` (or the port shown in your terminal).

### Optional Background-Removal Hook
```js
// Accepts (File | HTMLImageElement) => Promise<Blob | ImageBitmap | HTMLImageElement | HTMLCanvasElement>
window.registerBackgroundRemover(myVerifiedRemoveBackgroundFn);

// Or supply a verified ESM URL exporting `default` or `removeBackground`:
window.registerBackgroundRemover("https://your-verified-host/bg-remove.mjs");
```

---

## Free Deployment

No build step or environment variables are needed — deploy the repository root directly.

### GitHub Pages
1. Push this repository to GitHub.
2. Open **Settings → Pages**.
3. Under **Build and deployment → Source**, select **Deploy from a branch**.
4. Choose `main` and folder **`/ (root)`**, then click **Save**.

### Vercel
1. Import the repository at [vercel.com/new](https://vercel.com/new).
2. Keep **Framework Preset** as **Other** and leave **Build Command** and **Output Directory** empty (or `.`).
3. Click **Deploy**.
