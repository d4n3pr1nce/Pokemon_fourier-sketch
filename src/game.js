const POKEAPI_BASE = "https://pokeapi.co/api/v2";

/**
 * Complete National Pokédex region/generation ID ranges (#1–#1025).
 * Hisui is listed separately from Galar so players can toggle it independently.
 */
export const POKEMON_REGIONS = {
  kanto: { label: "Kanto (Gen I)", min: 1, max: 151 },
  johto: { label: "Johto (Gen II)", min: 152, max: 251 },
  hoenn: { label: "Hoenn (Gen III)", min: 252, max: 386 },
  sinnoh: { label: "Sinnoh (Gen IV)", min: 387, max: 493 },
  unova: { label: "Unova (Gen V)", min: 494, max: 649 },
  kalos: { label: "Kalos (Gen VI)", min: 650, max: 721 },
  alola: { label: "Alola (Gen VII)", min: 722, max: 809 },
  galar: { label: "Galar (Gen VIII)", min: 810, max: 898 },
  hisui: { label: "Hisui (Gen VIII)", min: 899, max: 905 },
  paldea: { label: "Paldea (Gen IX)", min: 906, max: 1025 },
};

let cachedNameListPromise = null;

function resolveRegionKeys(selectedRegions) {
  const keys =
    Array.isArray(selectedRegions) && selectedRegions.length > 0
      ? selectedRegions
      : Object.keys(POKEMON_REGIONS);

  const uniqueKeys = new Set();
  for (let i = 0; i < keys.length; i++) {
    const key = String(keys[i]).trim().toLowerCase();
    if (key in POKEMON_REGIONS) {
      uniqueKeys.add(key);
    }
  }

  if (uniqueKeys.size === 0) {
    const valid = Object.keys(POKEMON_REGIONS).join(", ");
    throw new Error(
      `No valid Pokémon regions selected. Valid keys: ${valid}.`
    );
  }

  return Array.from(uniqueKeys);
}

/**
 * Picks a count-weighted uniform random National Dex ID across the selected
 * region keys so smaller regions (like Hisui) are not over-sampled.
 */
function pickRandomPokemonId(selectedRegions) {
  const regionKeys = resolveRegionKeys(selectedRegions);
  const ranges = regionKeys.map((key) => POKEMON_REGIONS[key]);
  let totalCount = 0;
  for (let i = 0; i < ranges.length; i++) {
    totalCount += ranges[i].max - ranges[i].min + 1;
  }

  let roll = Math.floor(Math.random() * totalCount);
  for (let i = 0; i < ranges.length; i++) {
    const rangeSize = ranges[i].max - ranges[i].min + 1;
    if (roll < rangeSize) {
      return ranges[i].min + roll;
    }
    roll -= rangeSize;
  }

  return ranges[0].min;
}

/**
 * Fetches and caches the full canonical #1–#1025 Pokémon name list once per
 * session, then filters it in memory to the selected region ID ranges.
 *
 * @param {string[]} [selectedRegions]
 * @returns {Promise<Array<{ id: number, name: string, displayName: string, normalized: string }>>}
 */
export async function fetchPokemonNameList(selectedRegions, fetchFn = fetch) {
  const regionKeys = resolveRegionKeys(selectedRegions);
  const ranges = regionKeys.map((key) => POKEMON_REGIONS[key]);

  if (!cachedNameListPromise) {
    cachedNameListPromise = (async () => {
      const response = await fetchFn(`${POKEAPI_BASE}/pokemon?limit=1025`);
      if (!response.ok) {
        throw new Error(
          `Failed to load Pokémon name list (HTTP ${response.status}).`
        );
      }
      const data = await response.json();
      const results = Array.isArray(data?.results) ? data.results : [];
      const entries = [];

      for (let i = 0; i < results.length; i++) {
        const item = results[i];
        const match = String(item?.url ?? "").match(/\/pokemon\/(\d+)\/?$/);
        if (!match) {
          continue;
        }
        const id = Number(match[1]);
        if (id < 1 || id > 1025) {
          continue;
        }
        const name = String(item.name);
        entries.push({
          id,
          name,
          displayName: formatPokemonName(name),
          normalized: normalizePokemonName(name),
        });
      }

      return entries;
    })().catch((err) => {
      // Clear failed cache promise so a later round can retry cleanly.
      cachedNameListPromise = null;
      throw err;
    });
  }

  const allEntries = await cachedNameListPromise;
  return allEntries.filter((entry) =>
    ranges.some((range) => entry.id >= range.min && entry.id <= range.max)
  );
}

/**
 * Fetches a single Pokémon by ID from PokéAPI and returns its official artwork.
 *
 * @param {number} id
 * @returns {Promise<{ id: number, name: string, artworkUrl: string }>}
 */
export async function fetchPokemonById(id) {
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`fetchPokemonById: invalid Pokémon ID "${id}".`);
  }

  const response = await fetch(`${POKEAPI_BASE}/pokemon/${id}`);
  if (!response.ok) {
    throw new Error(
      `PokéAPI request failed for ID ${id} (HTTP ${response.status}).`
    );
  }

  const data = await response.json();
  const artworkUrl =
    data?.sprites?.other?.["official-artwork"]?.front_default;

  if (!artworkUrl) {
    throw new Error(
      `Official artwork is unavailable for Pokémon #${id} (${data?.name || "unknown"}).`
    );
  }

  return {
    id: data.id,
    name: data.name,
    artworkUrl,
  };
}

/**
 * Fetches a random Pokémon from the selected region/generation keys.
 * Defaults to all regions (#1–#1025) when `selectedRegions` is omitted or empty.
 *
 * @param {string[]} [selectedRegions]
 * @returns {Promise<{ id: number, name: string, artworkUrl: string }>}
 */
export async function fetchRandomPokemon(selectedRegions) {
  const id = pickRandomPokemonId(selectedRegions);
  return fetchPokemonById(id);
}

/**
 * Loads an image with CORS enabled (`crossOrigin = "anonymous"`) so canvas
 * pixel reads inside `extractEdgeMap` never throw a tainted-canvas error.
 *
 * @param {string} url
 * @returns {Promise<HTMLImageElement>}
 */
export function loadCrossOriginImage(url) {
  return new Promise((resolve, reject) => {
    if (!url || typeof url !== "string") {
      reject(new Error("loadCrossOriginImage: valid image URL is required."));
      return;
    }

    const img = new Image();
    // MUST be set BEFORE assigning `src` so the browser requests CORS headers
    // and allows getImageData() without tainting the canvas.
    img.crossOrigin = "anonymous";

    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error(`Failed to load CORS image: ${url}`));

    img.src = url;
  });
}

/**
 * 5-attempt error-reduction ladder. Each wrong guess reveals higher-frequency
 * Fourier terms so the drawing sharpens progressively.
 */
export const ATTEMPT_K_LADDER = [8, 20, 45, 100, 220];

/**
 * Normalizes user guesses and PokéAPI names for forgiving comparison
 * (ignores case, diacritics, spaces, hyphens, periods, and apostrophes).
 */
export function normalizePokemonName(name) {
  return String(name ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Formats a PokéAPI slug (e.g. "mr-mime") into a display label ("Mr Mime").
 */
export function formatPokemonName(slug) {
  return String(slug ?? "")
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Creates the procedural Pokémon guessing game state machine:
 * idle -> loading -> guessing -> revealed
 *
 * Anti-spoiler guarantee: `getPublicState()` strictly omits the Pokémon's
 * name, ID, and artwork URL unless `phase === "revealed"`.
 */
export function createPokemonGame({
  fetchRandom = fetchRandomPokemon,
  loadImage = loadCrossOriginImage,
} = {}) {
  let phase = "idle";
  let currentPokemon = null;
  let attempt = 0;
  let won = false;
  let guesses = [];
  let error = null;
  let roundToken = 0;

  function getActiveK() {
    if (attempt <= 0) {
      return 0;
    }
    const idx = Math.min(attempt - 1, ATTEMPT_K_LADDER.length - 1);
    return ATTEMPT_K_LADDER[idx];
  }

  function getPublicState() {
    const base = {
      phase,
      attempt,
      maxAttempts: ATTEMPT_K_LADDER.length,
      k: getActiveK(),
      guesses: guesses.slice(),
      won: phase === "revealed" ? won : false,
      error,
    };

    if (phase === "revealed" && currentPokemon) {
      base.pokemon = {
        id: currentPokemon.id,
        name: currentPokemon.name,
        displayName: formatPokemonName(currentPokemon.name),
        artworkUrl: currentPokemon.artworkUrl,
      };
    }

    return base;
  }

  function resetToIdle(message = null) {
    roundToken++;
    phase = "idle";
    currentPokemon = null;
    attempt = 0;
    won = false;
    guesses = [];
    error = message;
    return getPublicState();
  }

  async function startRound(selectedRegions) {
    const token = ++roundToken;
    phase = "loading";
    currentPokemon = null;
    attempt = 0;
    won = false;
    guesses = [];
    error = null;

    try {
      const pokemon = await fetchRandom(selectedRegions);
      if (token !== roundToken) {
        return { cancelled: true, state: getPublicState() };
      }

      const image = await loadImage(pokemon.artworkUrl);
      if (token !== roundToken) {
        return { cancelled: true, state: getPublicState() };
      }

      currentPokemon = pokemon;
      attempt = 1;
      phase = "guessing";
      return { cancelled: false, image, state: getPublicState() };
    } catch (err) {
      if (token !== roundToken) {
        return { cancelled: true, state: getPublicState() };
      }
      resetToIdle(err?.message || "Could not load a Pokémon. Please try again.");
      return { cancelled: false, image: null, state: getPublicState() };
    }
  }

  function submitGuess(rawGuess, { validNormalizedNames = null } = {}) {
    if (phase !== "guessing" || !currentPokemon) {
      return { status: "ignored", state: getPublicState() };
    }

    const trimmed = String(rawGuess ?? "").trim();
    const normalizedGuess = normalizePokemonName(trimmed);
    if (!normalizedGuess) {
      return { status: "empty", state: getPublicState() };
    }

    // Protect players from burning attempts on typos when autocomplete list is loaded.
    if (
      validNormalizedNames instanceof Set &&
      validNormalizedNames.size > 0 &&
      !validNormalizedNames.has(normalizedGuess)
    ) {
      return { status: "invalid", state: getPublicState() };
    }

    // Protect players from burning an attempt on a repeated wrong guess.
    if (guesses.some((prev) => normalizePokemonName(prev) === normalizedGuess)) {
      return { status: "duplicate", state: getPublicState() };
    }

    if (normalizedGuess === normalizePokemonName(currentPokemon.name)) {
      won = true;
      phase = "revealed";
      return { status: "correct", state: getPublicState() };
    }

    guesses.push(trimmed);

    if (attempt >= ATTEMPT_K_LADDER.length) {
      won = false;
      phase = "revealed";
      return { status: "lost", state: getPublicState() };
    }

    attempt += 1;
    return { status: "wrong", state: getPublicState() };
  }

  function giveUp() {
    if (phase !== "guessing" || !currentPokemon) {
      return getPublicState();
    }
    won = false;
    phase = "revealed";
    return getPublicState();
  }

  return {
    getPublicState,
    startRound,
    submitGuess,
    giveUp,
    resetToIdle,
  };
}
