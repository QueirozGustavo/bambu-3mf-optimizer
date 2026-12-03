/**
 * Filament Spool Inventory Tracker view (web/spools.js).
 * Tracks spools by brand, material, color, remaining grams, low-stock alerts,
 * quick +/- gram adjustments, and Excel CSV export.
 */

import {
  deductSpoolGrams,
  deleteSpool,
  exportSpoolsCsv,
  listSpools,
  saveSpool,
} from "./db.js";

const SPOOL_MATERIALS = ["PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC", "PVA", "HIPS"];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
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

function downloadTextFile(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function buildSpoolsView({ t, getLang, onBack, onDataChanged }) {
  const lang = getLang();
  const root = el("div", "sheet-wrap spools-wrap");

  const state = {
    spools: [],
    matFilter: "all",
    lowOnly: false,
    search: "",
    editing: null,
  };

  // Header
  const header = el("div", "sheet-header");
  const headLeft = el("div", "sheet-head-left");
  const backBtn = el("button", "btn btn-secondary btn-sm", t("sheetBack"));
  backBtn.type = "button";
  backBtn.addEventListener("click", () => {
    if (typeof onBack === "function") onBack();
  });
  headLeft.append(backBtn, el("h1", "sheet-title", t("spoolsTitle")), el("p", "sheet-sub", t("spoolsSub")));

  const headRight = el("div", "sheet-head-right");
  const btnCsv = el("button", "btn btn-secondary btn-sm", t("crmExportCsv"));
  btnCsv.type = "button";
  const feedback = el("span", "crm-feedback");
  headRight.append(btnCsv);
  header.append(headLeft, headRight);
  root.append(header);

  const kpiStrip = el("div", "crm-kpi-grid spools-kpi-grid");
  root.append(kpiStrip);

  const formMount = el("div", "");
  const listMount = el("div", "crm-section");
  root.append(formMount, listMount);

  function showToast(msg) {
    feedback.textContent = msg;
    setTimeout(() => {
      if (feedback.textContent === msg) feedback.textContent = "";
    }, 2600);
  }

  btnCsv.addEventListener("click", async () => {
    const dateTag = new Date().toISOString().slice(0, 10);
    const csv = await exportSpoolsCsv();
    downloadTextFile(`estoque_filamentos_${dateTag}.csv`, csv, "text/csv;charset=utf-8");
    showToast(t("crmExported"));
  });

  function renderKpis() {
    kpiStrip.replaceChildren();
    const totalG = state.spools.reduce((s, sp) => s + (Number(sp.remainingG) || 0), 0);
    const totalVal = state.spools.reduce(
      (s, sp) => s + ((Number(sp.remainingG) || 0) / 1000) * (Number(sp.pricePerKg) || 0),
      0
    );
    const lowCount = state.spools.filter((sp) => (Number(sp.remainingG) || 0) <= (Number(sp.lowStockG) || 200)).length;

    const kpis = [
      [t("spoolsKpiCount"), String(state.spools.length)],
      [t("spoolsKpiTotalKg"), `${(totalG / 1000).toFixed(2)} kg`],
      [t("spoolsKpiValue"), fmtBRL(totalVal, lang)],
      [t("spoolsKpiLow"), String(lowCount)],
    ];
    for (const [label, val] of kpis) {
      const box = el("div", "crm-kpi-card");
      box.append(el("span", "crm-kpi-label", label), el("strong", "crm-kpi-val", val));
      kpiStrip.append(box);
    }
  }

  function renderForm() {
    const editing = state.editing;
    const form = el("form", "sheet-card crm-form-card");
    form.append(el("h2", "sheet-card-title", editing ? t("spoolsEditTitle") : t("spoolsAddTitle")));

    const grid = el("div", "spools-form-grid");

    function makeField(labelText, type, value, placeholder = "", attrs = {}) {
      const lbl = el("label", "pricing-field");
      lbl.append(el("span", "pricing-field-label", labelText));
      const inp = document.createElement("input");
      inp.type = type;
      inp.className = type === "color" ? "pricing-input spool-color-input" : "pricing-input";
      inp.value = String(value ?? "");
      if (placeholder) inp.placeholder = placeholder;
      for (const [k, v] of Object.entries(attrs)) inp.setAttribute(k, String(v));
      lbl.append(inp);
      return { lbl, inp };
    }

    const fBrand = makeField(t("spoolsBrand"), "text", editing ? editing.brand : "Bambu Lab", "Bambu Lab, Voolt3D…");

    const matWrap = el("label", "pricing-field");
    matWrap.append(el("span", "pricing-field-label", t("priceMaterial")));
    const matSel = document.createElement("select");
    matSel.className = "pricing-input";
    for (const m of SPOOL_MATERIALS) {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      if (m === (editing ? editing.material : "PLA")) opt.selected = true;
      matSel.append(opt);
    }
    matWrap.append(matSel);

    const fColorName = makeField(
      t("spoolsColorName"),
      "text",
      editing ? editing.colorName : "",
      "Ex: Verde Petróleo, Preto Fosco",
      { required: "true" }
    );
    const fColorHex = makeField(t("spoolsColorHex"), "color", editing ? editing.colorHex : "#1C5F67");
    const fInitG = makeField(t("spoolsInitG"), "number", editing ? editing.initialG : 1000, "", { min: 50, step: 50 });
    const fRemG = makeField(t("spoolsRemG"), "number", editing ? editing.remainingG : 1000, "", { min: 0, step: 1 });
    const fPrice = makeField(t("pricePerKg"), "number", editing ? editing.pricePerKg : 110, "", { min: 0, step: 1 });
    const fLow = makeField(t("spoolsLowG"), "number", editing ? editing.lowStockG : 200, "", { min: 0, step: 10 });

    grid.append(fBrand.lbl, matWrap, fColorName.lbl, fColorHex.lbl, fInitG.lbl, fRemG.lbl, fPrice.lbl, fLow.lbl);
    form.append(grid);

    const actions = el("div", "crm-form-actions");
    const submitBtn = el("button", "btn btn-primary btn-sm", editing ? t("spoolsUpdateBtn") : t("spoolsSaveBtn"));
    submitBtn.type = "submit";
    actions.append(submitBtn, feedback);
    if (editing) {
      const cancelBtn = el("button", "btn btn-ghost btn-sm", t("crmCancelEdit"));
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", () => {
        state.editing = null;
        renderForm();
      });
      actions.append(cancelBtn);
    }
    form.append(actions);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!fColorName.inp.value.trim()) return;
      await saveSpool({
        id: editing ? editing.id : undefined,
        createdAt: editing ? editing.createdAt : undefined,
        brand: fBrand.inp.value,
        material: matSel.value,
        colorName: fColorName.inp.value,
        colorHex: fColorHex.inp.value,
        initialG: Number(fInitG.inp.value) || 1000,
        remainingG: Number(fRemG.inp.value) || 0,
        pricePerKg: Number(fPrice.inp.value) || 110,
        lowStockG: Number(fLow.inp.value) || 200,
      });
      state.editing = null;
      showToast(t("spoolsSaved"));
      await reload();
      if (typeof onDataChanged === "function") onDataChanged();
    });

    formMount.replaceChildren(form);
  }

  function renderList() {
    listMount.replaceChildren();

    // Filter toolbar
    const filterRow = el("div", "crm-toolbar");
    const pills = el("div", "crm-filter-pills");
    const presentMats = ["all", ...new Set(state.spools.map((s) => s.material))];
    for (const m of presentMats) {
      const pill = el(
        "button",
        `cat-pill${state.matFilter === m ? " is-active" : ""}`,
        m === "all" ? t("crmFilterAll") : m
      );
      pill.type = "button";
      pill.addEventListener("click", () => {
        state.matFilter = m;
        renderList();
      });
      pills.append(pill);
    }

    const lowLabel = el("label", "option-toggle");
    const lowCb = document.createElement("input");
    lowCb.type = "checkbox";
    lowCb.checked = state.lowOnly;
    lowCb.addEventListener("change", () => {
      state.lowOnly = lowCb.checked;
      renderList();
    });
    lowLabel.append(lowCb, el("span", "", t("spoolsLowOnly")));

    const searchInp = document.createElement("input");
    searchInp.type = "search";
    searchInp.className = "pricing-input crm-search-input";
    searchInp.placeholder = t("spoolsSearchPh");
    searchInp.value = state.search;
    searchInp.addEventListener("input", () => {
      state.search = searchInp.value.trim().toLowerCase();
      renderList();
    });

    filterRow.append(pills, lowLabel, searchInp);
    listMount.append(filterRow);

    const filtered = state.spools.filter((s) => {
      if (state.matFilter !== "all" && s.material !== state.matFilter) return false;
      if (state.lowOnly && (Number(s.remainingG) || 0) > (Number(s.lowStockG) || 200)) return false;
      if (!state.search) return true;
      return `${s.brand} ${s.material} ${s.colorName} ${s.colorHex}`.toLowerCase().includes(state.search);
    });

    if (filtered.length === 0) {
      listMount.append(el("div", "crm-empty", t("spoolsEmpty")));
      return;
    }

    const grid = el("div", "spools-grid");
    for (const sp of filtered) {
      const rem = Number(sp.remainingG) || 0;
      const init = Math.max(1, Number(sp.initialG) || 1000);
      const pct = Math.max(0, Math.min(100, Math.round((rem / init) * 100)));
      const isLow = rem <= (Number(sp.lowStockG) || 200);

      const card = el("article", `spool-card${isLow ? " spool-card--low" : ""}`);

      const top = el("div", "spool-card-top");
      const idWrap = el("div", "spool-id");
      const dot = el("span", "spool-swatch");
      dot.style.backgroundColor = sp.colorHex || "#1C5F67";
      const titleBox = el("div", "");
      titleBox.append(
        el("div", "spool-name", `${sp.brand} · ${sp.colorName}`),
        el("div", "spool-meta", `${sp.material} · ${fmtBRL(sp.pricePerKg, lang)}/kg`)
      );
      idWrap.append(dot, titleBox);
      top.append(idWrap);
      if (isLow) {
        top.append(el("span", "status-tag status-tag--warn", t("spoolsLowBadge")));
      }
      card.append(top);

      // Progress bar
      const barWrap = el("div", "spool-bar-wrap");
      const barTrack = el("div", "spool-bar-track");
      const barFill = el("div", `spool-bar-fill${isLow ? " is-low" : ""}`);
      barFill.style.width = `${pct}%`;
      barTrack.append(barFill);
      const barNums = el("div", "spool-bar-nums");
      barNums.append(
        el("strong", "", `${rem.toFixed(0)} g / ${init.toFixed(0)} g`),
        el("span", "", `${pct}%`)
      );
      barWrap.append(barTrack, barNums);
      card.append(barWrap);

      // Quick adjust & actions
      const foot = el("div", "spool-card-actions");
      const quickBtns = el("div", "spool-quick-adjust");
      for (const delta of [-50, -10, 1000]) {
        const b = el("button", "btn btn-ghost btn-sm", delta > 0 ? `+${delta}g` : `${delta}g`);
        b.type = "button";
        b.addEventListener("click", async () => {
          if (delta < 0) {
            await deductSpoolGrams(sp.id, Math.abs(delta));
          } else {
            await saveSpool({ ...sp, remainingG: rem + delta, initialG: Math.max(init, rem + delta) });
          }
          await reload();
          if (typeof onDataChanged === "function") onDataChanged();
        });
        quickBtns.append(b);
      }

      const crudBtns = el("div", "spool-quick-adjust");
      const editBtn = el("button", "btn btn-secondary btn-sm", t("crmEditBtn"));
      editBtn.type = "button";
      editBtn.addEventListener("click", () => {
        state.editing = sp;
        renderForm();
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
      const delBtn = el("button", "btn btn-ghost btn-sm", "✕");
      delBtn.type = "button";
      delBtn.title = t("btnRemove");
      delBtn.addEventListener("click", async () => {
        await deleteSpool(sp.id);
        await reload();
        if (typeof onDataChanged === "function") onDataChanged();
      });
      crudBtns.append(editBtn, delBtn);

      foot.append(quickBtns, crudBtns);
      card.append(foot);
      grid.append(card);
    }
    listMount.append(grid);
  }

  async function reload() {
    state.spools = await listSpools();
    renderKpis();
    renderForm();
    renderList();
  }

  reload();
  return root;
}
