/**
 * Main UI controller for Sala de Máquinas 3D — Bambu 3MF Optimizer (GitHub Pages / Pyodide).
 */

import {
  applyDomTranslations,
  getLang,
  setLang,
  t,
  translateMaterialIssue,
} from "./i18n.js";
import { buildConsignmentView } from "./consignment.js";
import { buildCrmView } from "./crm.js";
import { buildFinanceView } from "./finance.js";
import { buildCostsSheet, buildPricingPanel } from "./pricing.js";
import { buildQuotesView } from "./quotes.js";
import { buildSpoolsView } from "./spools.js";
import { buildUtilitiesView } from "./utilities.js";

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const btnBrowse = document.getElementById("btn-browse");
const btnSample = document.getElementById("btn-sample");
const btnHeroBrowse = document.getElementById("btn-hero-browse");
const btnHeroSample = document.getElementById("btn-hero-sample");
const btnTopbarUpload = document.getElementById("btn-topbar-upload");
const optAutoBrim = document.getElementById("opt-auto-brim");
const optHideLines = document.getElementById("opt-hide-lines");
const optOrcaUltra = document.getElementById("opt-orca-ultra");
const optEasySupports = document.getElementById("opt-easy-supports");
const optCrispText = document.getElementById("opt-crisp-text");
const optRepairMeshes = document.getElementById("opt-repair-meshes");
const optPreserveManual = document.getElementById("opt-preserve-manual");
const optAnalyzeGeometry = document.getElementById("opt-analyze-geometry");
const optDryRun = document.getElementById("opt-dry-run");
const optAutoOrient = document.getElementById("opt-auto-orient");
const optOrientGoal = document.getElementById("opt-orient-goal");

const mwSidebar = document.getElementById("mw-sidebar");
const sidebarBackdrop = document.getElementById("sidebar-backdrop");
const btnMenuToggle = document.getElementById("btn-menu-toggle");
const resultFilter = document.getElementById("result-filter");

const engineStatus = document.getElementById("engine-status");
const engineStatusText = document.getElementById("engine-status-text");
const progressBanner = document.getElementById("progress-banner");
const progressText = document.getElementById("progress-text");

const resultsSection = document.getElementById("results-section");
const resultsHeading = document.getElementById("results-heading");
const resultsList = document.getElementById("results-list");
const btnRerun = document.getElementById("btn-rerun");
const btnDownloadAll = document.getElementById("btn-download-all");
const btnClear = document.getElementById("btn-clear");

const previewDialog = document.getElementById("preview-dialog");
const previewDialogTitle = document.getElementById("preview-dialog-title");
const previewDialogImg = document.getElementById("preview-dialog-img");
const previewDialogClose = document.getElementById("preview-dialog-close");

const paintPanel = document.getElementById("paint-panel");
const imageInput = document.getElementById("image-input");
const paintEmpty = document.getElementById("paint-empty");
const paintActive = document.getElementById("paint-active");
const paintPreviewImg = document.getElementById("paint-preview-img");
const paintFilenameEl = document.getElementById("paint-filename");
const btnAttachImage = document.getElementById("btn-attach-image");
const btnChangeImage = document.getElementById("btn-change-image");
const btnRemoveImage = document.getElementById("btn-remove-image");
const btnRerunPaint = document.getElementById("btn-rerun-paint");
const paintColorCount = document.getElementById("paint-color-count");
const paintProjection = document.getElementById("paint-projection");
const paintMirror = document.getElementById("paint-mirror");
const paintOnlyUncolored = document.getElementById("paint-only-uncolored");
const paintAutocrop = document.getElementById("paint-autocrop");
const paintPaletteList = document.getElementById("paint-palette-list");
const btnResetPalette = document.getElementById("btn-reset-palette");

function openPreviewModal(title, dataUrl) {
  if (!previewDialog) return;
  previewDialogTitle.textContent = title;
  previewDialogImg.src = dataUrl;
  previewDialogImg.alt = title;
  if (typeof previewDialog.showModal === "function") {
    previewDialog.showModal();
  }
}

if (previewDialog && previewDialogClose) {
  previewDialogClose.addEventListener("click", () => previewDialog.close());
  previewDialog.addEventListener("click", (e) => {
    if (e.target === previewDialog) {
      previewDialog.close();
    }
  });
}

let worker = null;
let jobCounter = 0;
let isBusy = false;
const pendingJobs = new Map();
const downloadables = []; // { filename, url }
const loadedInputs = []; // { filename, bytes: Uint8Array } or { sample: true }
const renderedResults = []; // { payload, outBuffer } for instant language re-rendering

// Reference image painting state
const paintState = {
  image: null, // HTMLImageElement
  objectUrl: null,
  filename: "",
  rgba: null, // Uint8ClampedArray of cropped/scaled canvas
  width: 0,
  height: 0,
  autoPalette: [], // ["#RRGGBB", ...]
  palette: [], // editable copy ["#RRGGBB", ...]
};

function rgbToHex(r, g, b) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function hexToRgb(hex) {
  const clean = String(hex || "").replace(/^#/, "");
  if (clean.length !== 6) return [128, 128, 128];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function colorDistSq(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return 2 * dr * dr + 4 * dg * dg + 3 * db * db;
}

function extractCanvasPixels(img, autocrop) {
  const maxDim = 160;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const full = ctx.getImageData(0, 0, w, h).data;

  if (!autocrop || w < 8 || h < 8) {
    return { rgba: full, width: w, height: h };
  }

  // Detect transparent margins first; if opaque, trim uniform corner background
  let hasAlpha = false;
  for (let i = 3; i < full.length; i += 4) {
    if (full[i] < 128) {
      hasAlpha = true;
      break;
    }
  }

  const cornerIdx = [0, (w - 1) * 4, (h - 1) * w * 4, (h * w - 1) * 4];
  const bgR = cornerIdx.reduce((s, idx) => s + full[idx], 0) / 4;
  const bgG = cornerIdx.reduce((s, idx) => s + full[idx + 1], 0) / 4;
  const bgB = cornerIdx.reduce((s, idx) => s + full[idx + 2], 0) / 4;
  const cornersUniform = cornerIdx.every(
    (idx) => colorDistSq(full[idx], full[idx + 1], full[idx + 2], bgR, bgG, bgB) < 2800
  );

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const isBg = hasAlpha
        ? full[idx + 3] < 128
        : cornersUniform && colorDistSq(full[idx], full[idx + 1], full[idx + 2], bgR, bgG, bgB) < 3200;
      if (!isBg) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX <= minX || maxY <= minY) {
    return { rgba: full, width: w, height: h };
  }
  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  if (cw < 4 || ch < 4) {
    return { rgba: full, width: w, height: h };
  }
  const cropped = ctx.getImageData(minX, minY, cw, ch).data;
  return { rgba: cropped, width: cw, height: ch };
}

function quantizePalette(rgba, k) {
  const samples = [];
  const totalPixels = rgba.length / 4;
  const stride = Math.max(1, Math.floor(totalPixels / 3000));
  for (let p = 0; p < totalPixels; p += stride) {
    const idx = p * 4;
    if (rgba[idx + 3] < 128) continue;
    samples.push([rgba[idx], rgba[idx + 1], rgba[idx + 2]]);
  }
  if (samples.length === 0) {
    return ["#FFFFFF", "#222222"].slice(0, k);
  }

  // Deterministic k-means++ style farthest-point initialization
  const centroids = [samples[Math.floor(samples.length / 2)].slice()];
  while (centroids.length < k && centroids.length < samples.length) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < samples.length; i++) {
      const [r, g, b] = samples[i];
      let minD = Infinity;
      for (const c of centroids) {
        const d = colorDistSq(r, g, b, c[0], c[1], c[2]);
        if (d < minD) minD = d;
      }
      if (minD > bestDist) {
        bestDist = minD;
        bestIdx = i;
      }
    }
    centroids.push(samples[bestIdx].slice());
  }

  const counts = new Array(centroids.length).fill(0);
  for (let iter = 0; iter < 10; iter++) {
    const sums = centroids.map(() => [0, 0, 0]);
    counts.fill(0);
    for (const [r, g, b] of samples) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const d = colorDistSq(r, g, b, centroids[c][0], centroids[c][1], centroids[c][2]);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      sums[best][0] += r;
      sums[best][1] += g;
      sums[best][2] += b;
      counts[best] += 1;
    }
    for (let c = 0; c < centroids.length; c++) {
      if (counts[c] > 0) {
        centroids[c][0] = sums[c][0] / counts[c];
        centroids[c][1] = sums[c][1] / counts[c];
        centroids[c][2] = sums[c][2] / counts[c];
      }
    }
  }

  // Sort by dominant area descending so Slot #1 is the primary body color
  const ranked = centroids.map((rgb, i) => ({ rgb, count: counts[i] }));
  ranked.sort((a, b) => b.count - a.count);
  return ranked.map((entry) => rgbToHex(entry.rgb[0], entry.rgb[1], entry.rgb[2]));
}

function renderPaintPalette() {
  paintPaletteList.replaceChildren();
  paintState.palette.forEach((hex, idx) => {
    const chip = el("label", "palette-chip");
    chip.title = `AMS Slot #${idx + 1} — click to customize color`;
    const picker = document.createElement("input");
    picker.type = "color";
    picker.className = "palette-color-input";
    picker.value = hex.toLowerCase();
    picker.setAttribute("aria-label", `AMS Slot ${idx + 1} color`);
    const slotText = el("span", "ams-slot", `#${idx + 1}`);
    const hexText = el("span", "", hex);
    picker.addEventListener("input", () => {
      const next = picker.value.toUpperCase();
      paintState.palette[idx] = next;
      hexText.textContent = next;
    });
    chip.append(picker, slotText, hexText);
    paintPaletteList.append(chip);
  });
}

function recomputeImagePalette(preserveCustom = false) {
  if (!paintState.image) return;
  const { rgba, width, height } = extractCanvasPixels(paintState.image, paintAutocrop.checked);
  paintState.rgba = rgba;
  paintState.width = width;
  paintState.height = height;
  const k = Number.parseInt(paintColorCount.value, 10) || 4;
  paintState.autoPalette = quantizePalette(rgba, k);
  if (!preserveCustom || paintState.palette.length !== paintState.autoPalette.length) {
    paintState.palette = [...paintState.autoPalette];
  }
  renderPaintPalette();
}

function buildPaintPayload() {
  if (!paintState.image || !paintState.rgba || paintState.palette.length === 0) {
    return null;
  }
  const { rgba, width, height, palette } = paintState;
  const palRgb = palette.map(hexToRgb);
  const grid = new Uint8Array(width * height);
  for (let p = 0; p < width * height; p++) {
    const idx = p * 4;
    if (rgba[idx + 3] < 128) {
      grid[p] = 255;
      continue;
    }
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    let best = 0;
    let bestD = Infinity;
    for (let c = 0; c < palRgb.length; c++) {
      const d = colorDistSq(r, g, b, palRgb[c][0], palRgb[c][1], palRgb[c][2]);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    grid[p] = best;
  }
  return {
    config: {
      palette: [...palette],
      width,
      height,
      projection: paintProjection.value || "front",
      mirror: paintMirror.checked,
      only_if_uncolored: paintOnlyUncolored.checked,
    },
    gridBuffer: grid.buffer,
  };
}

function attachReferenceImage(file) {
  if (!file) return Promise.resolve();
  return new Promise((resolve) => {
    if (paintState.objectUrl) {
      URL.revokeObjectURL(paintState.objectUrl);
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      paintState.image = img;
      paintState.objectUrl = url;
      paintState.filename = file.name;
      paintPreviewImg.src = url;
      paintFilenameEl.textContent = file.name;
      paintEmpty.hidden = true;
      paintActive.hidden = false;
      const advDrawer = document.getElementById("advanced-drawer");
      if (advDrawer) advDrawer.open = true;
      recomputeImagePalette(false);
      updateButtons();
      resolve();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      renderStandaloneError("Image error", `Could not decode image file: ${file.name}`);
      resolve();
    };
    img.src = url;
  });
}

function removeReferenceImage() {
  if (paintState.objectUrl) {
    URL.revokeObjectURL(paintState.objectUrl);
  }
  paintState.image = null;
  paintState.objectUrl = null;
  paintState.filename = "";
  paintState.rgba = null;
  paintState.width = 0;
  paintState.height = 0;
  paintState.autoPalette = [];
  paintState.palette = [];
  paintPaletteList.replaceChildren();
  paintActive.hidden = true;
  paintEmpty.hidden = false;
  updateButtons();
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker("./worker.js", { type: "module" });
  worker.addEventListener("message", handleWorkerMessage);
  worker.addEventListener("error", (err) => {
    setEngineStatus("error", "Worker error");
    showProgress(false);
    isBusy = false;
    updateButtons();
    for (const [, reject] of pendingJobs) {
      reject(new Error(err.message || "Web Worker crashed"));
    }
    pendingJobs.clear();
  });
  return worker;
}

function handleWorkerMessage(event) {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "status") {
    setEngineStatus(msg.state, msg.text);
    if (msg.state === "loading" && isBusy) {
      showProgress(true, msg.text);
    }
    if (msg.state === "error" && msg.error) {
      renderStandaloneError("Python Runtime Error", msg.error);
    }
    return;
  }

  if (msg.type === "result") {
    const entry = pendingJobs.get(msg.id);
    if (entry) {
      pendingJobs.delete(msg.id);
      entry.resolve({ payload: msg.payload, buffer: msg.buffer });
    }
  }
}

function setEngineStatus(state, text) {
  engineStatus.dataset.state = state;
  engineStatusText.textContent = text;
}

function showProgress(visible, text = "") {
  progressBanner.hidden = !visible;
  if (text) {
    progressText.textContent = text;
  }
}

function profileLabel(name) {
  const map = {
    original: t("estOriginal"),
    quality: t("profileQuality"),
    balanced: t("profileBalanced"),
    speed: t("profileSpeed"),
    strength: t("profileStrength"),
  };
  return map[name] || name;
}

function selectedProfile() {
  const checked = document.querySelector('input[name="print-profile"]:checked');
  return (checked && checked.value) || "quality";
}

function setProfileValue(prof) {
  const radio = document.querySelector(`input[name="print-profile"][value="${prof}"]`);
  if (radio) radio.checked = true;
  for (const pill of document.querySelectorAll("[data-cat-profile]")) {
    pill.classList.toggle("is-active", pill.getAttribute("data-cat-profile") === prof);
  }
}

function currentOptions() {
  return {
    preserveManual: optPreserveManual.checked,
    analyzeGeometry: optAnalyzeGeometry.checked,
    dryRun: optDryRun.checked,
    autoOrient: Boolean(optAutoOrient && optAutoOrient.checked),
    orientGoal: (optOrientGoal && optOrientGoal.value) || "hide_front",
    autoBrim: Boolean(optAutoBrim && optAutoBrim.checked),
    hideLines: (optHideLines && optHideLines.value) || "off",
    orcaUltra: Boolean(optOrcaUltra && optOrcaUltra.checked),
    easySupports: Boolean(optEasySupports && optEasySupports.checked),
    crispText: Boolean(optCrispText && optCrispText.checked),
    repairMeshes: Boolean(optRepairMeshes && optRepairMeshes.checked),
    profile: selectedProfile(),
  };
}

function updateButtons() {
  btnBrowse.disabled = isBusy;
  btnSample.disabled = isBusy;
  if (btnHeroBrowse) btnHeroBrowse.disabled = isBusy;
  if (btnHeroSample) btnHeroSample.disabled = isBusy;
  if (btnTopbarUpload) btnTopbarUpload.disabled = isBusy;
  if (btnRerun) {
    btnRerun.disabled = isBusy;
    btnRerun.hidden = loadedInputs.length === 0;
  }
  if (btnRerunPaint) {
    btnRerunPaint.disabled = isBusy;
    btnRerunPaint.hidden = !(paintState.image && loadedInputs.length > 0);
  }
  btnDownloadAll.hidden = downloadables.length < 2;
  const count = resultsList.children.length;
  resultsSection.hidden = count === 0;
  resultsHeading.textContent = count === 1 ? t("fileProcessed1") : t("filesProcessedN", { n: count });
}

function sendJob(message, transfer = []) {
  const id = ++jobCounter;
  const w = getWorker();
  return new Promise((resolve, reject) => {
    pendingJobs.set(id, { resolve, reject });
    w.postMessage({ ...message, id }, transfer);
  });
}

async function processFiles(fileList) {
  const incoming = Array.from(fileList || []);
  if (incoming.length === 0 || isBusy) return;

  // Support dropping an image + .3mf files together
  const imageFile = incoming.find(
    (f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(f.name)
  );
  const modelFiles = incoming.filter((f) => f !== imageFile && /\.3mf$/i.test(f.name));
  if (imageFile) {
    await attachReferenceImage(imageFile);
  }
  const files = modelFiles.length > 0 ? modelFiles : imageFile ? [] : incoming;
  if (files.length === 0) return;

  isBusy = true;
  updateButtons();
  const options = currentOptions();

  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      showProgress(true, `Optimizing ${file.name} (${i + 1} of ${files.length})…`);
      const origBuf = await file.arrayBuffer();
      const storedBytes = new Uint8Array(origBuf);
      loadedInputs.push({ filename: file.name, bytes: storedBytes });

      const sendCopy = storedBytes.slice().buffer;
      const paint = buildPaintPayload();
      const transfer = [sendCopy];
      if (paint && paint.gridBuffer) {
        transfer.push(paint.gridBuffer);
      }

      const { payload, buffer: outBuffer } = await sendJob(
        { type: "optimize", filename: file.name, buffer: sendCopy, options, paint },
        transfer
      );
      renderResultCard(payload, outBuffer);
      updateButtons();
    }
  } catch (err) {
    renderStandaloneError("Processing failed", err instanceof Error ? err.message : String(err));
  } finally {
    isBusy = false;
    showProgress(false);
    updateButtons();
  }
}

async function rerunLoadedWithPaint() {
  if (isBusy || loadedInputs.length === 0) return;
  const snapshot = [...loadedInputs];
  clearResults(false);
  isBusy = true;
  updateButtons();
  const options = currentOptions();

  try {
    for (let i = 0; i < snapshot.length; i++) {
      const item = snapshot[i];
      const paint = buildPaintPayload();
      const transfer = [];
      if (paint && paint.gridBuffer) {
        transfer.push(paint.gridBuffer);
      }
      if (item.sample) {
        showProgress(true, "Re-running sample project with image paint…");
        const { payload, buffer: outBuffer } = await sendJob(
          { type: "sample", options, paint },
          transfer
        );
        renderResultCard(payload, outBuffer);
      } else {
        showProgress(true, `Re-processing ${item.filename} (${i + 1} of ${snapshot.length})…`);
        const sendCopy = item.bytes.slice().buffer;
        transfer.push(sendCopy);
        const { payload, buffer: outBuffer } = await sendJob(
          { type: "optimize", filename: item.filename, buffer: sendCopy, options, paint },
          transfer
        );
        renderResultCard(payload, outBuffer);
      }
      updateButtons();
    }
  } catch (err) {
    renderStandaloneError("Re-paint failed", err instanceof Error ? err.message : String(err));
  } finally {
    isBusy = false;
    showProgress(false);
    updateButtons();
  }
}

async function runSample() {
  if (isBusy) return;
  isBusy = true;
  updateButtons();
  showProgress(true, "Generating and optimizing sample A1 project…");
  try {
    loadedInputs.push({ sample: true });
    const paint = buildPaintPayload();
    const transfer = paint && paint.gridBuffer ? [paint.gridBuffer] : [];
    const { payload, buffer: outBuffer } = await sendJob(
      {
        type: "sample",
        options: currentOptions(),
        paint,
      },
      transfer
    );
    renderResultCard(payload, outBuffer);
  } catch (err) {
    renderStandaloneError("Sample failed", err instanceof Error ? err.message : String(err));
  } finally {
    isBusy = false;
    showProgress(false);
    updateButtons();
  }
}

function clearResults(clearInputs = true) {
  for (const item of downloadables) {
    URL.revokeObjectURL(item.url);
  }
  downloadables.length = 0;
  renderedResults.length = 0;
  if (clearInputs) {
    loadedInputs.length = 0;
  }
  resultsList.replaceChildren();
  updateButtons();
}

function rerenderAllCards() {
  for (const item of downloadables) {
    URL.revokeObjectURL(item.url);
  }
  downloadables.length = 0;
  resultsList.replaceChildren();
  for (const entry of renderedResults) {
    renderResultCard(entry.payload, entry.outBuffer, false);
  }
  applyResultFilter();
  updateButtons();
}

function applyResultFilter() {
  if (!resultFilter) return;
  const q = resultFilter.value.trim().toLowerCase();
  for (const card of resultsList.children) {
    const hay = (card.dataset.search || card.textContent || "").toLowerCase();
    card.hidden = Boolean(q && !hay.includes(q));
  }
}

function formatDuration(seconds) {
  const s = Number(seconds) || 0;
  if (s <= 0) return "—";
  const mins = Math.max(1, Math.round(s / 60));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

function triggerDownload(url, filename) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function formatBytes(bytes) {
  if (bytes == null || Number.isNaN(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function displayValue(value) {
  if (value === null || value === undefined) return "(unset)";
  if (Array.isArray(value)) {
    const unique = [...new Set(value.map(String))];
    return unique.length === 1 ? unique[0] : `[${value.join(", ")}]`;
  }
  return String(value);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderStandaloneError(title, message) {
  const card = el("article", "result-card");
  const header = el("div", "result-header");
  const titleGroup = el("div", "result-title-group");
  titleGroup.append(el("h3", "result-filename", title));
  const sub = el("div", "result-subline");
  sub.append(el("span", "status-tag status-tag--error", "Error"));
  titleGroup.append(sub);
  header.append(titleGroup);

  const callout = el("div", "callout-block callout-block--error");
  callout.textContent = message;

  card.append(header, callout);
  resultsList.prepend(card);
  updateButtons();
}

function renderResultCard(payload, outBuffer, record = true) {
  if (record) {
    renderedResults.push({ payload, outBuffer });
  }
  const card = el("article", "result-card");
  const header = el("div", "result-header");
  const titleGroup = el("div", "result-title-group");

  const displayName = payload.output_name || payload.filename || "project.3mf";
  titleGroup.append(el("h3", "result-filename", displayName));

  const subline = el("div", "result-subline");
  const actions = el("div", "result-actions");

  if (payload.status === "error" || payload.status === "skipped") {
    const isErr = payload.status === "error";
    subline.append(
      el("span", `status-tag ${isErr ? "status-tag--error" : "status-tag--warn"}`, isErr ? t("tagError") : t("tagSkipped"))
    );
    titleGroup.append(subline);
    header.append(titleGroup);

    const callout = el(
      "div",
      `callout-block ${isErr ? "callout-block--error" : "callout-block--warn"}`,
      payload.message || "Could not process file."
    );
    card.append(header, callout);
    card.dataset.search = `${displayName} ${payload.message || ""}`;
    resultsList.prepend(card);
    return;
  }

  const res = payload.result;
  const insp = res.inspection;
  const visuals = payload.visuals || {};
  const plates = visuals.plates || [];
  const filaments = visuals.filaments || [];
  const changes = res.changes || [];
  const warnings = res.warnings || [];
  const issues = res.issues || [];

  if (res.dry_run) {
    subline.append(el("span", "status-tag status-tag--neutral", t("tagDryRun")));
  } else if (payload.already_optimized) {
    subline.append(el("span", "status-tag status-tag--ok", t("tagAlreadyOptReady")));
  } else if (changes.length > 0) {
    subline.append(
      el(
        "span",
        "status-tag status-tag--ok",
        changes.length === 1 ? t("tagOptimized1") : t("tagOptimized", { n: changes.length })
      )
    );
  } else {
    subline.append(el("span", "status-tag status-tag--neutral", t("tagOptimal")));
  }

  if (res.profile) {
    subline.append(el("span", "status-tag status-tag--neutral", t("tagFocus", { p: profileLabel(res.profile) })));
  }

  const brim = res.brim_advice;
  if (brim && brim.applied) {
    subline.append(el("span", "status-tag status-tag--ok", t("tagAutoBrim", { w: brim.recommended_width })));
  }

  const matRep = res.material_report;
  if (matRep && matRep.status === "incompatible") {
    subline.append(el("span", "status-tag status-tag--error", t("tagMatIncompatible")));
  } else if (matRep && matRep.status === "caution") {
    subline.append(el("span", "status-tag status-tag--warn", t("tagMatCaution")));
  }

  const paint = payload.paint;
  if (paint) {
    if (paint.applied) {
      const pTag = el(
        "span",
        "status-tag status-tag--ok",
        t("tagPainted", { n: paint.colors_used, proj: paint.projection })
      );
      pTag.title = `${paint.triangles_painted.toLocaleString()} triangles painted`;
      subline.append(pTag);
    } else if (paint.would_paint) {
      subline.append(
        el("span", "status-tag status-tag--neutral", t("tagWouldPaint", { n: (paint.palette || []).length }))
      );
    } else if (paint.skipped && paint.reason) {
      const sTag = el("span", "status-tag status-tag--neutral", t("tagPaintSkipped"));
      sTag.title = paint.reason;
      subline.append(sTag);
    }
  }

  const orient = payload.orientation;
  if (orient && orient.applied) {
    subline.append(
      el("span", "status-tag status-tag--ok", t("tagRotated", { n: orient.applied_count }))
    );
  }

  const nozzle = res.nozzle_advice;
  if (nozzle && nozzle.status === "change") {
    subline.append(
      el("span", "status-tag status-tag--warn", t("tagTryNozzle", { n: nozzle.recommended_nozzle }))
    );
  }

  if (payload.output_name && payload.filename) {
    subline.append(el("span", "", t("fromFile", { f: payload.filename })));
  }
  if (payload.output_size != null) {
    subline.append(el("span", "", formatBytes(payload.output_size)));
  }

  titleGroup.append(subline);

  if (outBuffer && payload.output_name) {
    const blob = new Blob([outBuffer], { type: "model/3mf" });
    const url = URL.createObjectURL(blob);
    downloadables.push({ filename: payload.output_name, url });

    const dlBtn = el("button", "btn btn-primary btn-sm");
    dlBtn.type = "button";
    dlBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg><span></span>`;
    dlBtn.querySelector("span").textContent = t("btnDownload");
    dlBtn.addEventListener("click", () => triggerDownload(url, payload.output_name));
    actions.append(dlBtn);
  }

  if (payload.markdown) {
    const copyBtn = el("button", "btn btn-secondary btn-sm", t("btnCopyReport"));
    copyBtn.type = "button";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(payload.markdown);
        copyBtn.textContent = t("btnCopied");
        setTimeout(() => {
          copyBtn.textContent = t("btnCopyReport");
        }, 1600);
      } catch {
        copyBtn.textContent = t("btnCopyFailed");
      }
    });
    actions.append(copyBtn);
  }

  if (plates.length > 0) {
    const identity = el("div", "result-identity");
    const firstPlate = plates[0];
    const thumbBtn = el("button", "plate-thumb-btn");
    thumbBtn.type = "button";
    thumbBtn.title = `${firstPlate.label}`;
    thumbBtn.setAttribute("aria-label", `${firstPlate.label} ${displayName}`);
    const thumbImg = document.createElement("img");
    thumbImg.src = firstPlate.data_url;
    thumbImg.alt = `${firstPlate.label}`;
    thumbBtn.append(thumbImg);
    if (plates.length > 1) {
      thumbBtn.append(el("span", "plate-thumb-count", `${plates.length}p`));
    }
    thumbBtn.addEventListener("click", () =>
      openPreviewModal(`${firstPlate.label} · ${displayName}`, firstPlate.data_url)
    );
    identity.append(thumbBtn, titleGroup);
    header.append(identity, actions);
  } else {
    header.append(titleGroup, actions);
  }
  card.append(header);

  // Multi-plate thumbnail strip when the project contains 2+ plates
  if (plates.length > 1) {
    const platesStrip = el("div", "plates-strip");
    platesStrip.append(el("span", "plates-strip-label", t("platesLabel")));
    for (const plate of plates) {
      const miniBtn = el("button", "plate-mini-btn");
      miniBtn.type = "button";
      miniBtn.title = plate.label;
      const miniImg = document.createElement("img");
      miniImg.src = plate.data_url;
      miniImg.alt = plate.label;
      miniBtn.append(miniImg, el("span", "", plate.label));
      miniBtn.addEventListener("click", () =>
        openPreviewModal(`${plate.label} · ${displayName}`, plate.data_url)
      );
      platesStrip.append(miniBtn);
    }
    card.append(platesStrip);
  }

  // Inspection strip
  const specStrip = el("div", "spec-strip");
  const supportLabel = insp.support_enabled
    ? insp.painted_supports
      ? t("supOnPainted")
      : insp.support_enforcers
      ? t("supOnEnforcers")
      : t("supOn")
    : t("supOff");
  const specs = [
    [t("specPrinter"), insp.printer],
    [t("specMaterial"), `${insp.material} (${(insp.filament_types || []).join(", ")})`],
    [t("specLayer"), `${insp.layer_height} mm`],
    [t("specObjects"), String(insp.object_count)],
    [t("specAmsColors"), String(insp.ams_colors)],
    [t("specSupports"), supportLabel],
  ];
  for (const [label, value] of specs) {
    const item = el("div", "spec-item");
    item.append(el("span", "spec-label", label));
    const valNode = el("span", "spec-value", value);
    valNode.title = value;
    item.append(valNode);
    specStrip.append(item);
  }
  card.append(specStrip);

  // AMS Filament Color Swatches
  if (filaments.length > 0) {
    const amsStrip = el("div", "ams-strip");
    amsStrip.append(el("span", "ams-strip-label", t("amsSlots")));
    for (const f of filaments) {
      const chip = el("span", `ams-swatch${f.used ? "" : " ams-swatch--unused"}`);
      const tipParts = [`Slot #${f.slot}: ${f.type}`];
      if (f.color) tipParts.push(f.color);
      if (f.profile) tipParts.push(f.profile);
      chip.title = tipParts.join(" · ");

      const dot = el("span", f.color ? "ams-dot" : "ams-dot ams-dot--unknown");
      if (f.color) {
        dot.style.backgroundColor = f.color;
      }
      chip.append(dot, el("span", "ams-slot", `#${f.slot}`), el("span", "ams-mat", f.type));
      if (f.color) {
        chip.append(el("span", "ams-hex", f.color));
      }
      amsStrip.append(chip);
    }
    card.append(amsStrip);
  }

  // Prepare pricing context (syncs standalone pricing view too)
  const pricingCtx = {
    filename: payload.filename || displayName,
    inspection: insp,
    estimates: res.estimates,
    profile: res.profile,
    previewDataUrl: (plates[0] && plates[0].data_url) || "",
  };
  latestPricingContext = pricingCtx;
  renderStandalonePricing();

  // Build tabbed panels to keep each result card clean and scannable
  const tabDefs = [];

  // Tab 1: Resumo (Brim, Warnings, Changes table, Diagnosed issues)
  const summaryPane = el("div", "card-tab-panel");
  if (res.preflight) {
    summaryPane.append(buildPreflightPanel(res.preflight));
  }
  if (brim && (brim.needed || brim.applied)) {
    summaryPane.append(buildBrimPanel(brim));
  }
  if (warnings.length > 0) {
    const warnBlock = el("div", "callout-block callout-block--warn");
    warnBlock.append(el("p", "callout-title", t("warningsTitle", { n: warnings.length })));
    const ul = el("ul", "callout-list");
    for (const w of warnings) {
      ul.append(el("li", "", w));
    }
    warnBlock.append(ul);
    summaryPane.append(warnBlock);
  }
  if (changes.length > 0) {
    const scroll = el("div", "table-scroll");
    const table = el("table", "changes-table");
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const heading of [t("colSetting"), t("colBefore"), t("colAfter"), t("colReason")]) {
      headRow.append(el("th", "", heading));
    }
    thead.append(headRow);
    table.append(thead);

    const tbody = document.createElement("tbody");
    for (const c of changes) {
      const tr = document.createElement("tr");
      const tdKey = document.createElement("td");
      tdKey.append(el("span", "setting-key", c.setting));

      const tdBefore = document.createElement("td");
      tdBefore.append(el("span", "val-chip val-chip--before", displayValue(c.before)));

      const tdAfter = document.createElement("td");
      tdAfter.append(el("span", "val-chip val-chip--after", displayValue(c.after)));

      const tdReason = el("td", "reason-cell", c.reason);
      tr.append(tdKey, tdBefore, tdAfter, tdReason);
      tbody.append(tr);
    }
    table.append(tbody);
    scroll.append(table);
    summaryPane.append(scroll);
  } else {
    summaryPane.append(el("div", "empty-changes", t("noChanges")));
  }
  if (issues.length > 0) {
    const details = el("details", "issues-details");
    details.append(el("summary", "", t("diagnosedIssues", { n: issues.length })));
    const ul = el("ul", "issues-list");
    for (const issue of issues) {
      ul.append(el("li", "", issue));
    }
    details.append(ul);
    summaryPane.append(details);
  }
  tabDefs.push({ id: "summary", label: t("tabSummary"), badge: changes.length ? String(changes.length) : "", pane: summaryPane });

  // Tab 2: Preview & Linhas (3D Slice Preview + Orientation)
  const hasPreview = Boolean(payload.slice_preview && payload.slice_preview.data_url);
  const hasOrient = Boolean(payload.orientation && (payload.orientation.parts || []).length > 0);
  if (hasPreview || hasOrient) {
    const previewPane = el("div", "card-tab-panel");
    if (hasPreview) {
      previewPane.append(buildSlicePreviewPanel(payload.slice_preview, displayName));
    }
    if (hasOrient) {
      previewPane.append(buildOrientationPanel(payload.orientation));
    }
    tabDefs.push({ id: "preview", label: t("tabPreview"), badge: "", pane: previewPane });
  }

  // Tab 3: Dividir / Sem AMS (Always-visible Multipart Slicer + No-AMS)
  if (outBuffer) {
    const splitPane = el("div", "card-tab-panel");
    splitPane.append(buildNoAmsPanel(payload.noams || {}, outBuffer, payload.filename || displayName, filaments));
    tabDefs.push({ id: "split", label: t("tabSplit"), badge: "", pane: splitPane });
  }

  // Tab 4: Tempo & Bico (Estimates + Nozzle + Parts + Materials)
  const parts = visuals.parts || [];
  const hasTech = Boolean(
    (res.estimates && res.estimates.profiles) ||
      res.nozzle_advice ||
      parts.length > 0 ||
      (matRep && (matRep.slots || []).length > 0)
  );
  if (hasTech) {
    const techPane = el("div", "card-tab-panel");
    if (res.estimates && res.estimates.profiles) {
      techPane.append(buildEstimatesPanel(res.estimates, res.profile));
    }
    if (res.nozzle_advice) {
      techPane.append(buildNozzlePanel(res.nozzle_advice));
    }
    if (matRep && (matRep.slots || []).length > 0) {
      techPane.append(buildMaterialPanel(matRep));
    }
    if (parts.length > 0) {
      techPane.append(buildPartsCalculator(parts));
    }
    tabDefs.push({ id: "tech", label: t("tabTech"), badge: "", pane: techPane });
  }

  // Tab 5: Preço & Orçamento
  const pricingPane = el("div", "card-tab-panel");
  pricingPane.append(
    buildPricingPanel({
      ...pricingCtx,
      t,
      getLang,
      onOpenSheet: () => switchView("costs"),
      onOpenCrm: () => switchView("crm"),
    })
  );
  tabDefs.push({ id: "pricing", label: t("tabPricing"), badge: "", pane: pricingPane });

  // Render tab bar + active pane switcher
  const tabBar = el("div", "card-tabs");
  tabBar.setAttribute("role", "tablist");
  const tabBtns = [];
  for (let i = 0; i < tabDefs.length; i++) {
    const def = tabDefs[i];
    const btn = el("button", `card-tab-btn${i === 0 ? " is-active" : ""}`);
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", i === 0 ? "true" : "false");
    btn.append(el("span", "", def.label));
    if (def.badge) {
      btn.append(el("span", "card-tab-badge", def.badge));
    }
    def.pane.hidden = i !== 0;
    btn.addEventListener("click", () => {
      for (let j = 0; j < tabDefs.length; j++) {
        const isSel = j === i;
        tabBtns[j].classList.toggle("is-active", isSel);
        tabBtns[j].setAttribute("aria-selected", isSel ? "true" : "false");
        tabDefs[j].pane.hidden = !isSel;
      }
    });
    tabBtns.push(btn);
    tabBar.append(btn);
  }
  card.append(tabBar);
  for (const def of tabDefs) {
    card.append(def.pane);
  }

  card.dataset.search = `${displayName} ${payload.filename || ""} ${insp.printer} ${insp.material} ${changes.map((c) => c.setting).join(" ")}`;
  resultsList.prepend(card);
  applyResultFilter();
}

function buildPreflightPanel(pf) {
  const box = el("div", "preflight-bar");
  const head = el("div", "preflight-head");
  const scoreWrap = el("div", "preflight-score-wrap");

  const tone =
    pf.status === "action_needed"
      ? "action"
      : pf.status === "caution"
      ? "caution"
      : "ready";
  const statusText =
    pf.status === "action_needed"
      ? t("preflightAction")
      : pf.status === "caution"
      ? t("preflightCaution")
      : t("preflightReady");

  scoreWrap.append(
    el("span", `preflight-score-pill preflight-score-pill--${tone}`, `${pf.score}/100`),
    el("span", "preflight-status-label", `${t("preflightTitle")} · ${statusText}`)
  );
  head.append(scoreWrap);
  box.append(head);

  const checks = pf.checks || [];
  const flagged = checks.filter((c) => c.severity !== "ok");
  const shown = flagged.length > 0 ? flagged : checks.slice(0, 2);
  if (shown.length > 0) {
    const ul = el("ul", "preflight-list");
    for (const c of shown) {
      const li = el("li", "preflight-item");
      li.append(el("span", `preflight-dot preflight-dot--${c.severity || "ok"}`));
      const txt = document.createElement("span");
      txt.append(el("strong", "", `${c.title}: `), document.createTextNode(c.detail || ""));
      li.append(txt);
      ul.append(li);
    }
    box.append(ul);
  }
  return box;
}

function buildSlicePreviewPanel(sp, displayName) {
  const panel = el("div", "slice-preview-panel");
  const head = el("div", "panel-head-row");
  const titleWrap = el("span", "panel-head-title");
  titleWrap.append(el("span", "", t("slicePrevTitle")));
  const metaRight = el(
    "span",
    "status-tag status-tag--neutral",
    t("slicePrevLayers", { n: sp.layers || 0, h: sp.layer_height || 0.2 })
  );
  head.append(titleWrap, metaRight);
  panel.append(head);

  const grid = el("div", `slice-preview-grid${sp.before_data_url ? " is-compare" : ""}`);

  function makeImgCard(label, url, sub) {
    const box = el("div", "slice-preview-card");
    const btn = el("button", "noams-preview-btn");
    btn.type = "button";
    btn.title = label;
    const img = document.createElement("img");
    img.src = url;
    img.alt = label;
    btn.append(img);
    btn.addEventListener("click", () => openPreviewModal(`${label} · ${displayName}`, url));
    const cap = el("div", "slice-preview-cap");
    cap.append(el("strong", "", label));
    if (sub) cap.append(el("span", "", sub));
    box.append(btn, cap);
    return box;
  }

  if (sp.before_data_url) {
    const bSub =
      sp.before_stair_step_pct != null
        ? t("slicePrevStair", { p: sp.before_stair_step_pct })
        : "";
    grid.append(makeImgCard(t("slicePrevBefore"), sp.before_data_url, bSub));
  }

  const mainLabel = sp.before_data_url ? t("slicePrevAfter") : t("slicePrevCurrent");
  const mainSub =
    sp.hide_lines === "fuzzy"
      ? t("slicePrevFuzzyOk")
      : t("slicePrevStair", { p: sp.stair_step_pct ?? 0 });
  grid.append(makeImgCard(mainLabel, sp.data_url, mainSub));
  panel.append(grid);

  if (loadedInputs.length > 0 && !isBusy) {
    const actions = el("div", "noams-actions");
    if (sp.hide_lines !== "smooth") {
      const btnSmooth = el("button", "btn btn-secondary btn-sm", t("slicePrevBtnSmooth"));
      btnSmooth.type = "button";
      btnSmooth.addEventListener("click", () => {
        if (optHideLines) optHideLines.value = "smooth";
        rerunLoadedWithPaint();
      });
      actions.append(btnSmooth);
    }
    if (sp.hide_lines !== "fuzzy") {
      const btnFuzzy = el("button", "btn btn-secondary btn-sm", t("slicePrevBtnFuzzy"));
      btnFuzzy.type = "button";
      btnFuzzy.addEventListener("click", () => {
        if (optHideLines) optHideLines.value = "fuzzy";
        rerunLoadedWithPaint();
      });
      actions.append(btnFuzzy);
    }
    if ((sp.stair_step_pct || 0) >= 8 && !(optAutoOrient && optAutoOrient.checked && optOrientGoal && optOrientGoal.value === "hide_lines")) {
      const btnRot = el("button", "btn btn-primary btn-sm", t("slicePrevBtnRotate"));
      btnRot.type = "button";
      btnRot.addEventListener("click", () => {
        if (optAutoOrient) optAutoOrient.checked = true;
        if (optOrientGoal) optOrientGoal.value = "hide_lines";
        rerunLoadedWithPaint();
      });
      actions.append(btnRot);
    }
    if (actions.children.length > 0) {
      panel.append(actions);
    }
  }
  return panel;
}

function buildBrimPanel(brim) {
  const panel = el("div", `brim-panel ${brim.applied ? "brim-panel--applied" : "brim-panel--needed"}`);
  const row = el("div", "brim-row");
  const copy = el("div", "brim-copy");
  copy.append(el("strong", "", t("brimTitle")));
  if (brim.applied) {
    copy.append(el("span", "", t("brimAppliedMsg", { w: brim.recommended_width })));
  } else {
    const partNames = (brim.parts || []).map((p) => `${p.name} (${p.height} mm)`).join(", ");
    copy.append(
      el(
        "span",
        "",
        `${t("brimNeededMsg", { n: (brim.parts || []).length || 1, w: brim.recommended_width })}${partNames ? ` · ${partNames}` : ""}`
      )
    );
  }
  row.append(copy);

  if (!brim.applied && brim.needed && loadedInputs.length > 0) {
    const applyBtn = el("button", "btn btn-primary btn-sm", t("brimApplyBtn"));
    applyBtn.type = "button";
    applyBtn.addEventListener("click", () => {
      if (optAutoBrim) optAutoBrim.checked = true;
      rerunLoadedWithPaint();
    });
    row.append(applyBtn);
  }
  panel.append(row);
  return panel;
}

function buildEstimatesPanel(estimates, selectedProf) {
  const panel = el("div", "est-panel");
  const head = el("div", "panel-head-row");
  head.append(
    el("span", "panel-head-title", t("estTitle")),
    el("span", "panel-head-sub", t("estSub"))
  );
  panel.append(head);

  const profiles = estimates.profiles || {};
  const origTime = (profiles.original && profiles.original.time_s) || 0;
  const order = ["original", "quality", "balanced", "speed", "strength"].filter((k) => profiles[k]);

  const grid = el("div", "est-grid");
  for (const key of order) {
    const est = profiles[key];
    const isSel = key === selectedProf;
    const isOrig = key === "original";
    const btn = el("button", `est-card${isSel ? " is-selected" : ""}`);
    btn.type = "button";
    btn.disabled = isOrig || isSel || isBusy || loadedInputs.length === 0;
    if (!btn.disabled) {
      btn.title = t("estClickApply");
      btn.addEventListener("click", () => {
        setProfileValue(key);
        rerunLoadedWithPaint();
      });
    }

    const top = el("div", "est-card-top");
    top.append(el("span", "est-name", profileLabel(key)));
    if (isSel) {
      top.append(el("span", "est-active-pill", t("estSelected")));
    }

    const timeEl = el("div", "est-time", `~${formatDuration(est.time_s)}`);
    const metaEl = el("div", "est-meta", `~${est.filament_g} g · ${est.filament_m} m`);

    btn.append(top, timeEl, metaEl);

    if (!isOrig && origTime > 0 && est.time_s > 0) {
      const pct = Math.round(((est.time_s - origTime) / origTime) * 100);
      if (Math.abs(pct) >= 2) {
        const sign = pct > 0 ? "+" : "";
        btn.append(
          el("div", `est-delta ${pct < 0 ? "est-delta--faster" : "est-delta--slower"}`, `${sign}${pct}%`)
        );
      }
    }
    grid.append(btn);
  }
  panel.append(grid);

  if (estimates.bambu_slice) {
    const bs = estimates.bambu_slice;
    panel.append(
      el("div", "est-slice-note", t("estBambuSlice", { t: formatDuration(bs.time_s), g: bs.filament_g }))
    );
  }
  return panel;
}

function buildMaterialPanel(matRep) {
  const panel = el("div", "mat-panel");
  const head = el("div", "panel-head-row");
  const titleWrap = el("span", "panel-head-title");
  titleWrap.append(el("span", "", t("matTitle")));

  const statusMap = {
    ok: ["status-tag--ok", t("matStatusOk")],
    caution: ["status-tag--warn", t("matStatusCaution")],
    incompatible: ["status-tag--error", t("matStatusIncompatible")],
  };
  const [cls, label] = statusMap[matRep.status] || statusMap.ok;
  head.append(titleWrap, el("span", `status-tag ${cls}`, label));
  panel.append(head);

  const slotsRow = el("div", "mat-slots-row");
  for (const s of matRep.slots || []) {
    const parts = [`#${s.slot} ${s.type}`];
    if (s.nozzle_temp != null) parts.push(`${t("matSlotNozzle")} ${s.nozzle_temp}°C`);
    if (s.bed_temp != null) parts.push(`${t("matSlotBed")} ${s.bed_temp}°C`);
    slotsRow.append(el("span", "mat-slot-pill", parts.join(" · ")));
  }
  panel.append(slotsRow);

  const matIssues = matRep.issues || [];
  if (matIssues.length > 0) {
    const ul = el("ul", "mat-issues-list");
    for (const issue of matIssues) {
      ul.append(
        el(
          "li",
          `mat-issue-item mat-issue-item--${issue.severity || "info"}`,
          translateMaterialIssue(issue)
        )
      );
    }
    panel.append(ul);
  } else {
    panel.append(el("p", "mat-ok-text", t("matAllGood")));
  }
  return panel;
}

function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function buildNoAmsPanel(noamsInfo, sourceBuf, filename, filaments = []) {
  const panel = el("div", "noams-panel");
  const head = el("div", "panel-head-row");
  const titleWrap = el("span", "panel-head-title");
  titleWrap.append(el("span", "", t("cutTitle")));

  const groups = noamsInfo.color_groups || [];
  const swaps = noamsInfo.layer_swaps || [];
  let badgeText = t("cutBadge");
  if (noamsInfo.can_split_parts) {
    badgeText = t("noamsSplitBadge", { n: groups.length });
  } else if (swaps.length > 0) {
    badgeText = t("noamsLayerBadge", { n: swaps.length });
  }
  head.append(titleWrap, el("span", "status-tag status-tag--ok", badgeText));
  panel.append(head);

  panel.append(el("p", "noams-desc", t("cutDesc")));

  function makeGuideBox(steps) {
    const box = el("div", "noams-guide-box");
    box.append(el("strong", "", t("noamsHowTitle")));
    const ul = el("ul", "noams-guide-list");
    for (const s of steps) {
      ul.append(el("li", "", s));
    }
    box.append(ul);
    return box;
  }

  // Always-visible Section 1: Planar Cut into N Parts (Z / X / Y)
  const cutRow = el("div", "noams-actions");
  const axisLabel = el("label", "paint-select-group");
  axisLabel.append(el("span", "", t("cutAxis")));
  const axisSel = document.createElement("select");
  axisSel.className = "axis-select";
  for (const [val, labelKey] of [
    ["z", "cutAxisZ"],
    ["x", "cutAxisX"],
    ["y", "cutAxisY"],
  ]) {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = t(labelKey);
    axisSel.append(opt);
  }
  axisLabel.append(axisSel);

  const countLabel = el("label", "paint-select-group");
  countLabel.append(el("span", "", t("cutParts")));
  const countSel = document.createElement("select");
  countSel.className = "axis-select";
  for (const n of [2, 3, 4, 5, 6]) {
    const opt = document.createElement("option");
    opt.value = String(n);
    opt.textContent = `${n}`;
    countSel.append(opt);
  }
  countLabel.append(countSel);

  const noAmsCheckLabel = el("label", "option-toggle");
  const noAmsCb = document.createElement("input");
  noAmsCb.type = "checkbox";
  noAmsCb.checked = Boolean(noamsInfo.is_multicolor);
  noAmsCheckLabel.append(noAmsCb, el("span", "", t("cutRemoveAms")));

  const cutBtn = el("button", "btn btn-primary btn-sm", t("cutBtn", { n: 2 }));
  cutBtn.type = "button";
  countSel.addEventListener("change", () => {
    cutBtn.textContent = t("cutBtn", { n: countSel.value });
  });

  const plaqueBtn = el("button", "btn btn-secondary btn-sm", t("plaqueBtn"));
  plaqueBtn.type = "button";

  cutRow.append(axisLabel, countLabel, noAmsCheckLabel, cutBtn, plaqueBtn);
  panel.append(cutRow);

  const actionsRow = el("div", "noams-actions");
  const filesOut = el("div", "noams-files-list");
  filesOut.hidden = true;

  cutBtn.addEventListener("click", async () => {
    cutBtn.disabled = true;
    const origText = cutBtn.textContent;
    cutBtn.textContent = t("noamsWorking");
    try {
      const nParts = Number(countSel.value) || 2;
      const ax = axisSel.value || "z";
      const copy = sourceBuf.slice(0);
      const { payload } = await sendJob(
        {
          type: "noams_cut",
          filename,
          buffer: copy,
          partsCount: nParts,
          axis: ax,
          noAms: noAmsCb.checked,
        },
        [copy]
      );
      if (payload && payload.status === "ok" && Array.isArray(payload.files) && payload.files.length > 0) {
        filesOut.replaceChildren();
        filesOut.append(
          makeGuideBox([
            t("cutGuide1", { n: payload.files.length, ax: ax.toUpperCase() }),
            t("cutGuide2"),
            t("cutGuide3"),
          ])
        );
        const builtUrls = [];
        const cardsGrid = el("div", "noams-cards-grid");
        for (const f of payload.files) {
          const bytes = b64ToUint8(f.b64);
          const url = URL.createObjectURL(new Blob([bytes], { type: "model/3mf" }));
          downloadables.push({ filename: f.filename, url });
          builtUrls.push({ filename: f.filename, url });

          const cardEl = el("div", "noams-split-card");
          if (f.preview_data_url) {
            const prevBtn = el("button", "noams-preview-btn");
            prevBtn.type = "button";
            prevBtn.title = f.filename;
            const img = document.createElement("img");
            img.src = f.preview_data_url;
            img.alt = f.filename;
            prevBtn.append(img);
            prevBtn.addEventListener("click", () =>
              openPreviewModal(
                `${t("cutPartLabel", { i: f.part_index, n: f.total_parts, ax: f.axis })} · ${f.filename}`,
                f.preview_data_url
              )
            );
            cardEl.append(prevBtn);
          }

          const bodyEl = el("div", "noams-split-body");
          const metaRow = el("div", "noams-file-info");
          const dot = el("span", f.color ? "ams-dot" : "ams-dot ams-dot--unknown");
          if (f.color) dot.style.backgroundColor = f.color;
          metaRow.append(
            dot,
            el("span", "part-tag", t("cutPartLabel", { i: f.part_index, n: f.total_parts, ax: f.axis }))
          );
          const nameEl = el("div", "noams-file-name", f.filename);
          nameEl.title = f.filename;
          bodyEl.append(metaRow, nameEl);
          if (f.dims && (f.dims.x || f.dims.y || f.dims.z)) {
            bodyEl.append(el("div", "noams-dims", `${f.dims.x} × ${f.dims.y} × ${f.dims.z} mm`));
          }
          const dlBtn = el("button", "btn btn-secondary btn-sm noams-card-dl", t("btnDownload"));
          dlBtn.type = "button";
          dlBtn.addEventListener("click", () => triggerDownload(url, f.filename));
          bodyEl.append(dlBtn);
          cardEl.append(bodyEl);
          cardsGrid.append(cardEl);
        }
        filesOut.append(cardsGrid);
        if (builtUrls.length > 1) {
          const allBtn = el(
            "button",
            "btn btn-primary btn-sm noams-dl-all",
            t("cutDownloadAll", { n: builtUrls.length })
          );
          allBtn.type = "button";
          allBtn.addEventListener("click", () => {
            builtUrls.forEach((item, idx) => {
              setTimeout(() => triggerDownload(item.url, item.filename), idx * 180);
            });
          });
          filesOut.append(allBtn);
        }
        filesOut.hidden = false;
      }
    } finally {
      cutBtn.disabled = false;
      cutBtn.textContent = origText;
    }
  });

  plaqueBtn.addEventListener("click", async () => {
    plaqueBtn.disabled = true;
    const origText = plaqueBtn.textContent;
    plaqueBtn.textContent = t("noamsWorking");
    try {
      const copy = sourceBuf.slice(0);
      const { payload } = await sendJob(
        {
          type: "noams_plaque",
          filename,
          buffer: copy,
          noAms: noAmsCb.checked,
        },
        [copy]
      );
      if (payload && payload.status === "ok" && Array.isArray(payload.files) && payload.files.length > 0) {
        const first = payload.files[0];
        filesOut.replaceChildren();
        filesOut.append(
          makeGuideBox([
            t("plaqueGuide1", { face: first.face || "+X", mm: first.thickness_mm || 3 }),
            t("plaqueGuide2"),
            t("plaqueGuide3"),
          ])
        );
        const builtUrls = [];
        const cardsGrid = el("div", "noams-cards-grid");
        for (const f of payload.files) {
          const bytes = b64ToUint8(f.b64);
          const url = URL.createObjectURL(new Blob([bytes], { type: "model/3mf" }));
          downloadables.push({ filename: f.filename, url });
          builtUrls.push({ filename: f.filename, url });

          const cardEl = el("div", "noams-split-card");
          if (f.preview_data_url) {
            const prevBtn = el("button", "noams-preview-btn");
            prevBtn.type = "button";
            prevBtn.title = f.filename;
            const img = document.createElement("img");
            img.src = f.preview_data_url;
            img.alt = f.filename;
            prevBtn.append(img);
            prevBtn.addEventListener("click", () => openPreviewModal(f.filename, f.preview_data_url));
            cardEl.append(prevBtn);
          }

          const bodyEl = el("div", "noams-split-body");
          const metaRow = el("div", "noams-file-info");
          metaRow.append(
            el("span", "part-tag", f.role === "name_plaque" ? "Placa Face-Up (+Z)" : "Corpo Principal"),
            el("span", "part-tag", `${f.material}`)
          );
          const nameEl = el("div", "noams-file-name", f.filename);
          nameEl.title = f.filename;
          bodyEl.append(metaRow, nameEl);

          if (f.dims && (f.dims.x || f.dims.y || f.dims.z)) {
            bodyEl.append(
              el("div", "noams-dims", `${f.dims.x} × ${f.dims.y} × ${f.dims.z} mm`)
            );
          }

          const dlBtn = el("button", "btn btn-secondary btn-sm noams-card-dl", t("btnDownload"));
          dlBtn.type = "button";
          dlBtn.addEventListener("click", () => triggerDownload(url, f.filename));
          bodyEl.append(dlBtn);

          cardEl.append(bodyEl);
          cardsGrid.append(cardEl);
        }
        filesOut.append(cardsGrid);
        if (builtUrls.length > 1) {
          const allBtn = el(
            "button",
            "btn btn-primary btn-sm noams-dl-all",
            t("cutDownloadAll", { n: builtUrls.length })
          );
          allBtn.type = "button";
          allBtn.addEventListener("click", () => {
            builtUrls.forEach((item, idx) => {
              setTimeout(() => triggerDownload(item.url, item.filename), idx * 180);
            });
          });
          filesOut.append(allBtn);
        }
        filesOut.hidden = false;
      }
    } finally {
      plaqueBtn.disabled = false;
      plaqueBtn.textContent = origText;
    }
  });

  if (noamsInfo.can_split_parts) {
    const splitBtn = el("button", "btn btn-primary btn-sm", t("noamsSplitBtn", { n: groups.length }));
    splitBtn.type = "button";
    splitBtn.addEventListener("click", async () => {
      splitBtn.disabled = true;
      const origText = splitBtn.textContent;
      splitBtn.textContent = t("noamsWorking");
      try {
        const copy = sourceBuf.slice(0);
        const { payload } = await sendJob(
          { type: "noams_split", filename, buffer: copy },
          [copy]
        );
        if (payload && payload.status === "ok" && Array.isArray(payload.files) && payload.files.length > 0) {
          filesOut.replaceChildren();
          filesOut.append(
            makeGuideBox([t("noamsHowSplit1"), t("noamsHowSplit2"), t("noamsHowSplit3")])
          );
          const builtUrls = [];
          const cardsGrid = el("div", "noams-cards-grid");
          for (const f of payload.files) {
            const bytes = b64ToUint8(f.b64);
            const url = URL.createObjectURL(new Blob([bytes], { type: "model/3mf" }));
            downloadables.push({ filename: f.filename, url });
            builtUrls.push({ filename: f.filename, url });

            const cardEl = el("div", "noams-split-card");
            if (f.preview_data_url) {
              const prevBtn = el("button", "noams-preview-btn");
              prevBtn.type = "button";
              prevBtn.title = f.filename;
              const img = document.createElement("img");
              img.src = f.preview_data_url;
              img.alt = f.filename;
              prevBtn.append(img);
              prevBtn.addEventListener("click", () =>
                openPreviewModal(`Slot #${f.slot} · ${f.filename}`, f.preview_data_url)
              );
              cardEl.append(prevBtn);
            }

            const bodyEl = el("div", "noams-split-body");
            const metaRow = el("div", "noams-file-info");
            const dot = el("span", f.color ? "ams-dot" : "ams-dot ams-dot--unknown");
            if (f.color) dot.style.backgroundColor = f.color;
            metaRow.append(
              dot,
              el("span", "part-tag", `Slot #${f.slot} · ${f.material}`),
              el("span", "part-tag", t("noamsPartsCount", { n: f.part_count }))
            );

            const nameEl = el("div", "noams-file-name", f.filename);
            nameEl.title = f.filename;
            bodyEl.append(metaRow, nameEl);

            if (f.dims && (f.dims.x || f.dims.y || f.dims.z)) {
              bodyEl.append(
                el("div", "noams-dims", `${f.dims.x} × ${f.dims.y} × ${f.dims.z} mm`)
              );
            }

            const dlBtn = el("button", "btn btn-secondary btn-sm noams-card-dl", t("btnDownload"));
            dlBtn.type = "button";
            dlBtn.addEventListener("click", () => triggerDownload(url, f.filename));
            bodyEl.append(dlBtn);

            cardEl.append(bodyEl);
            cardsGrid.append(cardEl);
          }
          filesOut.append(cardsGrid);
          if (builtUrls.length > 1) {
            const allBtn = el(
              "button",
              "btn btn-primary btn-sm noams-dl-all",
              t("noamsDownloadAllColors", { n: builtUrls.length })
            );
            allBtn.type = "button";
            allBtn.addEventListener("click", () => {
              builtUrls.forEach((item, idx) => {
                setTimeout(() => triggerDownload(item.url, item.filename), idx * 180);
              });
            });
            filesOut.append(allBtn);
          }
          filesOut.hidden = false;
        }
      } finally {
        splitBtn.disabled = false;
        splitBtn.textContent = origText;
      }
    });
    actionsRow.append(splitBtn);
  }

  if (noamsInfo.is_multicolor) {
    // Slot/color picker for 1-color No-AMS conversion
    const slotChoices = filaments.length > 0 ? filaments : groups.map((g) => ({ slot: g.slot, type: g.material, color: g.color }));
    let slotSelect = null;
    if (slotChoices.length > 1) {
      const slotLabel = el("label", "paint-select-group");
      slotLabel.append(el("span", "", t("noamsPickColor")));
      slotSelect = document.createElement("select");
      slotSelect.className = "axis-select";
      for (const f of slotChoices) {
        const opt = document.createElement("option");
        opt.value = String(f.slot);
        opt.textContent = `#${f.slot} ${f.type || "PLA"}${f.color ? ` (${f.color})` : ""}`;
        slotSelect.append(opt);
      }
      slotLabel.append(slotSelect);
      actionsRow.append(slotLabel);
    }

    const singleBtn = el("button", "btn btn-secondary btn-sm", t("noamsSingleBtn"));
    singleBtn.type = "button";
    singleBtn.addEventListener("click", async () => {
      singleBtn.disabled = true;
      const origText = singleBtn.textContent;
      singleBtn.textContent = t("noamsWorking");
      try {
        const chosenSlot = slotSelect ? Number(slotSelect.value) || 1 : 1;
        const copy = sourceBuf.slice(0);
        const { payload, buffer } = await sendJob(
          { type: "noams_single", filename, buffer: copy, slot: chosenSlot },
          [copy]
        );
        if (payload && payload.status === "ok" && buffer) {
          const url = URL.createObjectURL(new Blob([buffer], { type: "model/3mf" }));
          downloadables.push({ filename: payload.filename, url });

          filesOut.replaceChildren();
          const wrap = el("div", "noams-single-preview-wrap");

          const cardEl = el("div", "noams-split-card");
          if (payload.preview_data_url) {
            const prevBtn = el("button", "noams-preview-btn");
            prevBtn.type = "button";
            prevBtn.title = payload.filename;
            const img = document.createElement("img");
            img.src = payload.preview_data_url;
            img.alt = payload.filename;
            prevBtn.append(img);
            prevBtn.addEventListener("click", () =>
              openPreviewModal(payload.filename, payload.preview_data_url)
            );
            cardEl.append(prevBtn);
          }
          const bodyEl = el("div", "noams-split-body");
          const metaRow = el("div", "noams-file-info");
          const dot = el("span", payload.color ? "ams-dot" : "ams-dot ams-dot--unknown");
          if (payload.color) dot.style.backgroundColor = payload.color;
          metaRow.append(
            dot,
            el("span", "part-tag", `1 cor · ${payload.material || "PLA"}`),
            el("span", "part-tag", formatBytes(payload.size))
          );
          const nameEl = el("div", "noams-file-name", payload.filename);
          nameEl.title = payload.filename;
          bodyEl.append(metaRow, nameEl);
          if (payload.dims && (payload.dims.x || payload.dims.y || payload.dims.z)) {
            bodyEl.append(
              el("div", "noams-dims", `${payload.dims.x} × ${payload.dims.y} × ${payload.dims.z} mm`)
            );
          }
          const dlBtn = el("button", "btn btn-primary btn-sm noams-card-dl", t("btnDownload"));
          dlBtn.type = "button";
          dlBtn.addEventListener("click", () => triggerDownload(url, payload.filename));
          bodyEl.append(dlBtn);
          cardEl.append(bodyEl);

          wrap.append(
            cardEl,
            makeGuideBox([t("noamsHowSingle1"), t("noamsHowSingle2"), t("noamsHowSingle3")])
          );
          filesOut.append(wrap);
          filesOut.hidden = false;
        }
      } finally {
        singleBtn.disabled = false;
        singleBtn.textContent = origText;
      }
    });
    actionsRow.append(singleBtn);
  }
  if (actionsRow.children.length > 0) {
    panel.append(actionsRow);
  }
  panel.append(filesOut);

  if (swaps.length > 0) {
    const swapsWrap = el("div", "noams-swaps-box");
    swapsWrap.append(
      el("div", "pricing-subcard-title", t("noamsSwapsTitle")),
      el("p", "noams-swaps-tip", t("noamsSwapsTip"))
    );
    const table = el("table", "sheet-table");
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    for (const h of [t("noamsColLayer"), t("noamsColZ"), t("noamsColSwap")]) {
      hr.append(el("th", "", h));
    }
    thead.append(hr);
    table.append(thead);

    const tbody = document.createElement("tbody");
    for (const s of swaps) {
      const tr = document.createElement("tr");
      tr.append(
        el("td", "crm-mono crm-strong", `#${s.layer}`),
        el("td", "crm-mono", `${Number(s.z_mm).toFixed(2)} mm`)
      );
      const tdCol = el("td");
      const wrap = el("span", "noams-swap-chip");
      const dot = el("span", s.to_color ? "ams-dot" : "ams-dot ams-dot--unknown");
      if (s.to_color) dot.style.backgroundColor = s.to_color;
      wrap.append(dot, el("span", "", `Slot #${s.to_slot} · ${s.to_material}${s.to_color ? ` (${s.to_color})` : ""}`));
      tdCol.append(wrap);
      tr.append(tdCol);
      tbody.append(tr);
    }
    table.append(tbody);
    swapsWrap.append(table);
    panel.append(swapsWrap);
  }

  return panel;
}

function buildNozzlePanel(advice) {
  const isChange = advice.status === "change";
  const panel = el("div", `nozzle-panel${isChange ? " nozzle-panel--change" : ""}`);

  const top = el("div", "nozzle-top");
  const titleRow = el("div", "nozzle-title-row");
  titleRow.append(el("span", "nozzle-label", "Geometry & Nozzle"));
  for (const label of advice.detected_labels || []) {
    titleRow.append(el("span", "part-tag", label));
  }

  const readoutText = isChange
    ? `Nozzle: ${advice.current_nozzle} mm → ${advice.recommended_nozzle} mm`
    : `Nozzle: ${advice.current_nozzle} mm · Optimal`;
  const readout = el(
    "span",
    `nozzle-readout${isChange ? " nozzle-readout--change" : ""}`,
    readoutText
  );
  top.append(titleRow, readout);
  panel.append(top);

  panel.append(el("p", "nozzle-headline", advice.headline));
  if (advice.reason) {
    panel.append(el("p", "nozzle-reason", advice.reason));
  }

  const tips = advice.tips || [];
  if (tips.length > 0) {
    const ul = el("ul", "nozzle-tips");
    for (const tip of tips) {
      ul.append(el("li", "", tip));
    }
    panel.append(ul);
  }
  return panel;
}

function buildPartsCalculator(parts) {
  const details = el("details", "parts-panel");
  if (parts.length > 1) {
    details.open = true;
  }

  const maxPrintZ = Math.max(...parts.map((p) => Number(p.height) || 0));

  const summary = el("summary", "parts-summary");
  const summaryLeft = el("span", "parts-summary-left");
  summaryLeft.append(
    el("span", "", "Parts & Height Calculator"),
    el("span", "parts-count-badge", parts.length === 1 ? "1 part" : `${parts.length} parts`)
  );

  const summaryRight = el("span", "parts-summary-right");
  const maxPrintEl = el("span", "", `Max print Z: ${maxPrintZ.toFixed(1)} mm`);
  const summaryStackedEl = el("span", "parts-summary-highlight");
  const toggleGlyph = el("span", "parts-summary-toggle", details.open ? "−" : "+");
  summaryRight.append(maxPrintEl, summaryStackedEl, toggleGlyph);
  summary.append(summaryLeft, summaryRight);
  details.append(summary);

  details.addEventListener("toggle", () => {
    toggleGlyph.textContent = details.open ? "−" : "+";
  });

  // Per-row state
  const state = parts.map((p) => ({
    part: p,
    checked: true,
    axis: "z",
  }));

  // Controls row
  const controls = el("div", "parts-controls");
  const controlsLeft = el("div", "parts-controls-left");
  const btnAll = el("button", "parts-mini-link", "Select all");
  btnAll.type = "button";
  const btnNone = el("button", "parts-mini-link", "None");
  btnNone.type = "button";
  const hint = el(
    "span",
    "parts-hint",
    "Check parts that stack vertically; switch axis if a part prints flat."
  );
  controlsLeft.append(btnAll, btnNone, hint);

  const overlapLabel = el("label", "overlap-control");
  overlapLabel.append(el("span", "", "Joint overlap (mm):"));
  const overlapInput = document.createElement("input");
  overlapInput.type = "number";
  overlapInput.className = "overlap-input";
  overlapInput.min = "0";
  overlapInput.max = "50";
  overlapInput.step = "0.5";
  overlapInput.value = "0";
  overlapInput.setAttribute("aria-label", "Overlap per joint in millimeters");
  overlapLabel.append(overlapInput);

  controls.append(controlsLeft, overlapLabel);
  details.append(controls);

  // Table
  const tableWrap = el("div", "parts-table-wrap");
  const table = el("table", "parts-table");
  const thead = document.createElement("thead");
  const hrow = document.createElement("tr");
  for (const h of ["", "Part", "Size (X × Y × Z)", "Height axis", "Bed contact"]) {
    hrow.append(el("th", "", h));
  }
  thead.append(hrow);
  table.append(thead);

  const tbody = document.createElement("tbody");
  const rowRefs = [];

  const axisDim = (part, axis) => {
    if (axis === "x") return Number(part.size_x) || 0;
    if (axis === "y") return Number(part.size_y) || 0;
    return Number(part.height) || 0;
  };

  for (const entry of state) {
    const p = entry.part;
    const tr = document.createElement("tr");

    const tdCheck = document.createElement("td");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "part-check";
    cb.checked = entry.checked;
    cb.setAttribute("aria-label", `Include ${p.name} in combined height`);
    tdCheck.append(cb);

    const tdName = document.createElement("td");
    const nameWrap = el("div", "part-name-cell");
    nameWrap.append(el("span", "part-name-text", p.name));
    if (p.plate != null) {
      nameWrap.append(el("span", "part-tag", `Plate ${p.plate}`));
    }
    if (p.tip_over_risk) {
      const warnTag = el("span", "part-tag part-tag--warn", "Tall");
      warnTag.title = `Slenderness ${p.slenderness} — consider outer brim`;
      nameWrap.append(warnTag);
    }
    for (const feat of p.features || []) {
      nameWrap.append(el("span", "part-tag", feat));
    }
    tdName.append(nameWrap);

    const tdDims = el(
      "td",
      "part-dims",
      `${p.size_x.toFixed(1)} × ${p.size_y.toFixed(1)} × ${p.height.toFixed(1)} mm`
    );

    const tdAxis = document.createElement("td");
    const select = document.createElement("select");
    select.className = "axis-select";
    select.setAttribute("aria-label", `Height axis for ${p.name}`);
    const axisOpts = [
      ["z", `Z · ${p.height.toFixed(1)} mm`],
      ["x", `X · ${p.size_x.toFixed(1)} mm`],
      ["y", `Y · ${p.size_y.toFixed(1)} mm`],
    ];
    for (const [val, label] of axisOpts) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      select.append(opt);
    }
    tdAxis.append(select);

    const tdContact = el("td", "part-dims", `${Math.round(p.contact_area)} mm²`);

    tr.append(tdCheck, tdName, tdDims, tdAxis, tdContact);
    tbody.append(tr);
    rowRefs.push({ entry, tr, cb, select });

    cb.addEventListener("change", () => {
      entry.checked = cb.checked;
      tr.classList.toggle("is-unchecked", !entry.checked);
      recalc();
    });
    select.addEventListener("change", () => {
      entry.axis = select.value;
      recalc();
    });
  }

  table.append(tbody);
  tableWrap.append(table);
  details.append(tableWrap);

  // Total Bar
  const totalBar = el("div", "parts-total-bar");
  const totalMeta = el("div", "parts-total-meta");
  const totalValue = el("div", "parts-total-value");
  const totalMmEl = el("span", "parts-total-mm");
  const totalAltEl = el("span", "parts-total-alt");
  totalValue.append(totalMmEl, totalAltEl);
  totalBar.append(totalMeta, totalValue);
  details.append(totalBar);

  function recalc() {
    const selected = state.filter((s) => s.checked);
    const rawSum = selected.reduce((acc, s) => acc + axisDim(s.part, s.axis), 0);
    const overlap = Math.max(0, Number.parseFloat(overlapInput.value) || 0);
    const joints = Math.max(0, selected.length - 1);
    const totalOverlap = joints * overlap;
    const netMm = Math.max(0, rawSum - totalOverlap);
    const cm = netMm / 10;
    const inches = netMm / 25.4;

    if (selected.length === 0) {
      totalMeta.textContent = "No parts selected";
      totalMmEl.textContent = "0.0 mm";
      totalAltEl.textContent = "";
      summaryStackedEl.textContent = "Stacked: 0.0 mm";
      return;
    }

    const countText =
      selected.length === 1
        ? "1 part selected"
        : `${selected.length} of ${state.length} parts stacked`;
    totalMeta.textContent =
      totalOverlap > 0
        ? `${countText} (${rawSum.toFixed(1)} − ${totalOverlap.toFixed(1)} mm overlap)`
        : countText;
    totalMmEl.textContent = `${netMm.toFixed(1)} mm`;
    totalAltEl.textContent = `· ${cm.toFixed(1)} cm · ${inches.toFixed(2)} in`;
    summaryStackedEl.textContent =
      parts.length > 1 ? `Stacked: ${netMm.toFixed(1)} mm (${cm.toFixed(1)} cm)` : "";
  }

  btnAll.addEventListener("click", () => {
    for (const r of rowRefs) {
      r.entry.checked = true;
      r.cb.checked = true;
      r.tr.classList.remove("is-unchecked");
    }
    recalc();
  });

  btnNone.addEventListener("click", () => {
    for (const r of rowRefs) {
      r.entry.checked = false;
      r.cb.checked = false;
      r.tr.classList.add("is-unchecked");
    }
    recalc();
  });

  overlapInput.addEventListener("input", recalc);

  recalc();
  return details;
}

function buildOrientationPanel(orient) {
  const parts = orient.parts || [];
  const recCount = orient.recommended_count || 0;
  const appliedCount = orient.applied_count || 0;

  const details = el("details", "orient-panel");
  if (recCount > 0 || appliedCount > 0) {
    details.open = true;
  }

  const summary = el("summary", "parts-summary");
  const left = el("span", "parts-summary-left");
  const goalLabel = orient.goal === "hide_front" ? "Hide front supports" : "Min supports & stability";
  left.append(
    el("span", "", "Orientation Analysis"),
    el("span", "parts-count-badge", goalLabel)
  );

  const right = el("span", "parts-summary-right");
  if (appliedCount > 0) {
    right.append(
      el("span", "parts-summary-highlight", `Rotated ${appliedCount} ${appliedCount === 1 ? "part" : "parts"}`)
    );
  } else if (recCount > 0) {
    right.append(
      el("span", "parts-summary-highlight", `${recCount} better ${recCount === 1 ? "angle" : "angles"} found`)
    );
  } else {
    right.append(el("span", "", "All parts already optimal"));
  }
  const glyph = el("span", "parts-summary-toggle", details.open ? "−" : "+");
  right.append(glyph);
  summary.append(left, right);
  details.append(summary);

  details.addEventListener("toggle", () => {
    glyph.textContent = details.open ? "−" : "+";
  });

  const list = el("div", "orient-list");
  for (const p of parts) {
    const row = el("div", "orient-row");
    const info = el("div", "orient-part-info");
    info.append(el("span", "part-name-text", p.name));

    if (p.applied) {
      info.append(el("span", "status-tag status-tag--ok", "Applied"));
      info.append(el("span", "orient-angle", p.rotation_label));
    } else if (p.recommended) {
      info.append(el("span", "status-tag status-tag--warn", "Recommended"));
      info.append(el("span", "orient-angle", p.rotation_label));
    } else {
      info.append(el("span", "status-tag status-tag--neutral", "Optimal"));
    }

    const metrics = el("div", "orient-metrics");
    if (p.recommended) {
      metrics.append(el("span", "orient-gain", p.reason));
      metrics.append(
        el(
          "span",
          "",
          `Overhang: ${p.before.overhang_area} → ${p.after.overhang_area} mm²`
        )
      );
      metrics.append(
        el(
          "span",
          "",
          `Bed: ${p.before.bed_contact} → ${p.after.bed_contact} mm²`
        )
      );
    } else {
      metrics.append(
        el(
          "span",
          "",
          `Overhang: ${p.before.overhang_area} mm² · Bed: ${p.before.bed_contact} mm²`
        )
      );
    }

    row.append(info, metrics);
    list.append(row);
  }
  details.append(list);

  if (orient.skipped_manual_supports) {
    details.append(
      el(
        "div",
        "orient-note",
        "Auto-rotation skipped because this model has painted supports or support enforcers — rotate manually in Bambu Studio if desired."
      )
    );
  } else if (recCount > 0 && appliedCount === 0) {
    details.append(
      el(
        "div",
        "orient-note",
        "Advisory only — check “Auto-rotate for best orientation” above and click “Re-run with current options” to apply directly to your .3mf."
      )
    );
  }

  return details;
}

// ==========================================================================
// Event Wiring
// ==========================================================================

btnBrowse.addEventListener("click", (e) => {
  e.stopPropagation();
  fileInput.click();
});

btnSample.addEventListener("click", (e) => {
  e.stopPropagation();
  runSample();
});

dropzone.addEventListener("click", () => {
  if (!isBusy) fileInput.click();
});

dropzone.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && !isBusy) {
    e.preventDefault();
    fileInput.click();
  }
});

fileInput.addEventListener("change", () => {
  if (fileInput.files && fileInput.files.length > 0) {
    processFiles(fileInput.files);
    fileInput.value = "";
  }
});

["dragenter", "dragover"].forEach((evt) => {
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropzone.classList.add("is-dragover");
  });
});

["dragleave", "dragend"].forEach((evt) => {
  dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropzone.classList.remove("is-dragover");
  });
});

dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  e.stopPropagation();
  dropzone.classList.remove("is-dragover");
  if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
    processFiles(e.dataTransfer.files);
  }
});

btnDownloadAll.addEventListener("click", () => {
  downloadables.forEach((item, index) => {
    setTimeout(() => triggerDownload(item.url, item.filename), index * 180);
  });
});

btnClear.addEventListener("click", () => clearResults(true));
if (btnRerun) {
  btnRerun.addEventListener("click", rerunLoadedWithPaint);
}

// Reference image auto-painter events
btnAttachImage.addEventListener("click", () => imageInput.click());
btnChangeImage.addEventListener("click", () => imageInput.click());
btnRemoveImage.addEventListener("click", removeReferenceImage);
btnRerunPaint.addEventListener("click", rerunLoadedWithPaint);

imageInput.addEventListener("change", () => {
  if (imageInput.files && imageInput.files[0]) {
    attachReferenceImage(imageInput.files[0]);
    imageInput.value = "";
  }
});

paintColorCount.addEventListener("change", () => recomputeImagePalette(false));
paintAutocrop.addEventListener("change", () => recomputeImagePalette(true));
btnResetPalette.addEventListener("click", () => {
  paintState.palette = [...paintState.autoPalette];
  renderPaintPalette();
});

["dragenter", "dragover"].forEach((evt) => {
  paintPanel.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    paintPanel.classList.add("is-dragover");
  });
});

["dragleave", "dragend"].forEach((evt) => {
  paintPanel.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    paintPanel.classList.remove("is-dragover");
  });
});

paintPanel.addEventListener("drop", (e) => {
  e.preventDefault();
  e.stopPropagation();
  paintPanel.classList.remove("is-dragover");
  const dropped = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
  const imgFile = dropped.find(
    (f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(f.name)
  );
  if (imgFile) {
    attachReferenceImage(imgFile);
  }
});

// MakerWorld-style shell controls: hero/topbar CTAs, category pills, sidebar drawer, filter, PT/EN switch
if (btnHeroBrowse) {
  btnHeroBrowse.addEventListener("click", () => fileInput.click());
}
if (btnHeroSample) {
  btnHeroSample.addEventListener("click", () => runSample());
}
if (btnTopbarUpload) {
  btnTopbarUpload.addEventListener("click", () => fileInput.click());
}

for (const pill of document.querySelectorAll("[data-cat-profile]")) {
  pill.addEventListener("click", () => {
    const prof = pill.getAttribute("data-cat-profile");
    if (prof) setProfileValue(prof);
  });
}

for (const radio of document.querySelectorAll('input[name="print-profile"]')) {
  radio.addEventListener("change", () => {
    if (radio.checked) setProfileValue(radio.value);
  });
}

function setSidebarOpen(open) {
  if (!mwSidebar || !sidebarBackdrop) return;
  mwSidebar.classList.toggle("is-open", open);
  sidebarBackdrop.hidden = !open;
  if (btnMenuToggle) btnMenuToggle.setAttribute("aria-expanded", String(open));
}

if (btnMenuToggle) {
  btnMenuToggle.addEventListener("click", () => {
    setSidebarOpen(!mwSidebar.classList.contains("is-open"));
  });
}
if (sidebarBackdrop) {
  sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false));
}
for (const navItem of document.querySelectorAll(".sidebar-nav .nav-item")) {
  navItem.addEventListener("click", () => {
    for (const item of document.querySelectorAll(".sidebar-nav .nav-item")) {
      item.classList.toggle("is-active", item === navItem);
    }
    setSidebarOpen(false);
  });
}

if (resultFilter) {
  resultFilter.addEventListener("input", applyResultFilter);
}

const viewOptimizer = document.getElementById("view-optimizer");
const viewPricing = document.getElementById("view-pricing");
const viewCostsSheet = document.getElementById("view-costs-sheet");
const viewCrm = document.getElementById("view-crm");
const viewSpools = document.getElementById("view-spools");
const viewQuotes = document.getElementById("view-quotes");
const viewConsignment = document.getElementById("view-consignment");
const viewFinance = document.getElementById("view-finance");
const viewUtilities = document.getElementById("view-utilities");
const costsSheetMount = document.getElementById("costs-sheet-mount");
const crmMount = document.getElementById("crm-mount");
const spoolsMount = document.getElementById("spools-mount");
const quotesMount = document.getElementById("quotes-mount");
const consignmentMount = document.getElementById("consignment-mount");
const financeMount = document.getElementById("finance-mount");
const utilitiesMount = document.getElementById("utilities-mount");
const standalonePricingMount = document.getElementById("standalone-pricing-mount");

let activeView = "optimizer";
let latestPricingContext = {
  filename: "Peça 3D",
  inspection: { printer: "Bambu Lab A1", material: "PLA" },
  estimates: { profiles: { quality: { time_s: 16200, filament_g: 85.0, filament_m: 28.5 } }, bambu_slice: null },
  profile: "quality",
};

function renderStandalonePricing() {
  if (!standalonePricingMount) return;
  standalonePricingMount.replaceChildren(
    buildPricingPanel({
      ...latestPricingContext,
      t,
      getLang,
      onOpenSheet: () => switchView("costs"),
      onOpenCrm: () => switchView("crm"),
    })
  );
}

function renderCostsSheet() {
  if (!costsSheetMount) return;
  costsSheetMount.replaceChildren(
    buildCostsSheet({
      t,
      getLang,
      onBack: () => switchView("optimizer"),
      onChange: () => {
        renderStandalonePricing();
        if (renderedResults.length > 0) {
          rerenderAllCards();
        }
      },
    })
  );
}

function renderCrmView() {
  if (!crmMount) return;
  crmMount.replaceChildren(
    buildCrmView({
      t,
      getLang,
      onBack: () => switchView("optimizer"),
      onDataChanged: () => {
        renderStandalonePricing();
      },
    })
  );
}

function renderSpoolsView() {
  if (!spoolsMount) return;
  spoolsMount.replaceChildren(
    buildSpoolsView({
      t,
      getLang,
      onBack: () => switchView("optimizer"),
      onDataChanged: () => {
        renderStandalonePricing();
      },
    })
  );
}

function renderQuotesView() {
  if (!quotesMount) return;
  quotesMount.replaceChildren(
    buildQuotesView({
      t,
      getLang,
      onBack: () => switchView("optimizer"),
      onDataChanged: () => renderStandalonePricing(),
    })
  );
}

function renderConsignmentView() {
  if (!consignmentMount) return;
  consignmentMount.replaceChildren(
    buildConsignmentView({
      t,
      getLang,
      onBack: () => switchView("optimizer"),
      onDataChanged: () => renderStandalonePricing(),
    })
  );
}

function renderFinanceView() {
  if (!financeMount) return;
  financeMount.replaceChildren(
    buildFinanceView({
      t,
      getLang,
      onBack: () => switchView("optimizer"),
      onDataChanged: () => renderStandalonePricing(),
    })
  );
}

function renderUtilitiesView() {
  if (!utilitiesMount) return;
  utilitiesMount.replaceChildren(
    buildUtilitiesView({
      t,
      getLang,
      onBack: () => switchView("optimizer"),
    })
  );
}

const VALID_VIEWS = new Set([
  "optimizer",
  "pricing",
  "costs",
  "crm",
  "spools",
  "quotes",
  "consignment",
  "finance",
  "utilities",
]);

function rerenderActiveSubView() {
  if (activeView === "pricing") renderStandalonePricing();
  else if (activeView === "costs") renderCostsSheet();
  else if (activeView === "crm") renderCrmView();
  else if (activeView === "spools") renderSpoolsView();
  else if (activeView === "quotes") renderQuotesView();
  else if (activeView === "consignment") renderConsignmentView();
  else if (activeView === "finance") renderFinanceView();
  else if (activeView === "utilities") renderUtilitiesView();
}

function switchView(view) {
  activeView = VALID_VIEWS.has(view) ? view : "optimizer";
  if (viewOptimizer) viewOptimizer.hidden = activeView !== "optimizer";
  if (viewPricing) viewPricing.hidden = activeView !== "pricing";
  if (viewCostsSheet) viewCostsSheet.hidden = activeView !== "costs";
  if (viewCrm) viewCrm.hidden = activeView !== "crm";
  if (viewSpools) viewSpools.hidden = activeView !== "spools";
  if (viewQuotes) viewQuotes.hidden = activeView !== "quotes";
  if (viewConsignment) viewConsignment.hidden = activeView !== "consignment";
  if (viewFinance) viewFinance.hidden = activeView !== "finance";
  if (viewUtilities) viewUtilities.hidden = activeView !== "utilities";

  if (activeView !== "optimizer") {
    rerenderActiveSubView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  for (const item of document.querySelectorAll(".topnav .nav-item")) {
    const targetView =
      item.getAttribute("data-open-view") ||
      (item.getAttribute("data-open-pricing") === "true"
        ? "pricing"
        : item.getAttribute("data-open-sheet") === "true"
          ? "costs"
          : item.getAttribute("data-open-crm") === "true"
            ? "crm"
            : item.getAttribute("data-open-spools") === "true"
              ? "spools"
              : "optimizer");
    item.classList.toggle("is-active", targetView === activeView);
  }
}

for (const navItem of document.querySelectorAll(".topnav .nav-item")) {
  navItem.addEventListener("click", (e) => {
    e.preventDefault();
    const targetView =
      navItem.getAttribute("data-open-view") ||
      (navItem.getAttribute("data-open-pricing") === "true"
        ? "pricing"
        : navItem.getAttribute("data-open-sheet") === "true"
          ? "costs"
          : navItem.getAttribute("data-open-crm") === "true"
            ? "crm"
            : navItem.getAttribute("data-open-spools") === "true"
              ? "spools"
              : "optimizer");
    switchView(targetView);
    if (targetView === "optimizer") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });
}

const brandHomeLink = document.getElementById("brand-home-link");
if (brandHomeLink) {
  brandHomeLink.addEventListener("click", (e) => {
    e.preventDefault();
    switchView("optimizer");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
}

for (const langBtn of document.querySelectorAll("[data-lang-btn]")) {
  langBtn.addEventListener("click", () => {
    const next = langBtn.getAttribute("data-lang-btn");
    if (next && next !== getLang()) {
      setLang(next);
      renderStandalonePricing();
      if (activeView !== "pricing") rerenderActiveSubView();
      if (renderedResults.length > 0) {
        rerenderAllCards();
      } else {
        updateButtons();
      }
    }
  });
}

// Apply initial PT-BR / EN translations and mount standalone pricing calculator
setLang(getLang());
renderStandalonePricing();

// Pre-warm Pyodide in the background shortly after initial paint
window.addEventListener("load", () => {
  setTimeout(() => {
    getWorker().postMessage({ type: "init" });
  }, 150);
});
