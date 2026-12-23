import { computeComplexDFT } from "./dft.js";
import { extractEdgeMap } from "./edges.js";
import { buildFourierPath } from "./pathBuilder.js";
import { createEpicycleRenderer } from "./canvas.js";
import {
  POKEMON_REGIONS,
  createPokemonGame,
  fetchPokemonNameList,
  normalizePokemonName,
} from "./game.js";
import { createUploadController } from "./upload.js";

const DEFAULT_N = 2048;
const DEFAULT_MIN_STROKE = 10;
const DEFAULT_MAX_DIM = 360;
const GAME_LOW_THRESHOLD = 30;
const GAME_HIGH_THRESHOLD = 85;
const MIN_EDGE_PIXELS_WARN = 30;
const MAX_EDGE_PIXELS_WARN = 15000;

function waitNextFrame() {
  return new Promise((resolve) => window.requestAnimationFrame(resolve));
}

function init() {
  const canvas = document.getElementById("epicycle-canvas");

  // Mode switcher
  const modeUploadBtn = document.getElementById("mode-upload-btn");
  const modeGameBtn = document.getElementById("mode-game-btn");
  const uploadControls = document.getElementById("upload-controls");
  const gameControls = document.getElementById("game-controls");

  // Upload mode elements
  const dropZone = document.getElementById("drop-zone");
  const fileInput = document.getElementById("image-input");
  const fileLabel = document.getElementById("file-label");
  const presetRadios = Array.from(
    document.querySelectorAll('input[name="upload-preset"]')
  );
  const uploadNotice = document.getElementById("upload-notice");
  const lowSlider = document.getElementById("low-threshold-slider");
  const lowValue = document.getElementById("low-threshold-value");
  const highSlider = document.getElementById("high-threshold-slider");
  const highValue = document.getElementById("high-threshold-value");
  const drawBtn = document.getElementById("draw-btn");
  const showSourceCompareToggle = document.getElementById("show-source-compare");
  const showSourceCompareRow = document.getElementById("show-source-compare-row");

  // Game mode elements
  const regionList = document.getElementById("region-list");
  const selectAllRegionsBtn = document.getElementById("select-all-regions-btn");
  const startGameBtn = document.getElementById("start-game-btn");
  const gameStatusLabel = document.getElementById("game-status-label");
  const guessForm = document.getElementById("guess-form");
  const guessInput = document.getElementById("guess-input");
  const autocompleteList = document.getElementById("autocomplete-list");
  const guessFeedback = document.getElementById("guess-feedback");
  const guessSubmitBtn = document.getElementById("guess-submit-btn");
  const giveUpBtn = document.getElementById("give-up-btn");
  const wrongGuessesList = document.getElementById("wrong-guesses");
  const revealCard = document.getElementById("reveal-card");
  const revealImg = document.getElementById("reveal-img");
  const revealOutcome = document.getElementById("reveal-outcome");
  const revealName = document.getElementById("reveal-name");
  const revealId = document.getElementById("reveal-id");
  const playAgainBtn = document.getElementById("play-again-btn");

  // Shared epicycle controls & stats
  const kSlider = document.getElementById("k-slider");
  const kValue = document.getElementById("k-value");
  const speedSlider = document.getElementById("speed-slider");
  const speedValue = document.getElementById("speed-value");
  const showEpicyclesToggle = document.getElementById("show-epicycles");
  const showEdgeMapToggle = document.getElementById("show-edge-map");
  const showEdgeMapRow = showEdgeMapToggle.closest(".toggle-row");
  const hidePenUpToggle = document.getElementById("hide-pen-up");

  // Zoom / camera controls
  const zoomOutBtn = document.getElementById("zoom-out-btn");
  const zoomResetBtn = document.getElementById("zoom-reset-btn");
  const zoomInBtn = document.getElementById("zoom-in-btn");
  const followTipBtn = document.getElementById("follow-tip-btn");

  const statusBanner = document.getElementById("status-banner");
  const statusSpinner = document.getElementById("status-spinner");
  const statusTitle = document.getElementById("status-title");
  const statusDetail = document.getElementById("status-detail");

  const statStrokes = document.getElementById("stat-strokes");
  const statJump = document.getElementById("stat-jump");
  const statPoints = document.getElementById("stat-points");
  const statDftMs = document.getElementById("stat-dft-ms");
  const statK = document.getElementById("stat-k");

  // Safe DevTools helpers (never exposes hidden Pokémon data while guessing).
  window.computeComplexDFT = computeComplexDFT;
  window.extractEdgeMap = extractEdgeMap;
  window.buildFourierPath = buildFourierPath;

  const game = createPokemonGame();
  const uploader = createUploadController();
  window.getPokemonGameState = () => game.getPublicState();
  window.registerBackgroundRemover = (fnOrUrl) =>
    uploader.registerBackgroundRemover(fnOrUrl);

  function syncZoomUI(viewState) {
    zoomResetBtn.textContent = `${Math.round(viewState.zoom * 100)}%`;
    followTipBtn.classList.toggle("active", viewState.followTip);
    followTipBtn.setAttribute("aria-pressed", String(viewState.followTip));
  }

  const renderer = createEpicycleRenderer(canvas, {
    k: 280,
    speed: parseFloat(speedSlider.value),
    showEpicycles: showEpicyclesToggle.checked,
    showEdgeMap: showEdgeMapToggle.checked,
    hidePenUp: hidePenUpToggle.checked,
    onViewChange: syncZoomUI,
  });

  let mode = "upload"; // "upload" | "game"
  let activeTransform = null;
  let activeTotalN = 0;
  let activeUploadSource = null;
  let currentRoundArtwork = null;
  let activeNameEntries = [];
  let activeValidNameSet = null;
  let activeSuggestions = [];
  let activeSuggestionIdx = -1;

  speedValue.textContent = `${parseFloat(speedSlider.value).toFixed(1)}×`;

  // Populate region checkboxes from POKEMON_REGIONS (Kanto checked by default).
  const regionCheckboxes = [];
  Object.entries(POKEMON_REGIONS).forEach(([key, info]) => {
    const label = document.createElement("label");
    label.className = "region-chip";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = key;
    checkbox.checked = key === "kanto";
    const text = document.createElement("span");
    text.textContent = info.label.replace(/ \(.*\)$/, "");
    label.append(checkbox, text);
    regionList.appendChild(label);
    regionCheckboxes.push(checkbox);
  });

  function getSelectedRegions() {
    return regionCheckboxes
      .filter((cb) => cb.checked)
      .map((cb) => cb.value);
  }

  function setButtonLoading(btn, isLoading, loadingLabel, idleLabel) {
    const spinner = btn.querySelector(".btn-spinner");
    const label = btn.querySelector(".btn-label");
    btn.setAttribute("aria-busy", String(isLoading));
    if (spinner) {
      spinner.classList.toggle("hidden", !isLoading);
    }
    if (label && loadingLabel && idleLabel) {
      label.textContent = isLoading ? loadingLabel : idleLabel;
    }
  }

  function showStatus(title, detail, isWarning = false, isLoading = false) {
    statusTitle.textContent = title;
    statusDetail.textContent = detail;
    statusBanner.classList.remove("hidden");
    statusBanner.classList.toggle("warning", isWarning);
    statusSpinner.classList.toggle("hidden", !isLoading);
  }

  function hideStatus() {
    statusBanner.classList.add("hidden");
    statusBanner.classList.remove("warning");
    statusSpinner.classList.add("hidden");
  }

  function setSourceCompareEnabled(enabled) {
    showSourceCompareToggle.disabled = !enabled;
    showSourceCompareRow?.classList.toggle("disabled", !enabled);
    if (!enabled) {
      showSourceCompareToggle.checked = false;
      renderer.setRevealArtwork(null);
    }
  }

  function getEdgeDensityWarning(edgeCount) {
    if (edgeCount === 0) {
      return "No edges found in this image — it looks blank or too low-contrast. Try lowering thresholds or loading a clearer image.";
    }
    if (edgeCount < MIN_EDGE_PIXELS_WARN) {
      return `Only ${edgeCount} edge pixels found — try lowering thresholds to pick up more detail.`;
    }
    if (edgeCount > MAX_EDGE_PIXELS_WARN) {
      return `Very dense edge map (${edgeCount.toLocaleString()} edge pixels) — try raising thresholds or using a cleaner image.`;
    }
    return null;
  }

  function updateStats({ strokeCount, jumpRatio, pointCount, dftMs, activeK }) {
    statStrokes.textContent = strokeCount === null ? "—" : String(strokeCount);
    statJump.textContent =
      jumpRatio === null ? "—" : `${(jumpRatio * 100).toFixed(1)}%`;
    statPoints.textContent = pointCount === null ? "—" : String(pointCount);
    statDftMs.textContent = dftMs === null ? "—" : `${dftMs.toFixed(1)} ms`;
    statK.textContent =
      pointCount && pointCount > 0 ? `${activeK} / ${pointCount}` : "0 / 0";
  }

  function resetFourierOutput() {
    renderer.stop();
    renderer.setRevealArtwork(null);
    renderer.setData([], []);
    renderer.setEdgeMap(null, null);
    activeTotalN = 0;
    activeTransform = null;
    kSlider.disabled = true;
    kValue.textContent = "0 / 0";
  }

  function clearRevealCard() {
    // Explicitly strip src, alt, and text so no hidden Pokémon leaks in the DOM.
    revealCard.classList.add("hidden");
    revealImg.removeAttribute("src");
    revealImg.removeAttribute("alt");
    revealOutcome.textContent = "";
    revealName.textContent = "";
    revealId.textContent = "";
    renderer.setRevealArtwork(null);
  }

  function showGuessFeedback(message) {
    guessFeedback.textContent = message;
    guessFeedback.classList.remove("hidden");
  }

  function clearGuessFeedback() {
    guessFeedback.textContent = "";
    guessFeedback.classList.add("hidden");
  }

  function closeAutocomplete() {
    activeSuggestions = [];
    activeSuggestionIdx = -1;
    autocompleteList.innerHTML = "";
    autocompleteList.classList.add("hidden");
    guessInput.setAttribute("aria-expanded", "false");
  }

  function selectSuggestion(entry) {
    guessInput.value = entry.displayName;
    closeAutocomplete();
    clearGuessFeedback();
    guessInput.focus();
  }

  function renderAutocomplete() {
    const query = normalizePokemonName(guessInput.value);
    if (
      !query ||
      activeNameEntries.length === 0 ||
      game.getPublicState().phase !== "guessing"
    ) {
      closeAutocomplete();
      return;
    }

    const prefixMatches = [];
    const substringMatches = [];
    for (let i = 0; i < activeNameEntries.length; i++) {
      const entry = activeNameEntries[i];
      if (entry.normalized.startsWith(query)) {
        prefixMatches.push(entry);
      } else if (entry.normalized.includes(query)) {
        substringMatches.push(entry);
      }
    }

    activeSuggestions = prefixMatches.concat(substringMatches).slice(0, 8);
    if (activeSuggestions.length === 0) {
      closeAutocomplete();
      return;
    }

    activeSuggestionIdx = 0;
    autocompleteList.innerHTML = "";
    for (let i = 0; i < activeSuggestions.length; i++) {
      const entry = activeSuggestions[i];
      const li = document.createElement("li");
      li.className = "autocomplete-item" + (i === 0 ? " active" : "");
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(i === 0));

      const nameSpan = document.createElement("span");
      nameSpan.textContent = entry.displayName;
      const idSpan = document.createElement("span");
      idSpan.className = "autocomplete-id";
      idSpan.textContent = `#${entry.id}`;
      li.append(nameSpan, idSpan);

      // Use mousedown so selection happens before input blur closes the list.
      li.addEventListener("mousedown", (evt) => {
        evt.preventDefault();
        selectSuggestion(entry);
      });
      autocompleteList.appendChild(li);
    }

    autocompleteList.classList.remove("hidden");
    guessInput.setAttribute("aria-expanded", "true");
  }

  function highlightSuggestion(nextIdx) {
    if (activeSuggestions.length === 0) {
      return;
    }
    activeSuggestionIdx =
      (nextIdx + activeSuggestions.length) % activeSuggestions.length;
    const items = autocompleteList.children;
    for (let i = 0; i < items.length; i++) {
      const isActive = i === activeSuggestionIdx;
      items[i].classList.toggle("active", isActive);
      items[i].setAttribute("aria-selected", String(isActive));
    }
    items[activeSuggestionIdx]?.scrollIntoView({ block: "nearest" });
  }

  function setAntiCheatLocks(locked) {
    showEdgeMapToggle.disabled = locked;
    showEdgeMapRow?.classList.toggle("disabled", locked);
    if (locked) {
      showEdgeMapToggle.checked = false;
      renderer.setOptions({ showEdgeMap: false });
      kSlider.disabled = true;
    } else if (activeTotalN > 0) {
      kSlider.disabled = false;
    }
  }

  function renderGameUI(state) {
    gameStatusLabel.classList.remove("won", "lost");

    wrongGuessesList.innerHTML = "";
    for (let i = 0; i < state.guesses.length; i++) {
      const li = document.createElement("li");
      li.textContent = state.guesses[i];
      wrongGuessesList.appendChild(li);
    }

    if (state.phase === "idle") {
      clearRevealCard();
      closeAutocomplete();
      clearGuessFeedback();
      setAntiCheatLocks(false);
      startGameBtn.disabled = false;
      guessInput.disabled = true;
      guessSubmitBtn.disabled = true;
      giveUpBtn.disabled = true;
      gameStatusLabel.textContent = state.error
        ? "Failed to load — try again"
        : "Press New Pokémon to start";
      return;
    }

    if (state.phase === "loading") {
      clearRevealCard();
      closeAutocomplete();
      clearGuessFeedback();
      setAntiCheatLocks(true);
      startGameBtn.disabled = true;
      guessInput.disabled = true;
      guessSubmitBtn.disabled = true;
      giveUpBtn.disabled = true;
      gameStatusLabel.textContent = "Fetching Pokémon...";
      return;
    }

    if (state.phase === "guessing") {
      clearRevealCard();
      setAntiCheatLocks(true);
      startGameBtn.disabled = false;
      guessInput.disabled = false;
      guessSubmitBtn.disabled = false;
      giveUpBtn.disabled = false;
      gameStatusLabel.textContent = `Attempt ${state.attempt}/${state.maxAttempts} • K = ${state.k}`;
      return;
    }

    // phase === "revealed": bump K to max, crossfade official artwork, show Play Again.
    closeAutocomplete();
    clearGuessFeedback();
    setAntiCheatLocks(false);
    startGameBtn.disabled = false;
    guessInput.disabled = true;
    guessSubmitBtn.disabled = true;
    giveUpBtn.disabled = true;

    if (activeTotalN > 0) {
      applyGameK(activeTotalN);
    }
    if (currentRoundArtwork) {
      renderer.setRevealArtwork(currentRoundArtwork, 0.85);
    }

    if (state.won) {
      gameStatusLabel.classList.add("won");
      gameStatusLabel.textContent = `Correct in ${state.attempt}/${state.maxAttempts}!`;
      revealOutcome.textContent = "You got it!";
    } else if (state.guesses.length >= state.maxAttempts) {
      gameStatusLabel.classList.add("lost");
      gameStatusLabel.textContent = "Out of attempts!";
      revealOutcome.textContent = "Out of attempts!";
    } else {
      gameStatusLabel.classList.add("lost");
      gameStatusLabel.textContent = `Revealed • K = ${activeTotalN}`;
      revealOutcome.textContent = "Answer";
    }

    if (state.pokemon) {
      revealImg.src = state.pokemon.artworkUrl;
      revealImg.alt = state.pokemon.displayName;
      revealName.textContent = state.pokemon.displayName;
      revealId.textContent = `#${String(state.pokemon.id).padStart(4, "0")}`;
      revealCard.classList.remove("hidden");
    }
  }

  function runSharedPipeline(img, { lowThreshold, highThreshold, initialK }) {
    const edgeMap = extractEdgeMap(img, {
      lowThreshold,
      highThreshold,
      maxDim: DEFAULT_MAX_DIM,
    });

    const { points, strokeCount, jumpRatio, transform } = buildFourierPath(
      edgeMap,
      {
        minStrokeLength: DEFAULT_MIN_STROKE,
        targetCount: DEFAULT_N,
        targetRadius: 180,
      }
    );

    if (points.length === 0 || strokeCount === 0) {
      return { ok: false, edgeMap };
    }

    const dftStart = performance.now();
    const coeffs = computeComplexDFT(points);
    const dftMs = performance.now() - dftStart;

    activeTotalN = coeffs.length;
    activeTransform = transform;
    const activeK = Math.max(1, Math.min(initialK, activeTotalN));

    kSlider.min = "1";
    kSlider.max = String(activeTotalN);
    kSlider.value = String(activeK);
    kValue.textContent = `${activeK} / ${activeTotalN}`;

    renderer.setEdgeMap(edgeMap, transform);
    renderer.setOptions({ k: activeK });
    renderer.setData(points, coeffs);
    renderer.start();

    updateStats({
      strokeCount,
      jumpRatio,
      pointCount: activeTotalN,
      dftMs,
      activeK,
    });

    return { ok: true, edgeMap, activeK };
  }

  // ---- Mode switching ----
  function setMode(nextMode) {
    if (nextMode === mode) {
      return;
    }
    mode = nextMode;
    const isGame = mode === "game";

    modeUploadBtn.classList.toggle("active", !isGame);
    modeUploadBtn.setAttribute("aria-pressed", String(!isGame));
    modeGameBtn.classList.toggle("active", isGame);
    modeGameBtn.setAttribute("aria-pressed", String(isGame));

    uploadControls.classList.toggle("hidden", isGame);
    gameControls.classList.toggle("hidden", !isGame);

    clearRevealCard();
    setSourceCompareEnabled(false);
    resetFourierOutput();
    setButtonLoading(drawBtn, false, "Processing...", "Re-process Edges");
    setButtonLoading(startGameBtn, false, "Loading...", "New Pokémon");
    updateStats({
      strokeCount: null,
      jumpRatio: null,
      pointCount: null,
      dftMs: null,
      activeK: 0,
    });

    if (isGame) {
      // Default Hide Pen-Up Jumps to ON in game mode (still toggleable).
      hidePenUpToggle.checked = true;
      renderer.setOptions({ hidePenUp: true, showEdgeMap: false });
      showEdgeMapToggle.checked = false;
      const idleState = game.resetToIdle();
      renderGameUI(idleState);
      showStatus(
        "Ready to play!",
        "Pick one or more regions and click New Pokémon. Each wrong guess increases K to sharpen the drawing."
      );
    } else {
      game.resetToIdle();
      setAntiCheatLocks(false);
      if (uploader.getState().hasImage) {
        previewUploadEdges();
      } else {
        showStatus(
          "Drop a PNG, JPG, or WebP to begin",
          "Pick a preset, tune Canny Low/High thresholds, then click Re-process Edges."
        );
      }
    }
  }

  // ---- Upload mode helpers ----
  function showUploadNotice(message) {
    uploadNotice.textContent = message;
    uploadNotice.classList.remove("hidden");
  }

  function clearUploadNotice() {
    uploadNotice.textContent = "";
    uploadNotice.classList.add("hidden");
  }

  function countEdgePixels(edgeMap) {
    let count = 0;
    for (let i = 0; i < edgeMap.edges.length; i++) {
      if (edgeMap.edges[i] === 1) {
        count++;
      }
    }
    return count;
  }

  function previewUploadEdges() {
    const lowThreshold = Number(lowSlider.value);
    const highThreshold = Number(highSlider.value);
    lowValue.textContent = String(lowThreshold);
    highValue.textContent = String(highThreshold);

    const rawImg = uploader.getRawImage();
    if (!rawImg || mode !== "upload") {
      return;
    }

    const edgeMap = extractEdgeMap(rawImg, {
      lowThreshold,
      highThreshold,
      maxDim: DEFAULT_MAX_DIM,
    });

    if (activeTotalN === 0) {
      showEdgeMapToggle.checked = true;
      renderer.setOptions({ showEdgeMap: true });
      renderer.setEdgeMap(edgeMap, null);

      const edgeCount = countEdgePixels(edgeMap);
      const densityWarn = getEdgeDensityWarning(edgeCount);

      if (edgeCount === 0) {
        showUploadNotice(densityWarn);
        showStatus("No edges detected yet", densityWarn, true);
      } else if (densityWarn) {
        showUploadNotice(densityWarn);
        hideStatus();
      } else {
        clearUploadNotice();
        hideStatus();
      }
    } else {
      const edgeCount = countEdgePixels(edgeMap);
      const densityWarn = getEdgeDensityWarning(edgeCount);
      if (densityWarn) {
        showUploadNotice(densityWarn);
      } else {
        clearUploadNotice();
      }
      renderer.setEdgeMap(edgeMap, activeTransform);
    }
  }

  async function runUploadPipeline() {
    if (!uploader.getState().hasImage) {
      return;
    }

    clearUploadNotice();
    drawBtn.disabled = true;
    setButtonLoading(drawBtn, true, "Processing...", "Re-process Edges");

    const uploadState = uploader.getState();
    const isPhoto = uploadState.preset === "photo";
    if (isPhoto && uploadState.hasBackgroundRemover) {
      showStatus(
        "Isolating main subject...",
        "Running background-removal adapter before Canny edge extraction.",
        false,
        true
      );
    } else {
      showStatus(
        "Processing edges & FFT...",
        "Running Canny detection, stroke stitching, and Radix-2 FFT.",
        false,
        true
      );
    }

    // Yield one frame so the loading spinner visibly paints before sync work.
    await waitNextFrame();

    const prepared = await uploader.prepareImageForCanny();
    setButtonLoading(drawBtn, false, "Processing...", "Re-process Edges");
    drawBtn.disabled = !uploader.getState().hasImage;

    if (!prepared.ok) {
      showUploadNotice(prepared.message);
      if (activeTotalN === 0) {
        showStatus(
          prepared.reason === "no-adapter"
            ? "Background remover not configured"
            : "Could not isolate subject",
          prepared.message,
          true
        );
      } else {
        hideStatus();
      }
      return;
    }

    const result = runSharedPipeline(prepared.source, {
      lowThreshold: Number(lowSlider.value),
      highThreshold: Number(highSlider.value),
      initialK: 450,
    });

    const edgeCount = countEdgePixels(result.edgeMap);
    const densityWarn = getEdgeDensityWarning(edgeCount);

    if (!result.ok) {
      activeUploadSource = null;
      setSourceCompareEnabled(false);
      resetFourierOutput();
      renderer.setEdgeMap(result.edgeMap, null);
      updateStats({
        strokeCount: 0,
        jumpRatio: 0,
        pointCount: 0,
        dftMs: 0,
        activeK: 0,
      });
      const msg = densityWarn || "No edges found in this image. Try lowering thresholds.";
      showUploadNotice(msg);
      showStatus("No edges found in this image", msg, true);
      return;
    }

    activeUploadSource = prepared.source;
    setSourceCompareEnabled(true);
    if (showSourceCompareToggle.checked) {
      renderer.setRevealArtwork(activeUploadSource, 0.72);
    }

    if (densityWarn) {
      showUploadNotice(densityWarn);
    } else {
      clearUploadNotice();
    }

    kSlider.disabled = false;
    hideStatus();
  }

  async function loadImageFile(file) {
    if (!file) {
      return;
    }
    clearUploadNotice();
    activeUploadSource = null;
    setSourceCompareEnabled(false);
    const res = await uploader.loadFile(file);
    if (!res.ok) {
      if (res.reason === "cancelled") {
        return;
      }
      showUploadNotice(res.message);
      if (!uploader.getState().hasImage) {
        drawBtn.disabled = true;
        resetFourierOutput();
        showStatus("Unsupported or invalid image", res.message, true);
      }
      return;
    }

    fileLabel.textContent = res.fileName;
    drawBtn.disabled = false;
    resetFourierOutput();
    updateStats({
      strokeCount: null,
      jumpRatio: null,
      pointCount: null,
      dftMs: null,
      activeK: 0,
    });
    previewUploadEdges();
  }

  // ---- Pokémon game handlers ----
  async function handleStartGame() {
    const selectedRegions = getSelectedRegions();
    currentRoundArtwork = null;
    closeAutocomplete();
    clearGuessFeedback();

    hidePenUpToggle.checked = true;
    showEdgeMapToggle.checked = false;
    renderer.setOptions({ hidePenUp: true, showEdgeMap: false });

    resetFourierOutput();
    clearRevealCard();
    setAntiCheatLocks(true);
    updateStats({
      strokeCount: null,
      jumpRatio: null,
      pointCount: null,
      dftMs: null,
      activeK: 0,
    });
    startGameBtn.disabled = true;
    setButtonLoading(startGameBtn, true, "Loading...", "New Pokémon");
    guessInput.value = "";
    guessInput.disabled = true;
    guessSubmitBtn.disabled = true;
    giveUpBtn.disabled = true;
    wrongGuessesList.innerHTML = "";
    gameStatusLabel.classList.remove("won", "lost");
    gameStatusLabel.textContent = "Fetching Pokémon...";
    showStatus(
      "Drawing mystery Pokémon...",
      "Fetching official artwork and computing Fourier epicycles.",
      false,
      true
    );

    // Fetch cached name list alongside the random Pokémon round.
    const [roundResult, namesResult] = await Promise.all([
      game.startRound(selectedRegions),
      fetchPokemonNameList(selectedRegions).catch(() => null),
    ]);

    setButtonLoading(startGameBtn, false, "Loading...", "New Pokémon");

    const { cancelled, image, state } = roundResult;
    if (cancelled || mode !== "game") {
      return;
    }

    if (Array.isArray(namesResult) && namesResult.length > 0) {
      activeNameEntries = namesResult;
      activeValidNameSet = new Set(namesResult.map((e) => e.normalized));
    } else {
      activeNameEntries = [];
      activeValidNameSet = null;
    }

    if (!image || state.phase !== "guessing") {
      renderGameUI(state);
      showStatus(
        "Could not start round",
        state.error || "Please try clicking New Pokémon again.",
        true
      );
      return;
    }

    const result = runSharedPipeline(image, {
      lowThreshold: GAME_LOW_THRESHOLD,
      highThreshold: GAME_HIGH_THRESHOLD,
      initialK: state.k,
    });

    if (!result.ok) {
      const idleState = game.resetToIdle(
        "Extracted 0 edges for that artwork. Try again."
      );
      renderGameUI(idleState);
      showStatus("Could not trace artwork", idleState.error, true);
      return;
    }

    // Keep artwork reference strictly in JS memory for reveal crossfade (never DOM).
    currentRoundArtwork = image;
    hideStatus();
    renderGameUI(state);
    guessInput.focus();
  }

  function applyGameK(k) {
    if (activeTotalN === 0) {
      return;
    }
    const clampedK = Math.max(1, Math.min(k, activeTotalN));
    kSlider.value = String(clampedK);
    kValue.textContent = `${clampedK} / ${activeTotalN}`;
    statK.textContent = `${clampedK} / ${activeTotalN}`;
    renderer.setOptions({ k: clampedK });
  }

  function handleGuessSubmit(evt) {
    evt.preventDefault();
    const { status, state } = game.submitGuess(guessInput.value, {
      validNormalizedNames: activeValidNameSet,
    });

    if (status === "empty" || status === "ignored") {
      return;
    }

    if (status === "invalid") {
      showGuessFeedback(
        "Pick a valid Pokémon from the list — no attempt used."
      );
      guessInput.focus();
      return;
    }

    if (status === "duplicate") {
      showGuessFeedback("You already guessed that one — no attempt used.");
      guessInput.value = "";
      closeAutocomplete();
      guessInput.focus();
      return;
    }

    clearGuessFeedback();
    closeAutocomplete();
    guessInput.value = "";

    if (state.phase === "guessing") {
      applyGameK(state.k);
    }
    renderGameUI(state);

    if (state.phase === "guessing") {
      guessInput.focus();
    }
  }

  function handleGiveUp() {
    const state = game.giveUp();
    renderGameUI(state);
  }

  // ---- Wire DOM listeners ----
  modeUploadBtn.addEventListener("click", () => setMode("upload"));
  modeGameBtn.addEventListener("click", () => setMode("game"));

  fileInput.addEventListener("change", () => {
    loadImageFile(fileInput.files && fileInput.files[0]);
  });

  ["dragenter", "dragover"].forEach((evtName) => {
    dropZone.addEventListener(evtName, (evt) => {
      evt.preventDefault();
      dropZone.classList.add("drag-over");
    });
  });

  ["dragleave", "drop"].forEach((evtName) => {
    dropZone.addEventListener(evtName, (evt) => {
      evt.preventDefault();
      dropZone.classList.remove("drag-over");
    });
  });

  dropZone.addEventListener("drop", (evt) => {
    const file = evt.dataTransfer?.files?.[0];
    if (file) {
      loadImageFile(file);
    }
  });

  lowSlider.addEventListener("input", previewUploadEdges);
  highSlider.addEventListener("input", previewUploadEdges);
  drawBtn.addEventListener("click", runUploadPipeline);

  presetRadios.forEach((radio) => {
    radio.addEventListener("change", () => {
      if (!radio.checked) {
        return;
      }
      uploader.setPreset(radio.value);
      clearUploadNotice();
    });
  });

  selectAllRegionsBtn.addEventListener("click", () => {
    const allChecked = regionCheckboxes.every((cb) => cb.checked);
    regionCheckboxes.forEach((cb) => {
      cb.checked = !allChecked;
    });
    selectAllRegionsBtn.textContent = allChecked ? "All" : "None";
  });

  startGameBtn.addEventListener("click", handleStartGame);
  playAgainBtn.addEventListener("click", handleStartGame);
  guessForm.addEventListener("submit", handleGuessSubmit);
  giveUpBtn.addEventListener("click", handleGiveUp);

  guessInput.addEventListener("input", () => {
    clearGuessFeedback();
    renderAutocomplete();
  });

  guessInput.addEventListener("keydown", (evt) => {
    if (autocompleteList.classList.contains("hidden")) {
      return;
    }
    if (evt.key === "ArrowDown") {
      evt.preventDefault();
      highlightSuggestion(activeSuggestionIdx + 1);
    } else if (evt.key === "ArrowUp") {
      evt.preventDefault();
      highlightSuggestion(activeSuggestionIdx - 1);
    } else if (evt.key === "Escape") {
      closeAutocomplete();
    } else if (
      evt.key === "Enter" &&
      activeSuggestionIdx >= 0 &&
      activeSuggestions[activeSuggestionIdx]
    ) {
      const entry = activeSuggestions[activeSuggestionIdx];
      const typed = normalizePokemonName(guessInput.value);
      if (typed !== entry.normalized) {
        evt.preventDefault();
        selectSuggestion(entry);
      }
    }
  });

  guessInput.addEventListener("blur", (evt) => {
    // Keep the list open while clicking buttons inside the guess form so
    // the Guess button does not shift upward before mouseup completes.
    if (evt.relatedTarget && guessForm.contains(evt.relatedTarget)) {
      return;
    }
    closeAutocomplete();
  });

  kSlider.addEventListener("input", () => {
    if (activeTotalN === 0) {
      return;
    }
    const k = Number(kSlider.value);
    kValue.textContent = `${k} / ${activeTotalN}`;
    statK.textContent = `${k} / ${activeTotalN}`;
    renderer.setOptions({ k });
  });

  speedSlider.addEventListener("input", () => {
    const speed = parseFloat(speedSlider.value);
    speedValue.textContent = `${speed.toFixed(1)}×`;
    renderer.setOptions({ speed });
  });

  showEpicyclesToggle.addEventListener("change", () => {
    renderer.setOptions({ showEpicycles: showEpicyclesToggle.checked });
  });

  showEdgeMapToggle.addEventListener("change", () => {
    if (showEdgeMapToggle.disabled) {
      return;
    }
    renderer.setOptions({ showEdgeMap: showEdgeMapToggle.checked });
  });

  hidePenUpToggle.addEventListener("change", () => {
    renderer.setOptions({ hidePenUp: hidePenUpToggle.checked });
  });

  showSourceCompareToggle.addEventListener("change", () => {
    if (showSourceCompareToggle.disabled || !activeUploadSource) {
      renderer.setRevealArtwork(null);
      return;
    }
    renderer.setRevealArtwork(
      showSourceCompareToggle.checked ? activeUploadSource : null,
      0.72
    );
  });

  zoomOutBtn.addEventListener("click", () => {
    renderer.setZoom(renderer.getViewState().zoom / 1.35);
  });

  zoomInBtn.addEventListener("click", () => {
    renderer.setZoom(renderer.getViewState().zoom * 1.35);
  });

  zoomResetBtn.addEventListener("click", () => {
    renderer.resetView();
  });

  followTipBtn.addEventListener("click", () => {
    renderer.setFollowTip(!renderer.getViewState().followTip);
  });

  renderer.setData([], []);

  // Auto-load the bundled default logo so the canvas animates immediately on arrival.
  async function loadDefaultLogo() {
    try {
      const response = await fetch("./assets/default-logo.png");
      if (!response.ok) {
        return;
      }
      const blob = await response.blob();
      if (mode !== "upload" || uploader.getState().hasImage) {
        return;
      }
      const file = new File([blob], "default-logo.png", { type: "image/png" });
      await loadImageFile(file);
      if (mode !== "upload" || !uploader.getState().hasImage) {
        return;
      }
      // Show pure Fourier epicycles on first load (user can toggle Edge Map ON anytime).
      showEdgeMapToggle.checked = false;
      renderer.setOptions({ showEdgeMap: false });
      await runUploadPipeline();
    } catch {
      // Fail gracefully back to the empty upload prompt if unavailable.
    }
  }

  loadDefaultLogo();
}

init();
