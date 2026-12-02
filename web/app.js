/**
 * Main UI controller for Bambu 3MF Optimizer (GitHub Pages / Pyodide).
 */

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const btnBrowse = document.getElementById("btn-browse");
const btnSample = document.getElementById("btn-sample");
const optPreserveManual = document.getElementById("opt-preserve-manual");
const optAnalyzeGeometry = document.getElementById("opt-analyze-geometry");
const optDryRun = document.getElementById("opt-dry-run");

const engineStatus = document.getElementById("engine-status");
const engineStatusText = document.getElementById("engine-status-text");
const progressBanner = document.getElementById("progress-banner");
const progressText = document.getElementById("progress-text");

const resultsSection = document.getElementById("results-section");
const resultsHeading = document.getElementById("results-heading");
const resultsList = document.getElementById("results-list");
const btnDownloadAll = document.getElementById("btn-download-all");
const btnClear = document.getElementById("btn-clear");

const previewDialog = document.getElementById("preview-dialog");
const previewDialogTitle = document.getElementById("preview-dialog-title");
const previewDialogImg = document.getElementById("preview-dialog-img");
const previewDialogClose = document.getElementById("preview-dialog-close");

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

function currentOptions() {
  return {
    preserveManual: optPreserveManual.checked,
    analyzeGeometry: optAnalyzeGeometry.checked,
    dryRun: optDryRun.checked,
  };
}

function updateButtons() {
  btnBrowse.disabled = isBusy;
  btnSample.disabled = isBusy;
  btnDownloadAll.hidden = downloadables.length < 2;
  const count = resultsList.children.length;
  resultsSection.hidden = count === 0;
  resultsHeading.textContent = count === 1 ? "1 file processed" : `${count} files processed`;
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
  const files = Array.from(fileList || []);
  if (files.length === 0 || isBusy) return;

  isBusy = true;
  updateButtons();
  const options = currentOptions();

  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      showProgress(true, `Optimizing ${file.name} (${i + 1} of ${files.length})…`);
      const buffer = await file.arrayBuffer();
      const { payload, buffer: outBuffer } = await sendJob(
        { type: "optimize", filename: file.name, buffer, options },
        [buffer]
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

async function runSample() {
  if (isBusy) return;
  isBusy = true;
  updateButtons();
  showProgress(true, "Generating and optimizing sample A1 project…");
  try {
    const { payload, buffer: outBuffer } = await sendJob({
      type: "sample",
      options: currentOptions(),
    });
    renderResultCard(payload, outBuffer);
  } catch (err) {
    renderStandaloneError("Sample failed", err instanceof Error ? err.message : String(err));
  } finally {
    isBusy = false;
    showProgress(false);
    updateButtons();
  }
}

function clearResults() {
  for (const item of downloadables) {
    URL.revokeObjectURL(item.url);
  }
  downloadables.length = 0;
  resultsList.replaceChildren();
  updateButtons();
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

function renderResultCard(payload, outBuffer) {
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
      el("span", `status-tag ${isErr ? "status-tag--error" : "status-tag--warn"}`, isErr ? "Error" : "Skipped")
    );
    titleGroup.append(subline);
    header.append(titleGroup);

    const callout = el(
      "div",
      `callout-block ${isErr ? "callout-block--error" : "callout-block--warn"}`,
      payload.message || "Could not process file."
    );
    card.append(header, callout);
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
    subline.append(el("span", "status-tag status-tag--neutral", "Dry run"));
  } else if (changes.length > 0) {
    subline.append(
      el("span", "status-tag status-tag--ok", `Optimized · ${changes.length} ${changes.length === 1 ? "change" : "changes"}`)
    );
  } else {
    subline.append(el("span", "status-tag status-tag--neutral", "Already optimal"));
  }

  if (payload.output_name && payload.filename) {
    subline.append(el("span", "", `from ${payload.filename}`));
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
    dlBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg><span>Download .3mf</span>`;
    dlBtn.addEventListener("click", () => triggerDownload(url, payload.output_name));
    actions.append(dlBtn);
  }

  if (payload.markdown) {
    const copyBtn = el("button", "btn btn-secondary btn-sm", "Copy report");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(payload.markdown);
        copyBtn.textContent = "Copied";
        setTimeout(() => {
          copyBtn.textContent = "Copy report";
        }, 1600);
      } catch {
        copyBtn.textContent = "Copy failed";
      }
    });
    actions.append(copyBtn);
  }

  if (plates.length > 0) {
    const identity = el("div", "result-identity");
    const firstPlate = plates[0];
    const thumbBtn = el("button", "plate-thumb-btn");
    thumbBtn.type = "button";
    thumbBtn.title = `Inspect ${firstPlate.label} preview`;
    thumbBtn.setAttribute("aria-label", `Inspect ${firstPlate.label} preview for ${displayName}`);
    const thumbImg = document.createElement("img");
    thumbImg.src = firstPlate.data_url;
    thumbImg.alt = `${firstPlate.label} preview`;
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
    platesStrip.append(el("span", "plates-strip-label", "Plates"));
    for (const plate of plates) {
      const miniBtn = el("button", "plate-mini-btn");
      miniBtn.type = "button";
      miniBtn.title = `Inspect ${plate.label}`;
      const miniImg = document.createElement("img");
      miniImg.src = plate.data_url;
      miniImg.alt = `${plate.label} preview`;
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
      ? "On (painted)"
      : insp.support_enforcers
      ? "On (enforcers)"
      : "On"
    : "Off";
  const specs = [
    ["Printer", insp.printer],
    ["Material", `${insp.material} (${(insp.filament_types || []).join(", ")})`],
    ["Layer Height", `${insp.layer_height} mm`],
    ["Objects", String(insp.object_count)],
    ["AMS Colors", String(insp.ams_colors)],
    ["Supports", supportLabel],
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
    amsStrip.append(el("span", "ams-strip-label", "AMS Slots"));
    for (const f of filaments) {
      const chip = el("span", `ams-swatch${f.used ? "" : " ams-swatch--unused"}`);
      const tipParts = [`Slot #${f.slot}: ${f.type}`];
      if (f.color) tipParts.push(f.color);
      if (f.profile) tipParts.push(f.profile);
      tipParts.push(f.used ? "used in print" : "unused slot");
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

  // Parts & Height Calculator
  const parts = visuals.parts || [];
  if (parts.length > 0) {
    card.append(buildPartsCalculator(parts));
  }

  // Warnings
  if (warnings.length > 0) {
    const warnBlock = el("div", "callout-block callout-block--warn");
    warnBlock.append(el("p", "callout-title", `Warnings (${warnings.length})`));
    const ul = el("ul", "callout-list");
    for (const w of warnings) {
      ul.append(el("li", "", w));
    }
    warnBlock.append(ul);
    card.append(warnBlock);
  }

  // Changes table
  if (changes.length > 0) {
    const scroll = el("div", "table-scroll");
    const table = el("table", "changes-table");
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const heading of ["Setting", "Before", "After", "Reason"]) {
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
    card.append(scroll);
  } else {
    card.append(el("div", "empty-changes", "No setting changes needed — this project already matches the profile."));
  }

  // Collapsible diagnosed issues
  if (issues.length > 0) {
    const details = el("details", "issues-details");
    details.append(el("summary", "", `Diagnosed issues (${issues.length})`));
    const ul = el("ul", "issues-list");
    for (const issue of issues) {
      ul.append(el("li", "", issue));
    }
    details.append(ul);
    card.append(details);
  }

  resultsList.prepend(card);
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

btnClear.addEventListener("click", clearResults);

// Pre-warm Pyodide in the background shortly after initial paint
window.addEventListener("load", () => {
  setTimeout(() => {
    getWorker().postMessage({ type: "init" });
  }, 150);
});
