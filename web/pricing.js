/**
 * 3D Printing Cost & Selling Price Calculator (inspired by vhsys 3D calculator).
 * Auto-fills weight, print time, material, and printer wattage from the .3mf file.
 */

import { buildWhatsAppUrl, listCustomers, listSpools, saveCustomer, saveOrder } from "./db.js";
import { openCommercialOfferPdf } from "./offer_pdf.js";

const STUDIO_STORAGE_KEY = "sdm3d_pricing_prefs_v1";

export const MATERIAL_PRICES_BRL = {
  PLA: 110,
  PETG: 120,
  ABS: 105,
  ASA: 160,
  TPU: 150,
  PA: 260,
  PC: 220,
  PVA: 320,
  HIPS: 130,
};

export const DEFAULT_CHANNELS = [
  { id: "direct", labelPt: "Venda direta (Pix)", labelEn: "Direct sale (Pix)", commissionPct: 0, fixedFee: 0 },
  { id: "shopee", labelPt: "Shopee", labelEn: "Shopee", commissionPct: 20, fixedFee: 4.0 },
  { id: "ml", labelPt: "Mercado Livre Clássico", labelEn: "Mercado Livre Classic", commissionPct: 14, fixedFee: 6.0, fixedFeeThreshold: 79 },
];

export function detectPrinterDefaults(printerName = "") {
  const up = String(printerName || "").toUpperCase();
  if (up.includes("A1 MINI") || up.includes("N1")) {
    return { printerPrice: 2400, watts: 95 };
  }
  if (up.includes("A1") || up.includes("N2S")) {
    return { printerPrice: 3500, watts: 110 };
  }
  if (up.includes("X1") || up.includes("H2")) {
    return { printerPrice: 8500, watts: 210 };
  }
  if (up.includes("P1") || up.includes("P2")) {
    return { printerPrice: 5500, watts: 185 };
  }
  return { printerPrice: 3500, watts: 110 };
}

function loadSavedPrefs() {
  try {
    const raw = localStorage.getItem(STUDIO_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(STUDIO_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

/**
 * Pure cost & channel pricing calculation matching the vhsys 3D formula:
 *  - material = weight_g * price_per_kg / 1000 / N
 *  - energy   = (watts / 1000) * hours * kwh_rate / N
 *  - machine  = (printer_price / lifespan_h + maint_per_h) * hours / N
 *  - failures = (material + energy + machine) * (1 / (1 - fail_rate) - 1)
 *  - labor    = hourly_rate * (prep_min / N + finish_min) / 60
 *  - cost     = material + energy + machine + failures + labor + packaging
 *  - price    = (cost + fixed_fee) / (1 - commission - tax - margin)
 */
export function calculatePrintCost(input) {
  const pieces = Math.max(1, Number(input.pieces) || 1);
  const weightG = Math.max(0, Number(input.weightG) || 0);
  const hours = Math.max(0, Number(input.hours) || 0);
  const pricePerKg = Math.max(0, Number(input.pricePerKg) || 0);
  const watts = Math.max(0, Number(input.watts) || 0);
  const kwhRate = Math.max(0, Number(input.kwhRate) || 0);
  const printerPrice = Math.max(0, Number(input.printerPrice) || 0);
  const lifespanH = Math.max(1, Number(input.lifespanH) || 3000);
  const maintPerH = Math.max(0, Number(input.maintPerH) || 0);
  const failRate = Math.min(0.8, Math.max(0, (Number(input.failPct) || 0) / 100));
  const hourlyRate = Math.max(0, Number(input.hourlyRate) || 0);
  const prepMin = Math.max(0, Number(input.prepMin) || 0);
  const finishMin = Math.max(0, Number(input.finishMin) || 0);
  const packaging = Math.max(0, Number(input.packaging) || 0);
  const margin = Math.min(0.85, Math.max(0, (Number(input.marginPct) || 0) / 100));
  const tax = Math.min(0.5, Math.max(0, (Number(input.taxPct) || 0) / 100));
  const targetPrice = input.targetPrice != null && Number(input.targetPrice) > 0 ? Number(input.targetPrice) : null;
  const qty = Math.max(1, Number(input.qty) || 1);

  const material = (weightG * pricePerKg) / 1000 / pieces;
  const energy = (watts / 1000) * hours * kwhRate / pieces;
  const machine = (printerPrice / lifespanH + maintPerH) * hours / pieces;
  const failures = failRate > 0 ? (material + energy + machine) * (1 / (1 - failRate) - 1) : 0;
  const labor = (hourlyRate * (prepMin / pieces + finishMin)) / 60;
  const costPerPiece = material + energy + machine + failures + labor + packaging;

  const channelDefs = input.channels || DEFAULT_CHANNELS;
  const channels = channelDefs.map((ch) => {
    const comm = Math.min(0.6, Math.max(0, (Number(ch.commissionPct) || 0) / 100));
    const baseFixed = Math.max(0, Number(ch.fixedFee) || 0);
    const denom = 1 - comm - tax - margin;
    const minDenom = 1 - comm - tax;

    const computePrice = (fixed) => (denom > 0.02 ? (costPerPiece + fixed) / denom : 0);
    let fixedUsed = baseFixed;
    let suggested = computePrice(fixedUsed);
    if (ch.fixedFeeThreshold && suggested >= ch.fixedFeeThreshold && baseFixed > 0) {
      const alt = computePrice(0);
      if (alt >= ch.fixedFeeThreshold) {
        fixedUsed = 0;
        suggested = alt;
      }
    }

    const activePrice = targetPrice != null ? targetPrice : suggested;
    const activeFixed =
      ch.fixedFeeThreshold && activePrice >= ch.fixedFeeThreshold ? 0 : baseFixed;
    const fees = activePrice * comm + activeFixed;
    const taxVal = activePrice * tax;
    const profit = activePrice - costPerPiece - fees - taxVal;
    const netMarginPct = activePrice > 0 ? (profit / activePrice) * 100 : 0;
    const minPrice = minDenom > 0.02 ? (costPerPiece + activeFixed) / minDenom : 0;

    return {
      id: ch.id,
      labelPt: ch.labelPt,
      labelEn: ch.labelEn,
      commissionPct: ch.commissionPct,
      fixedFee: activeFixed,
      suggestedPrice: suggested,
      activePrice,
      usingTarget: targetPrice != null,
      fees,
      taxVal,
      profit,
      netMarginPct,
      minPrice,
      invalidMargin: denom <= 0.02,
    };
  });

  const direct = channels[0];
  const hoursPerPiece = hours / pieces;
  const profitPerHour = hoursPerPiece > 0 && direct ? direct.profit / hoursPerPiece : 0;
  const piecesToPayPrinter =
    direct && direct.profit > 0 && printerPrice > 0 ? Math.ceil(printerPrice / direct.profit) : null;
  const orderTotal = direct ? direct.activePrice * qty : 0;

  return {
    costPerPiece,
    breakdown: { material, energy, machine, failures, labor, packaging },
    channels,
    decision: {
      profitPerHour,
      piecesToPayPrinter,
      orderTotal,
      qty,
    },
  };
}

function fmtBRL(value, lang = "pt") {
  const n = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat(lang === "pt" ? "pt-BR" : "en-US", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function buildPricingPanel({
  filename,
  inspection,
  estimates,
  profile,
  previewDataUrl = "",
  t,
  getLang,
  onOpenSheet,
  onOpenCrm,
}) {
  const lang = getLang();
  const saved = loadSavedPrefs();
  const savedMatPrices = (saved && saved.materialPrices) || {};
  const printerDef = detectPrinterDefaults(inspection && inspection.printer);
  const rawMat = String((inspection && inspection.material) || "PLA").toUpperCase();
  const matFamily = MATERIAL_PRICES_BRL[rawMat] ? rawMat : "PLA";
  const defaultKg = savedMatPrices[matFamily] ?? saved.pricePerKg ?? MATERIAL_PRICES_BRL[matFamily] ?? 110;

  // Prefer Bambu Studio pre-sliced numbers if present; otherwise use active profile geometric estimate
  const bambuSlice = estimates && estimates.bambu_slice;
  const profEst = estimates && estimates.profiles && (estimates.profiles[profile] || estimates.profiles.quality);
  const sourceType = bambuSlice ? "slice" : profEst ? "estimate" : "manual";
  const initWeightG = bambuSlice
    ? Number(bambuSlice.filament_g) || 50
    : profEst
    ? Number(profEst.filament_g) || 50
    : 50;
  const initTimeS = bambuSlice
    ? Number(bambuSlice.time_s) || 3600
    : profEst
    ? Number(profEst.time_s) || 3600
    : 3600;
  const initHours = Math.floor(initTimeS / 3600);
  const initMins = Math.max(1, Math.round((initTimeS % 3600) / 60));

  const cleanName = String(filename || "Peça 3D")
    .replace(/_optimized\.3mf$/i, "")
    .replace(/\.3mf$/i, "")
    .replace(/[_-]+/g, " ");

  const state = {
    mode: "quick",
    material: matFamily,
    weightG: Number(initWeightG.toFixed(1)),
    hoursPart: initHours,
    minsPart: initMins === 60 ? 0 : initMins,
    pieces: 1,
    pricePerKg: defaultKg,
    targetPrice: "",
    // Studio & channel rates (persisted in localStorage)
    printerPrice: saved.printerPrice ?? printerDef.printerPrice,
    lifespanH: saved.lifespanH ?? 3000,
    watts: saved.watts ?? printerDef.watts,
    kwhRate: saved.kwhRate ?? 0.95,
    maintPerH: saved.maintPerH ?? 0.11,
    failPct: saved.failPct ?? 5,
    hourlyRate: saved.hourlyRate ?? 30,
    prepMin: saved.prepMin ?? 5,
    finishMin: saved.finishMin ?? 10,
    packaging: saved.packaging ?? 2.5,
    marginPct: saved.marginPct ?? 40,
    taxPct: saved.taxPct ?? 0,
    directComm: saved.directComm ?? 0,
    directFixed: saved.directFixed ?? 0,
    shopeeComm: saved.shopeeComm ?? 20,
    shopeeFixed: saved.shopeeFixed ?? 4.0,
    mlComm: saved.mlComm ?? 14,
    mlFixed: saved.mlFixed ?? 6.0,
    mlThreshold: saved.mlThreshold ?? 79,
    // Client quote
    quoteDesc: cleanName,
    quoteQty: 1,
    quoteLead: lang === "pt" ? "3 dias úteis" : "3 business days",
    quoteValidDays: 7,
    quoteChannel: "direct",
  };
  if (initMins === 60) state.hoursPart += 1;

  const details = el("details", "pricing-panel");
  details.open = true;

  // Summary bar with live quick price badge
  const summary = el("summary", "parts-summary");
  const sumLeft = el("span", "parts-summary-left");
  sumLeft.append(
    el("span", "", t("priceTitle")),
    el("span", "parts-count-badge", sourceType === "slice" ? t("priceSrcSlice") : t("priceSrcEst"))
  );
  const sumRight = el("span", "parts-summary-right");
  const sumCostEl = el("span", "");
  const sumPriceEl = el("span", "parts-summary-highlight");
  const toggleGlyph = el("span", "parts-summary-toggle", "−");
  sumRight.append(sumCostEl, sumPriceEl, toggleGlyph);
  summary.append(sumLeft, sumRight);
  details.append(summary);

  details.addEventListener("toggle", () => {
    toggleGlyph.textContent = details.open ? "−" : "+";
  });

  const body = el("div", "pricing-body");

  // Top mode switch (Rápido / Taxas e custos) + button to separate Costs Sheet
  const topBar = el("div", "pricing-topbar");
  const modeSwitch = el("div", "lang-switch");
  const btnQuick = el("button", "lang-btn is-active", t("priceModeQuick"));
  btnQuick.type = "button";
  const btnFull = el("button", "lang-btn", t("priceModeFull"));
  btnFull.type = "button";
  modeSwitch.append(btnQuick, btnFull);

  const topActions = el("div", "pricing-top-actions");
  if (typeof onOpenSheet === "function") {
    const sheetBtn = el("button", "btn btn-secondary btn-sm", t("priceEditRatesBtn"));
    sheetBtn.type = "button";
    sheetBtn.addEventListener("click", () => onOpenSheet());
    topActions.append(sheetBtn);
  }
  const resetBtn = el("button", "parts-mini-link", t("priceResetDefaults"));
  resetBtn.type = "button";
  topActions.append(resetBtn);
  topBar.append(modeSwitch, topActions);
  body.append(topBar);

  // Quick Inputs Grid (Material, Filament R$/kg, Weight, Hours, Min, Target Price)
  const quickGrid = el("div", "pricing-inputs-grid");
  const persistedInputs = new Map();

  function makeNumField(labelText, key, { min = 0, step = "any", placeholder = "", persist = false, isMatPrice = false } = {}) {
    const wrap = el("label", "pricing-field");
    wrap.append(el("span", "pricing-field-label", labelText));
    const inp = document.createElement("input");
    inp.type = "number";
    inp.className = "pricing-input";
    inp.min = String(min);
    inp.step = String(step);
    if (placeholder) inp.placeholder = placeholder;
    inp.value = state[key] === "" ? "" : String(state[key]);
    inp.addEventListener("input", () => {
      state[key] = inp.value === "" ? "" : Number(inp.value);
      if (persist && inp.value !== "") {
        const cur = loadSavedPrefs();
        if (isMatPrice) {
          cur.materialPrices = { ...(cur.materialPrices || {}), [state.material]: Number(inp.value) };
        } else {
          cur[key] = Number(inp.value);
        }
        savePrefs(cur);
      }
      recalc();
    });
    if (persist) persistedInputs.set(key, inp);
    wrap.append(inp);
    return { wrap, inp };
  }

  // Material selector with per-material saved R$/kg
  const matWrap = el("label", "pricing-field");
  matWrap.append(el("span", "pricing-field-label", t("priceMaterial")));
  const matSel = document.createElement("select");
  matSel.className = "pricing-input";
  for (const mKey of Object.keys(MATERIAL_PRICES_BRL)) {
    const opt = document.createElement("option");
    opt.value = mKey;
    opt.textContent = mKey;
    if (mKey === state.material) opt.selected = true;
    matSel.append(opt);
  }
  matWrap.append(matSel);

  const fKg = makeNumField(t("pricePerKg"), "pricePerKg", { min: 0, step: "1", persist: true, isMatPrice: true });
  const fWeight = makeNumField(t("priceWeightG"), "weightG", { min: 0, step: "0.1" });
  const fHours = makeNumField(t("priceHours"), "hoursPart", { min: 0, step: "1" });
  const fMins = makeNumField(t("priceMinutes"), "minsPart", { min: 0, step: "1" });
  const fTarget = makeNumField(t("priceTargetOpt"), "targetPrice", {
    min: 0,
    step: "0.5",
    placeholder: t("priceOptionalPh"),
  });

  matSel.addEventListener("change", () => {
    state.material = matSel.value;
    const cur = loadSavedPrefs();
    const mp = (cur && cur.materialPrices) || {};
    state.pricePerKg = mp[state.material] ?? MATERIAL_PRICES_BRL[state.material] ?? 110;
    fKg.inp.value = String(state.pricePerKg);
    recalc();
  });

  quickGrid.append(matWrap, fKg.wrap, fWeight.wrap, fHours.wrap, fMins.wrap, fTarget.wrap);
  body.append(quickGrid);

  // Inline studio & channel rates grid (collapsed by default; full sheet available via button)
  const fullGrid = el("div", "pricing-full-grid");
  fullGrid.hidden = true;
  fullGrid.append(
    makeNumField(t("priceMarginPct"), "marginPct", { min: 0, step: "1", persist: true }).wrap,
    makeNumField(t("priceTaxPct"), "taxPct", { min: 0, step: "0.5", persist: true }).wrap,
    makeNumField(t("pricePiecesPlate"), "pieces", { min: 1, step: "1" }).wrap,
    makeNumField(t("priceFailPct"), "failPct", { min: 0, step: "1", persist: true }).wrap,
    makeNumField(t("pricePackaging"), "packaging", { min: 0, step: "0.5", persist: true }).wrap,
    makeNumField(t("priceLaborHour"), "hourlyRate", { min: 0, step: "1", persist: true }).wrap,
    makeNumField(t("priceFinishMin"), "finishMin", { min: 0, step: "1", persist: true }).wrap,
    makeNumField(t("pricePrepMin"), "prepMin", { min: 0, step: "1", persist: true }).wrap,
    makeNumField(t("priceKwh"), "kwhRate", { min: 0, step: "0.05", persist: true }).wrap,
    makeNumField(t("priceWatts"), "watts", { min: 0, step: "5", persist: true }).wrap,
    makeNumField(t("pricePrinterVal"), "printerPrice", { min: 0, step: "100", persist: true }).wrap,
    makeNumField(t("priceLifespanH"), "lifespanH", { min: 100, step: "100", persist: true }).wrap,
    makeNumField(t("priceMaintH"), "maintPerH", { min: 0, step: "0.05", persist: true }).wrap,
    makeNumField(t("priceDirectComm"), "directComm", { min: 0, step: "0.5", persist: true }).wrap,
    makeNumField(t("priceDirectFixed"), "directFixed", { min: 0, step: "0.5", persist: true }).wrap,
    makeNumField(t("priceShopeeComm"), "shopeeComm", { min: 0, step: "0.5", persist: true }).wrap,
    makeNumField(t("priceShopeeFixed"), "shopeeFixed", { min: 0, step: "0.5", persist: true }).wrap,
    makeNumField(t("priceMlComm"), "mlComm", { min: 0, step: "0.5", persist: true }).wrap,
    makeNumField(t("priceMlFixed"), "mlFixed", { min: 0, step: "0.5", persist: true }).wrap
  );
  body.append(fullGrid);

  btnQuick.addEventListener("click", () => {
    state.mode = "quick";
    btnQuick.classList.add("is-active");
    btnFull.classList.remove("is-active");
    fullGrid.hidden = true;
  });
  btnFull.addEventListener("click", () => {
    state.mode = "full";
    btnFull.classList.add("is-active");
    btnQuick.classList.remove("is-active");
    fullGrid.hidden = false;
  });

  resetBtn.addEventListener("click", () => {
    try {
      localStorage.removeItem(STUDIO_STORAGE_KEY);
    } catch {
      // ignore
    }
    const defaults = {
      pricePerKg: MATERIAL_PRICES_BRL[state.material] ?? 110,
      printerPrice: printerDef.printerPrice,
      lifespanH: 3000,
      watts: printerDef.watts,
      kwhRate: 0.95,
      maintPerH: 0.11,
      failPct: 5,
      hourlyRate: 30,
      prepMin: 5,
      finishMin: 10,
      packaging: 2.5,
      marginPct: 40,
      taxPct: 0,
      directComm: 0,
      directFixed: 0,
      shopeeComm: 20,
      shopeeFixed: 4.0,
      mlComm: 14,
      mlFixed: 6.0,
    };
    Object.assign(state, defaults);
    for (const [k, inp] of persistedInputs.entries()) {
      if (defaults[k] !== undefined) inp.value = String(defaults[k]);
    }
    recalc();
  });

  // Channel Price Cards (Venda direta, Shopee, Mercado Livre)
  const channelsGrid = el("div", "pricing-channels-grid");
  body.append(channelsGrid);

  // Cost Breakdown + Decision Metrics 2-col row
  const lowerRow = el("div", "pricing-lower-grid");
  const breakdownBox = el("div", "pricing-subcard");
  const decisionBox = el("div", "pricing-subcard");
  lowerRow.append(breakdownBox, decisionBox);
  body.append(lowerRow);

  // Client WhatsApp Quote Generator + Save to Database
  const quoteBox = el("div", "pricing-quote-box");
  const quoteHead = el("div", "pricing-quote-head");
  quoteHead.append(el("strong", "", t("priceQuoteTitle")));

  const quoteActions = el("div", "pricing-quote-actions");
  const saveDbBtn = el("button", "btn btn-primary btn-sm", t("priceSaveOrderBtn"));
  saveDbBtn.type = "button";
  const pdfBtn = el("button", "btn btn-secondary btn-sm", t("priceOfferPdfBtn"));
  pdfBtn.type = "button";
  const sendWaLink = document.createElement("a");
  sendWaLink.className = "btn btn-secondary btn-sm";
  sendWaLink.target = "_blank";
  sendWaLink.rel = "noopener noreferrer";
  sendWaLink.textContent = t("priceSendWaBtn");
  const copyWaBtn = el("button", "btn btn-ghost btn-sm", t("priceCopyWa"));
  copyWaBtn.type = "button";
  quoteActions.append(saveDbBtn, pdfBtn, sendWaLink, copyWaBtn);
  quoteHead.append(quoteActions);

  // Customer picker row (loaded from IndexedDB) + quick new customer inline fields
  const clientRow = el("div", "quote-client-bar");
  const clientSelWrap = el("label", "pricing-field");
  clientSelWrap.append(el("span", "pricing-field-label", t("priceSelectClient")));
  const clientSel = document.createElement("select");
  clientSel.className = "pricing-input";
  clientSelWrap.append(clientSel);

  const quickNameWrap = el("label", "pricing-field");
  quickNameWrap.hidden = true;
  quickNameWrap.append(el("span", "pricing-field-label", t("crmFieldName")));
  const quickNameInp = document.createElement("input");
  quickNameInp.type = "text";
  quickNameInp.className = "pricing-input";
  quickNameInp.placeholder = "Ex: Maria Souza";
  quickNameWrap.append(quickNameInp);

  const quickWaWrap = el("label", "pricing-field");
  quickWaWrap.hidden = true;
  quickWaWrap.append(el("span", "pricing-field-label", t("crmFieldWhatsapp")));
  const quickWaInp = document.createElement("input");
  quickWaInp.type = "text";
  quickWaInp.className = "pricing-input";
  quickWaInp.placeholder = "(11) 99999-9999";
  quickWaWrap.append(quickWaInp);

  const saveStatusRow = el("div", "quote-save-status");
  saveStatusRow.hidden = true;

  let loadedCustomers = [];
  async function populateClients(selectId = "") {
    try {
      loadedCustomers = await listCustomers();
    } catch {
      loadedCustomers = [];
    }
    clientSel.replaceChildren();
    const walkOpt = document.createElement("option");
    walkOpt.value = "";
    walkOpt.textContent = t("priceWalkInClient");
    clientSel.append(walkOpt);
    for (const c of loadedCustomers) {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = c.whatsapp ? `${c.name} (${c.whatsapp})` : c.name;
      clientSel.append(opt);
    }
    const newOpt = document.createElement("option");
    newOpt.value = "__new__";
    newOpt.textContent = t("priceQuickNewClient");
    clientSel.append(newOpt);
    if (selectId) clientSel.value = selectId;
    const isNew = clientSel.value === "__new__";
    quickNameWrap.hidden = !isNew;
    quickWaWrap.hidden = !isNew;
    updateWaHref();
  }

  clientSel.addEventListener("change", () => {
    const isNew = clientSel.value === "__new__";
    quickNameWrap.hidden = !isNew;
    quickWaWrap.hidden = !isNew;
    updateWaHref();
  });
  quickWaInp.addEventListener("input", () => updateWaHref());

  clientRow.append(clientSelWrap, quickNameWrap, quickWaWrap);

  // Optional inventory spool selector (auto-fills R$/kg & links for auto-deduct)
  const spoolRow = el("div", "quote-spool-bar");
  const spoolSelWrap = el("label", "pricing-field");
  spoolSelWrap.append(el("span", "pricing-field-label", t("priceSelectSpool")));
  const spoolSel = document.createElement("select");
  spoolSel.className = "pricing-input";
  spoolSelWrap.append(spoolSel);
  const spoolWarnEl = el("div", "spool-low-warn");
  spoolWarnEl.hidden = true;
  spoolRow.append(spoolSelWrap, spoolWarnEl);

  let loadedSpools = [];
  function checkSpoolStock() {
    const sp = loadedSpools.find((s) => s.id === spoolSel.value);
    if (!sp) {
      spoolWarnEl.hidden = true;
      return;
    }
    const need = (Number(state.weightG) || 0) * Math.max(1, Number(state.quoteQty) || 1);
    const rem = Number(sp.remainingG) || 0;
    if (need > rem) {
      spoolWarnEl.textContent = t("priceSpoolLowWarn", { rem: rem.toFixed(0), need: need.toFixed(0) });
      spoolWarnEl.hidden = false;
    } else {
      spoolWarnEl.hidden = true;
    }
  }

  async function populateSpools() {
    try {
      loadedSpools = await listSpools();
    } catch {
      loadedSpools = [];
    }
    spoolSel.replaceChildren();
    const noneOpt = document.createElement("option");
    noneOpt.value = "";
    noneOpt.textContent = t("priceNoSpool");
    spoolSel.append(noneOpt);
    for (const sp of loadedSpools) {
      const opt = document.createElement("option");
      opt.value = sp.id;
      opt.textContent = `${sp.material} · ${sp.brand} ${sp.colorName} (${Number(sp.remainingG || 0).toFixed(0)}g · R$ ${sp.pricePerKg}/kg)`;
      spoolSel.append(opt);
    }
    checkSpoolStock();
  }

  spoolSel.addEventListener("change", () => {
    const sp = loadedSpools.find((s) => s.id === spoolSel.value);
    if (sp) {
      if (sp.pricePerKg > 0) {
        state.pricePerKg = Number(sp.pricePerKg);
        fKg.inp.value = String(state.pricePerKg);
      }
      recalc();
    }
    checkSpoolStock();
  });
  populateSpools();

  const quoteInputs = el("div", "pricing-quote-inputs");
  const qDescWrap = el("label", "pricing-field");
  qDescWrap.append(el("span", "pricing-field-label", t("priceQuoteDesc")));
  const qDescInp = document.createElement("input");
  qDescInp.type = "text";
  qDescInp.className = "pricing-input";
  qDescInp.value = state.quoteDesc;
  qDescInp.addEventListener("input", () => {
    state.quoteDesc = qDescInp.value;
    recalc();
  });
  qDescWrap.append(qDescInp);

  const qQtyWrap = makeNumField(t("priceQuoteQty"), "quoteQty", { min: 1, step: "1" }).wrap;

  const qLeadWrap = el("label", "pricing-field");
  qLeadWrap.append(el("span", "pricing-field-label", t("priceQuoteLead")));
  const qLeadInp = document.createElement("input");
  qLeadInp.type = "text";
  qLeadInp.className = "pricing-input";
  qLeadInp.value = state.quoteLead;
  qLeadInp.addEventListener("input", () => {
    state.quoteLead = qLeadInp.value;
    recalc();
  });
  qLeadWrap.append(qLeadInp);

  const qChanWrap = el("label", "pricing-field");
  qChanWrap.append(el("span", "pricing-field-label", t("priceQuoteChan")));
  const qChanSel = document.createElement("select");
  qChanSel.className = "pricing-input";
  for (const ch of DEFAULT_CHANNELS) {
    const opt = document.createElement("option");
    opt.value = ch.id;
    opt.textContent = lang === "pt" ? ch.labelPt : ch.labelEn;
    qChanSel.append(opt);
  }
  qChanSel.addEventListener("change", () => {
    state.quoteChannel = qChanSel.value;
    recalc();
  });
  qChanWrap.append(qChanSel);

  quoteInputs.append(qDescWrap, qQtyWrap, qLeadWrap, qChanWrap);
  const quotePreview = el("pre", "pricing-quote-preview");
  quoteBox.append(quoteHead, clientRow, spoolRow, quoteInputs, saveStatusRow, quotePreview);
  body.append(quoteBox);

  let latestQuoteText = "";
  let latestCalcSummary = null;

  function activeCustomerPhone() {
    if (clientSel.value === "__new__") return quickWaInp.value.trim();
    const found = loadedCustomers.find((c) => c.id === clientSel.value);
    return (found && found.whatsapp) || "";
  }

  function updateWaHref() {
    sendWaLink.href = buildWhatsAppUrl(activeCustomerPhone(), latestQuoteText);
  }

  copyWaBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(latestQuoteText);
      copyWaBtn.textContent = t("btnCopied");
      setTimeout(() => {
        copyWaBtn.textContent = t("priceCopyWa");
      }, 1600);
    } catch {
      copyWaBtn.textContent = t("btnCopyFailed");
    }
  });

  pdfBtn.addEventListener("click", () => {
    if (!latestCalcSummary) return;
    const found = loadedCustomers.find((c) => c.id === clientSel.value);
    const isNew = clientSel.value === "__new__";
    openCommercialOfferPdf({
      customerName: isNew
        ? quickNameInp.value.trim() || "Cliente"
        : (found && found.name) || "Cliente",
      customerWhatsapp: isNew ? quickWaInp.value.trim() : (found && found.whatsapp) || "",
      customerEmail: (found && found.email) || "",
      customerAddress: (found && found.address) || "",
      filename: String(filename || ""),
      description: state.quoteDesc || cleanName,
      material: state.material,
      weightG: state.weightG,
      hours: latestCalcSummary.totalHours,
      qty: latestCalcSummary.qty,
      channel: state.quoteChannel,
      priceUnit: latestCalcSummary.priceUnit,
      total: latestCalcSummary.total,
      leadTime: state.quoteLead,
      validDays: state.quoteValidDays,
      previewDataUrl,
    });
  });

  saveDbBtn.addEventListener("click", async () => {
    if (!latestCalcSummary) return;
    let customerId = clientSel.value;
    let customerName = t("priceWalkInClient");
    let customerWhatsapp = "";

    if (customerId === "__new__") {
      const newName = quickNameInp.value.trim();
      if (!newName) {
        quickNameInp.focus();
        return;
      }
      const created = await saveCustomer({
        name: newName,
        whatsapp: quickWaInp.value.trim(),
      });
      customerId = created.id;
      customerName = created.name;
      customerWhatsapp = created.whatsapp;
      quickNameInp.value = "";
      quickWaInp.value = "";
      await populateClients(created.id);
    } else if (customerId) {
      const found = loadedCustomers.find((c) => c.id === customerId);
      if (found) {
        customerName = found.name;
        customerWhatsapp = found.whatsapp || "";
      }
    }

    const linkedSpool = loadedSpools.find((s) => s.id === spoolSel.value);
    await saveOrder({
      customerId,
      customerName,
      customerWhatsapp,
      filename: String(filename || ""),
      description: state.quoteDesc || cleanName,
      material: state.material,
      weightG: state.weightG,
      hours: latestCalcSummary.totalHours,
      qty: latestCalcSummary.qty,
      channel: state.quoteChannel,
      costUnit: latestCalcSummary.costUnit,
      priceUnit: latestCalcSummary.priceUnit,
      total: latestCalcSummary.total,
      profitTotal: latestCalcSummary.profitTotal,
      status: "quote",
      spoolId: linkedSpool ? linkedSpool.id : "",
      spoolLabel: linkedSpool ? `${linkedSpool.brand} ${linkedSpool.colorName}` : "",
      leadTime: state.quoteLead,
      quoteText: latestQuoteText,
    });

    saveStatusRow.replaceChildren();
    saveStatusRow.append(el("span", "status-tag status-tag--ok", t("priceOrderSaved")));
    if (typeof onOpenCrm === "function") {
      const viewBtn = el("button", "parts-mini-link", t("priceViewOrdersBtn"));
      viewBtn.type = "button";
      viewBtn.addEventListener("click", () => onOpenCrm());
      saveStatusRow.append(viewBtn);
    }
    saveStatusRow.hidden = false;
  });

  populateClients();

  function recalc() {
    const totalHours = Math.max(0, (Number(state.hoursPart) || 0) + (Number(state.minsPart) || 0) / 60);
    const channelDefs = [
      {
        id: "direct",
        labelPt: "Venda direta (Pix)",
        labelEn: "Direct sale (Pix)",
        commissionPct: state.directComm,
        fixedFee: state.directFixed,
      },
      { id: "shopee", labelPt: "Shopee", labelEn: "Shopee", commissionPct: state.shopeeComm, fixedFee: state.shopeeFixed },
      {
        id: "ml",
        labelPt: "Mercado Livre Clássico",
        labelEn: "Mercado Livre Classic",
        commissionPct: state.mlComm,
        fixedFee: state.mlFixed,
        fixedFeeThreshold: state.mlThreshold,
      },
    ];

    const res = calculatePrintCost({
      pieces: state.pieces,
      weightG: state.weightG,
      hours: totalHours,
      pricePerKg: state.pricePerKg,
      watts: state.watts,
      kwhRate: state.kwhRate,
      printerPrice: state.printerPrice,
      lifespanH: state.lifespanH,
      maintPerH: state.maintPerH,
      failPct: state.failPct,
      hourlyRate: state.hourlyRate,
      prepMin: state.prepMin,
      finishMin: state.finishMin,
      packaging: state.packaging,
      marginPct: state.marginPct,
      taxPct: state.taxPct,
      targetPrice: state.targetPrice === "" ? null : Number(state.targetPrice),
      qty: state.quoteQty,
      channels: channelDefs,
    });

    const direct = res.channels[0];
    sumCostEl.textContent = `${t("priceCostPiece")}: ${fmtBRL(res.costPerPiece, lang)}`;
    sumPriceEl.textContent = `${t("priceSuggested")}: ${fmtBRL(direct.activePrice, lang)}`;

    // Render 3 channel cards
    channelsGrid.replaceChildren();
    for (const ch of res.channels) {
      const card = el("div", `price-ch-card${ch.id === "direct" ? " price-ch-card--primary" : ""}`);
      card.append(el("div", "price-ch-name", lang === "pt" ? ch.labelPt : ch.labelEn));
      const mainVal = el("div", "price-ch-main", fmtBRL(ch.activePrice, lang));
      card.append(mainVal);
      const rows = [
        [t("priceChFees"), fmtBRL(ch.fees, lang)],
        [t("priceChTax"), fmtBRL(ch.taxVal, lang)],
        [t("priceChProfit"), `${fmtBRL(ch.profit, lang)} (${ch.netMarginPct.toFixed(0)}%)`],
        [t("priceChMin"), fmtBRL(ch.minPrice, lang)],
      ];
      const dl = el("dl", "price-ch-dl");
      for (const [k, v] of rows) {
        const rowDiv = el("div", "price-ch-row");
        rowDiv.append(el("dt", "", k), el("dd", ch.profit < 0 && k === t("priceChProfit") ? "is-neg" : "", v));
        dl.append(rowDiv);
      }
      card.append(dl);
      channelsGrid.append(card);
    }

    // Cost breakdown
    breakdownBox.replaceChildren();
    breakdownBox.append(
      el("div", "pricing-subcard-title", `${t("priceBreakdownTitle")} · ${fmtBRL(res.costPerPiece, lang)}`)
    );
    const bItems = [
      [t("priceBreakMat"), res.breakdown.material],
      [t("priceBreakEnergy"), res.breakdown.energy],
      [t("priceBreakMachine"), res.breakdown.machine],
      [t("priceBreakFail"), res.breakdown.failures],
      [t("priceBreakLabor"), res.breakdown.labor],
      [t("priceBreakPack"), res.breakdown.packaging],
    ];
    const bList = el("div", "pricing-break-list");
    for (const [label, val] of bItems) {
      const pct = res.costPerPiece > 0 ? Math.round((val / res.costPerPiece) * 100) : 0;
      const item = el("div", "pricing-break-row");
      item.append(
        el("span", "", label),
        el("span", "pricing-break-val", `${fmtBRL(val, lang)} (${pct}%)`)
      );
      bList.append(item);
    }
    breakdownBox.append(bList);

    // Decision metrics
    decisionBox.replaceChildren();
    decisionBox.append(el("div", "pricing-subcard-title", t("priceDecisionTitle")));
    const dList = el("div", "pricing-break-list");
    const dItems = [
      [t("priceProfitHour"), `${fmtBRL(res.decision.profitPerHour, lang)}/h`],
      [
        t("pricePayback"),
        res.decision.piecesToPayPrinter != null ? `${res.decision.piecesToPayPrinter} un.` : "—",
      ],
      [t("priceOrderTotal", { q: res.decision.qty }), fmtBRL(res.decision.orderTotal, lang)],
    ];
    for (const [label, val] of dItems) {
      const item = el("div", "pricing-break-row");
      item.append(el("span", "", label), el("span", "pricing-break-val", val));
      dList.append(item);
    }
    decisionBox.append(dList);

    // WhatsApp Quote Preview
    const qCh = res.channels.find((c) => c.id === state.quoteChannel) || direct;
    const qtySafe = Math.max(1, Number(state.quoteQty) || 1);
    const unitPrice = qCh.activePrice;
    const totalQuote = unitPrice * qtySafe;
    latestCalcSummary = {
      totalHours,
      qty: qtySafe,
      costUnit: res.costPerPiece,
      priceUnit: unitPrice,
      total: totalQuote,
      profitTotal: qCh.profit * qtySafe,
    };
    if (lang === "pt") {
      latestQuoteText = [
        `*Orçamento — Sala de Máquinas 3D*`,
        `Peça: ${state.quoteDesc || cleanName}`,
        `Material: ${state.material}`,
        `Quantidade: ${qtySafe} un.`,
        `Preço unitário: ${fmtBRL(unitPrice, "pt")}`,
        `Total: *${fmtBRL(totalQuote, "pt")}*`,
        state.quoteLead ? `Prazo de entrega: ${state.quoteLead}` : null,
        `Validade do orçamento: ${state.quoteValidDays} dias`,
      ]
        .filter(Boolean)
        .join("\n");
    } else {
      latestQuoteText = [
        `*Quote — Sala de Máquinas 3D*`,
        `Part: ${state.quoteDesc || cleanName}`,
        `Material: ${state.material}`,
        `Quantity: ${qtySafe}`,
        `Unit price: ${fmtBRL(unitPrice, "en")}`,
        `Total: *${fmtBRL(totalQuote, "en")}*`,
        state.quoteLead ? `Lead time: ${state.quoteLead}` : null,
        `Valid for: ${state.quoteValidDays} days`,
      ]
        .filter(Boolean)
        .join("\n");
    }
    quotePreview.textContent = latestQuoteText;
    updateWaHref();
  }

  recalc();
  details.append(body);
  return details;
}

/**
 * Build the dedicated separate Costs, Filaments & Rates Sheet view.
 * Changes persist immediately to localStorage and notify `onChange()` so all
 * pricing cards across the app stay in sync.
 */
export function buildCostsSheet({ t, getLang, onBack, onChange }) {
  const lang = getLang();
  const saved = loadSavedPrefs();
  const matPrices = { ...MATERIAL_PRICES_BRL, ...((saved && saved.materialPrices) || {}) };

  const cfg = {
    printerPrice: saved.printerPrice ?? 3500,
    lifespanH: saved.lifespanH ?? 3000,
    watts: saved.watts ?? 110,
    kwhRate: saved.kwhRate ?? 0.95,
    maintPerH: saved.maintPerH ?? 0.11,
    marginPct: saved.marginPct ?? 40,
    taxPct: saved.taxPct ?? 0,
    failPct: saved.failPct ?? 5,
    hourlyRate: saved.hourlyRate ?? 30,
    prepMin: saved.prepMin ?? 5,
    finishMin: saved.finishMin ?? 10,
    packaging: saved.packaging ?? 2.5,
    directComm: saved.directComm ?? 0,
    directFixed: saved.directFixed ?? 0,
    shopeeComm: saved.shopeeComm ?? 20,
    shopeeFixed: saved.shopeeFixed ?? 4.0,
    mlComm: saved.mlComm ?? 14,
    mlFixed: saved.mlFixed ?? 6.0,
    mlThreshold: saved.mlThreshold ?? 79,
    studioName: saved.studioName ?? "Sala de Máquinas 3D",
    studioWhatsapp: saved.studioWhatsapp ?? "",
    studioEmail: saved.studioEmail ?? "",
    studioPix: saved.studioPix ?? "",
    studioPaymentTerms:
      saved.studioPaymentTerms ?? "50% na aprovação do orçamento e 50% na entrega (Pix ou cartão).",
  };

  const root = el("div", "sheet-wrap");

  // Header
  const header = el("div", "sheet-header");
  const headLeft = el("div", "sheet-head-left");
  const backBtn = el("button", "btn btn-secondary btn-sm", t("sheetBack"));
  backBtn.type = "button";
  backBtn.addEventListener("click", () => {
    if (typeof onBack === "function") onBack();
  });
  const titleEl = el("h1", "sheet-title", t("sheetTitle"));
  const subEl = el("p", "sheet-sub", t("sheetSub"));
  headLeft.append(backBtn, titleEl, subEl);

  const headRight = el("div", "sheet-head-right");
  const savedBadge = el("span", "status-tag status-tag--ok", t("sheetSaved"));
  const resetBtn = el("button", "btn btn-ghost btn-sm", t("priceResetDefaults"));
  resetBtn.type = "button";
  headRight.append(savedBadge, resetBtn);
  header.append(headLeft, headRight);
  root.append(header);

  const persistAll = () => {
    savePrefs({ ...cfg, materialPrices: { ...matPrices } });
    updateMachineRate();
    if (typeof onChange === "function") onChange();
  };

  const grid = el("div", "sheet-grid");

  // 1. Filaments Table Card
  const filCard = el("section", "sheet-card");
  filCard.append(el("h2", "sheet-card-title", t("sheetSecFilaments")));
  const filTable = el("table", "sheet-table");
  const filThead = document.createElement("thead");
  const filHrow = document.createElement("tr");
  filHrow.append(el("th", "", t("sheetColMaterial")), el("th", "", t("sheetColPriceKg")));
  filThead.append(filHrow);
  filTable.append(filThead);

  const filTbody = document.createElement("tbody");
  const filInputs = new Map();
  for (const mKey of Object.keys(MATERIAL_PRICES_BRL)) {
    const tr = document.createElement("tr");
    const tdName = el("td", "sheet-mat-name", mKey);
    const tdInp = document.createElement("td");
    const inp = document.createElement("input");
    inp.type = "number";
    inp.className = "pricing-input sheet-num-input";
    inp.min = "0";
    inp.step = "1";
    inp.value = String(matPrices[mKey]);
    inp.addEventListener("input", () => {
      matPrices[mKey] = Math.max(0, Number(inp.value) || 0);
      persistAll();
    });
    filInputs.set(mKey, inp);
    tdInp.append(inp);
    tr.append(tdName, tdInp);
    filTbody.append(tr);
  }
  filTable.append(filTbody);
  filCard.append(filTable);

  // Helper for key-value config cards
  const cfgInputs = new Map();
  function makeSheetField(labelText, key, step = "any", min = 0) {
    const row = el("label", "sheet-field-row");
    row.append(el("span", "sheet-field-label", labelText));
    const inp = document.createElement("input");
    inp.type = "number";
    inp.className = "pricing-input sheet-num-input";
    inp.min = String(min);
    inp.step = String(step);
    inp.value = String(cfg[key]);
    inp.addEventListener("input", () => {
      cfg[key] = Math.max(min, Number(inp.value) || 0);
      persistAll();
    });
    cfgInputs.set(key, inp);
    row.append(inp);
    return row;
  }

  // 2. Printer & Electricity Card
  const printerCard = el("section", "sheet-card");
  printerCard.append(el("h2", "sheet-card-title", t("sheetSecPrinter")));
  const printerList = el("div", "sheet-fields-list");
  printerList.append(
    makeSheetField(t("pricePrinterVal"), "printerPrice", "100", 0),
    makeSheetField(t("priceLifespanH"), "lifespanH", "100", 100),
    makeSheetField(t("priceWatts"), "watts", "5", 0),
    makeSheetField(t("priceKwh"), "kwhRate", "0.05", 0),
    makeSheetField(t("priceMaintH"), "maintPerH", "0.05", 0)
  );
  const machineSummary = el("div", "sheet-computed-row");
  const machineLabel = el("span", "", t("sheetMachineHour"));
  const machineVal = el("strong", "sheet-computed-val", "");
  machineSummary.append(machineLabel, machineVal);
  printerCard.append(printerList, machineSummary);

  function updateMachineRate() {
    const wearPerH = cfg.printerPrice / Math.max(1, cfg.lifespanH) + cfg.maintPerH;
    const energyPerH = (cfg.watts / 1000) * cfg.kwhRate;
    machineVal.textContent = `${fmtBRL(wearPerH + energyPerH, lang)}/h`;
  }
  updateMachineRate();

  // 3. Production, Labor & Margin Card
  const prodCard = el("section", "sheet-card");
  prodCard.append(el("h2", "sheet-card-title", t("sheetSecProduction")));
  const prodList = el("div", "sheet-fields-list");
  prodList.append(
    makeSheetField(t("priceMarginPct"), "marginPct", "1", 0),
    makeSheetField(t("priceTaxPct"), "taxPct", "0.5", 0),
    makeSheetField(t("priceFailPct"), "failPct", "1", 0),
    makeSheetField(t("priceLaborHour"), "hourlyRate", "1", 0),
    makeSheetField(t("pricePrepMin"), "prepMin", "1", 0),
    makeSheetField(t("priceFinishMin"), "finishMin", "1", 0),
    makeSheetField(t("pricePackaging"), "packaging", "0.5", 0)
  );
  prodCard.append(prodList);

  // 4. Sales Channel Fees Table Card
  const chanCard = el("section", "sheet-card sheet-card--wide");
  chanCard.append(el("h2", "sheet-card-title", t("sheetSecChannels")));
  const chanTable = el("table", "sheet-table");
  const chanThead = document.createElement("thead");
  const chanHrow = document.createElement("tr");
  for (const h of [t("sheetColChannel"), t("sheetColComm"), t("sheetColFixed"), t("sheetColThreshold")]) {
    chanHrow.append(el("th", "", h));
  }
  chanThead.append(chanHrow);
  chanTable.append(chanThead);

  const chanTbody = document.createElement("tbody");
  const channelRows = [
    { name: lang === "pt" ? "Venda direta (Pix / Cartão)" : "Direct sale (Pix / Card)", comm: "directComm", fixed: "directFixed", thresh: null },
    { name: "Shopee", comm: "shopeeComm", fixed: "shopeeFixed", thresh: null },
    { name: lang === "pt" ? "Mercado Livre Clássico" : "Mercado Livre Classic", comm: "mlComm", fixed: "mlFixed", thresh: "mlThreshold" },
  ];
  for (const rowDef of channelRows) {
    const tr = document.createElement("tr");
    tr.append(el("td", "sheet-mat-name", rowDef.name));
    for (const k of [rowDef.comm, rowDef.fixed, rowDef.thresh]) {
      const td = document.createElement("td");
      if (k) {
        const inp = document.createElement("input");
        inp.type = "number";
        inp.className = "pricing-input sheet-num-input";
        inp.min = "0";
        inp.step = "0.5";
        inp.value = String(cfg[k]);
        inp.addEventListener("input", () => {
          cfg[k] = Math.max(0, Number(inp.value) || 0);
          persistAll();
        });
        cfgInputs.set(k, inp);
        td.append(inp);
      } else {
        td.append(el("span", "sheet-dash", "—"));
      }
      tr.append(td);
    }
    chanTbody.append(tr);
  }
  chanTable.append(chanTbody);
  chanCard.append(chanTable);

  // 5. Studio Identity & Pix Card (used on Commercial Offer PDF)
  const studioCard = el("section", "sheet-card sheet-card--wide");
  studioCard.append(el("h2", "sheet-card-title", t("sheetSecStudio")));
  const studioGrid = el("div", "crm-form-grid");
  function makeTextSheetField(labelText, key, placeholder = "") {
    const lbl = el("label", "pricing-field");
    lbl.append(el("span", "pricing-field-label", labelText));
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "pricing-input";
    inp.placeholder = placeholder;
    inp.value = String(cfg[key] || "");
    inp.addEventListener("input", () => {
      cfg[key] = inp.value;
      persistAll();
    });
    cfgInputs.set(key, inp);
    lbl.append(inp);
    return lbl;
  }
  studioGrid.append(
    makeTextSheetField(t("sheetStudioName"), "studioName", "Sala de Máquinas 3D"),
    makeTextSheetField(t("sheetStudioWa"), "studioWhatsapp", "(11) 99999-9999"),
    makeTextSheetField(t("sheetStudioEmail"), "studioEmail", "contato@salademaquinas3d.com.br"),
    makeTextSheetField(t("sheetStudioPix"), "studioPix", "CNPJ, e-mail ou telefone Pix"),
    makeTextSheetField(t("sheetStudioTerms"), "studioPaymentTerms", "50% na aprovação e 50% na entrega")
  );
  studioCard.append(studioGrid);

  grid.append(filCard, printerCard, prodCard, chanCard, studioCard);
  root.append(grid);

  resetBtn.addEventListener("click", () => {
    try {
      localStorage.removeItem(STUDIO_STORAGE_KEY);
    } catch {
      // ignore
    }
    const defaults = {
      printerPrice: 3500,
      lifespanH: 3000,
      watts: 110,
      kwhRate: 0.95,
      maintPerH: 0.11,
      marginPct: 40,
      taxPct: 0,
      failPct: 5,
      hourlyRate: 30,
      prepMin: 5,
      finishMin: 10,
      packaging: 2.5,
      directComm: 0,
      directFixed: 0,
      shopeeComm: 20,
      shopeeFixed: 4.0,
      mlComm: 14,
      mlFixed: 6.0,
      mlThreshold: 79,
    };
    Object.assign(cfg, defaults);
    Object.assign(matPrices, MATERIAL_PRICES_BRL);
    for (const [k, inp] of cfgInputs.entries()) {
      if (defaults[k] !== undefined) inp.value = String(defaults[k]);
    }
    for (const [m, inp] of filInputs.entries()) {
      inp.value = String(MATERIAL_PRICES_BRL[m]);
    }
    updateMachineRate();
    if (typeof onChange === "function") onChange();
  });

  return root;
}
