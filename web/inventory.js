/**
 * Clean Inventory view (Filaments, Products, Supplies) backed by IndexedDB (web/db.js).
 */

import {
  deleteInventoryItem,
  exportInventoryCsv,
  formatMoney,
  listInventory,
  saveInventoryItem,
} from "./db.js";

const FILAMENT_SWATCHES = [
  { name: "Preto", hex: "#1F2426" },
  { name: "Branco", hex: "#F5F7F8" },
  { name: "Cinza", hex: "#8B959B" },
  { name: "Petróleo", hex: "#1C5F67" },
  { name: "Vermelho", hex: "#D63B3B" },
  { name: "Laranja", hex: "#EA7327" },
  { name: "Amarelo", hex: "#EAB308" },
  { name: "Verde", hex: "#16A34A" },
  { name: "Azul", hex: "#2563EB" },
  { name: "Roxo", hex: "#7C3AED" },
  { name: "Rosa", hex: "#EC4899" },
  { name: "Dourado", hex: "#C89B3C" },
];

const MATERIALS = ["PLA", "PLA+", "PLA Silk", "PLA Matte", "PETG", "ABS", "ASA", "TPU", "PA-CF", "Outro"];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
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

export function buildInventoryView({ t, getLang, onBack, onDataChanged }) {
  const lang = getLang();
  const isPt = lang === "pt";
  const root = el("div", "sheet-wrap studio-module-wrap");

  const state = {
    tab: "filament", // "filament" | "product" | "supply"
    search: "",
    items: [],
    formOpen: false,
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
  headLeft.append(
    backBtn,
    el("h1", "sheet-title", isPt ? "Estoque do Estúdio" : "Studio Inventory"),
    el(
      "p",
      "sheet-sub",
      isPt
        ? "Controle filamentos por cor e rolo, produtos prontos e insumos em um só lugar."
        : "Track filaments by color and spool, finished products, and supplies locally."
    )
  );

  const headRight = el("div", "sheet-head-right crm-header-actions");
  const btnNew = el("button", "btn btn-primary btn-sm", isPt ? "+ Novo item" : "+ New item");
  btnNew.type = "button";
  const btnCsv = el("button", "btn btn-secondary btn-sm", isPt ? "Exportar CSV" : "Export CSV");
  btnCsv.type = "button";
  const feedback = el("span", "crm-feedback");
  headRight.append(btnNew, btnCsv);
  header.append(headLeft, headRight);
  root.append(header);

  const kpiStrip = el("div", "crm-kpi-grid");
  root.append(kpiStrip);

  // Toolbar
  const toolbar = el("div", "crm-toolbar");
  const tabsWrap = el("div", "lang-switch");
  const tabDefs = [
    ["filament", isPt ? "Filamentos" : "Filaments"],
    ["product", isPt ? "Produtos" : "Products"],
    ["supply", isPt ? "Insumos" : "Supplies"],
  ];
  const tabBtns = new Map();
  for (const [key, label] of tabDefs) {
    const b = el("button", `lang-btn${state.tab === key ? " is-active" : ""}`, label);
    b.type = "button";
    b.addEventListener("click", () => {
      state.tab = key;
      state.formOpen = false;
      state.editing = null;
      for (const [k, btn] of tabBtns.entries()) btn.classList.toggle("is-active", k === key);
      renderBody();
    });
    tabBtns.set(key, b);
    tabsWrap.append(b);
  }

  const searchInp = document.createElement("input");
  searchInp.type = "search";
  searchInp.className = "pricing-input crm-search-input";
  searchInp.placeholder = isPt ? "Buscar por nome, marca, cor ou material…" : "Search name, brand, color, material…";
  searchInp.addEventListener("input", () => {
    state.search = searchInp.value.trim().toLowerCase();
    renderBody();
  });

  toolbar.append(tabsWrap, searchInp, feedback);
  root.append(toolbar);

  const formSlot = el("div", "studio-form-slot");
  const listSlot = el("div", "studio-list-slot");
  root.append(formSlot, listSlot);

  function showToast(msg) {
    feedback.textContent = msg;
    setTimeout(() => {
      if (feedback.textContent === msg) feedback.textContent = "";
    }, 3000);
  }

  btnNew.addEventListener("click", () => {
    state.editing = null;
    state.formOpen = !state.formOpen;
    renderForm();
  });

  btnCsv.addEventListener("click", async () => {
    const csv = await exportInventoryCsv();
    downloadTextFile(`estoque_sdm3d_${new Date().toISOString().slice(0, 10)}.csv`, csv, "text/csv;charset=utf-8");
    showToast(isPt ? "CSV exportado." : "CSV exported.");
  });

  function renderKpis() {
    kpiStrip.replaceChildren();
    const filaments = state.items.filter((i) => i.kind === "filament");
    const totalRolls = filaments.reduce((s, f) => s + (Number(f.qty) || 0), 0);
    const totalKg = filaments.reduce((s, f) => s + ((Number(f.qty) || 0) * (Number(f.weightPerRollG) || 1000)) / 1000, 0);
    const outOfStock = state.items.filter((i) => (Number(i.qty) || 0) <= 0).length;
    const stockValue = state.items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.unitCost) || 0), 0);

    const kpis = [
      [isPt ? "Itens cadastrados" : "Tracked items", String(state.items.length)],
      [isPt ? "Filamentos" : "Filaments", `${totalRolls} ${isPt ? "rolos" : "spools"} (${totalKg.toFixed(1)} kg)`],
      [isPt ? "Sem estoque" : "Out of stock", String(outOfStock)],
      [isPt ? "Capital em estoque" : "Stock value", formatMoney(stockValue, lang)],
    ];
    for (const [label, val] of kpis) {
      const box = el("div", "crm-kpi-card");
      box.append(el("span", "crm-kpi-label", label), el("strong", "crm-kpi-val", val));
      kpiStrip.append(box);
    }
  }

  function mkField(labelText, inputEl) {
    const wrap = el("label", "pricing-field");
    wrap.append(el("span", "pricing-label", labelText), inputEl);
    return wrap;
  }

  function renderForm() {
    formSlot.replaceChildren();
    if (!state.formOpen) return;
    const ed = state.editing;
    const kind = ed ? ed.kind : state.tab;

    const card = el("div", "sheet-card studio-inline-card");
    const title = ed
      ? isPt
        ? "Editar item"
        : "Edit item"
      : kind === "filament"
        ? isPt
          ? "Novo filamento"
          : "New filament"
        : kind === "product"
          ? isPt
            ? "Novo produto"
            : "New product"
          : isPt
            ? "Novo insumo"
            : "New supply";
    card.append(el("h3", "studio-card-title", title));

    const form = el("form", "studio-form-grid");

    const nameInp = el("input", "pricing-input");
    nameInp.required = true;
    nameInp.placeholder =
      kind === "filament"
        ? isPt
          ? "Ex: PLA Preto Fosco"
          : "e.g. Matte Black PLA"
        : kind === "product"
          ? isPt
            ? "Ex: Suporte fone articulado"
            : "e.g. Articulated headphone stand"
          : isPt
            ? "Ex: Imã neodímio 6x2mm"
            : "e.g. Neodymium magnet 6x2mm";
    nameInp.value = ed?.name || "";

    const qtyInp = el("input", "pricing-input");
    qtyInp.type = "number";
    qtyInp.min = "0";
    qtyInp.step = "any";
    qtyInp.value = ed ? String(ed.qty) : "1";

    const costInp = el("input", "pricing-input");
    costInp.type = "number";
    costInp.min = "0";
    costInp.step = "0.01";
    costInp.value = ed ? String(ed.unitCost) : kind === "filament" ? "110" : "0";

    form.append(
      mkField(isPt ? "Nome *" : "Name *", nameInp),
      mkField(
        kind === "filament" ? (isPt ? "Quantidade (rolos)" : "Qty (spools)") : isPt ? "Quantidade" : "Quantity",
        qtyInp
      ),
      mkField(
        kind === "filament"
          ? isPt
            ? "Valor pago por rolo"
            : "Cost per spool"
          : kind === "product"
            ? isPt
              ? "Custo de produção"
              : "Production cost"
            : isPt
              ? "Preço unitário"
              : "Unit cost",
        costInp
      )
    );

    let materialSel = null;
    let brandInp = null;
    let weightInp = null;
    let colorNameInp = null;
    let colorHexInp = null;
    let categoryInp = null;
    let unitInp = null;
    let saleInp = null;
    let printWeightInp = null;
    let printHoursInp = null;
    let logExpenseChk = null;

    if (kind === "filament") {
      materialSel = el("select", "pricing-input");
      for (const m of MATERIALS) {
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = m;
        if ((ed?.material || "PLA") === m) opt.selected = true;
        materialSel.append(opt);
      }
      brandInp = el("input", "pricing-input");
      brandInp.placeholder = "Bambu Lab, 3D Lab, Voolt3D…";
      brandInp.value = ed?.brand || "";

      weightInp = el("input", "pricing-input");
      weightInp.type = "number";
      weightInp.min = "100";
      weightInp.step = "50";
      weightInp.value = String(ed?.weightPerRollG || 1000);

      colorNameInp = el("input", "pricing-input");
      colorNameInp.placeholder = isPt ? "Ex: Petróleo" : "e.g. Petrol";
      colorNameInp.value = ed?.colorName || "";

      colorHexInp = el("input", "pricing-input studio-color-input");
      colorHexInp.type = "color";
      colorHexInp.value = ed?.colorHex || "#1C5F67";

      form.append(
        mkField(isPt ? "Material" : "Material", materialSel),
        mkField(isPt ? "Marca" : "Brand", brandInp),
        mkField(isPt ? "Peso por rolo (g)" : "Weight/spool (g)", weightInp),
        mkField(isPt ? "Nome da cor" : "Color name", colorNameInp),
        mkField(isPt ? "Cor (HEX)" : "Color (HEX)", colorHexInp)
      );

      // Swatch picker
      const swatchRow = el("div", "studio-swatch-row");
      for (const sw of FILAMENT_SWATCHES) {
        const btn = el("button", "studio-swatch-btn");
        btn.type = "button";
        btn.title = sw.name;
        btn.style.backgroundColor = sw.hex;
        btn.addEventListener("click", () => {
          colorHexInp.value = sw.hex;
          if (!colorNameInp.value.trim()) colorNameInp.value = sw.name;
        });
        swatchRow.append(btn);
      }
      const swatchWrap = el("div", "studio-form-span");
      swatchWrap.append(el("span", "pricing-label", isPt ? "Cores rápidas" : "Quick swatches"), swatchRow);
      form.append(swatchWrap);
    } else if (kind === "product") {
      categoryInp = el("input", "pricing-input");
      categoryInp.placeholder = isPt ? "Decoração, Utilidade, Colecionável…" : "Decor, Utility, Collectible…";
      categoryInp.value = ed?.category || "";

      saleInp = el("input", "pricing-input");
      saleInp.type = "number";
      saleInp.min = "0";
      saleInp.step = "0.01";
      saleInp.value = String(ed?.salePrice || 0);

      printWeightInp = el("input", "pricing-input");
      printWeightInp.type = "number";
      printWeightInp.min = "0";
      printWeightInp.step = "1";
      printWeightInp.value = String(ed?.printWeightG || 0);

      printHoursInp = el("input", "pricing-input");
      printHoursInp.type = "number";
      printHoursInp.min = "0";
      printHoursInp.step = "0.1";
      printHoursInp.value = String(ed?.printHours || 0);

      form.append(
        mkField(isPt ? "Categoria" : "Category", categoryInp),
        mkField(isPt ? "Preço de venda" : "Sale price", saleInp),
        mkField(isPt ? "Peso estimado (g)" : "Est. weight (g)", printWeightInp),
        mkField(isPt ? "Impressão (h)" : "Print time (h)", printHoursInp)
      );
    } else {
      categoryInp = el("input", "pricing-input");
      categoryInp.placeholder = isPt ? "Fixação, Embalagem, Acabamento…" : "Hardware, Packaging, Finishing…";
      categoryInp.value = ed?.category || "";

      unitInp = el("input", "pricing-input");
      unitInp.placeholder = "un, kg, m, ml…";
      unitInp.value = ed?.unit || "un";

      form.append(
        mkField(isPt ? "Categoria" : "Category", categoryInp),
        mkField(isPt ? "Unidade" : "Unit", unitInp)
      );
    }

    const notesInp = el("input", "pricing-input");
    notesInp.placeholder = isPt ? "Observações opcionais…" : "Optional notes…";
    notesInp.value = ed?.notes || "";
    const notesWrap = mkField(isPt ? "Observações" : "Notes", notesInp);
    notesWrap.classList.add("studio-form-span");
    form.append(notesWrap);

    if (!ed && kind !== "product") {
      const chkLabel = el("label", "studio-check-row studio-form-span");
      logExpenseChk = document.createElement("input");
      logExpenseChk.type = "checkbox";
      logExpenseChk.checked = true;
      chkLabel.append(
        logExpenseChk,
        el(
          "span",
          "",
          isPt
            ? "Lançar automaticamente como saída no Financeiro"
            : "Automatically log purchase as an expense in Finance"
        )
      );
      form.append(chkLabel);
    }

    const actions = el("div", "studio-form-actions studio-form-span");
    const submitBtn = el("button", "btn btn-primary btn-sm", isPt ? "Salvar" : "Save");
    submitBtn.type = "submit";
    const cancelBtn = el("button", "btn btn-ghost btn-sm", isPt ? "Cancelar" : "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      state.formOpen = false;
      state.editing = null;
      renderForm();
    });
    actions.append(submitBtn, cancelBtn);
    form.append(actions);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await saveInventoryItem(
          {
            ...(ed || {}),
            kind,
            name: nameInp.value,
            qty: Number(qtyInp.value) || 0,
            unitCost: Number(costInp.value) || 0,
            material: materialSel ? materialSel.value : "",
            brand: brandInp ? brandInp.value : "",
            weightPerRollG: weightInp ? Number(weightInp.value) || 1000 : 0,
            colorName: colorNameInp ? colorNameInp.value : "",
            colorHex: colorHexInp ? colorHexInp.value : "#1C5F67",
            category: categoryInp ? categoryInp.value : "",
            unit: unitInp ? unitInp.value : kind === "filament" ? "rolos" : "un",
            salePrice: saleInp ? Number(saleInp.value) || 0 : 0,
            printWeightG: printWeightInp ? Number(printWeightInp.value) || 0 : 0,
            printHours: printHoursInp ? Number(printHoursInp.value) || 0 : 0,
            notes: notesInp.value,
          },
          { logExpense: Boolean(logExpenseChk && logExpenseChk.checked) }
        );
        state.formOpen = false;
        state.editing = null;
        showToast(isPt ? "Item salvo no estoque." : "Inventory item saved.");
        await reload();
        if (typeof onDataChanged === "function") onDataChanged();
      } catch (err) {
        showToast(String(err.message || err));
      }
    });

    card.append(form);
    formSlot.append(card);
  }

  function renderBody() {
    renderForm();
    listSlot.replaceChildren();

    const filtered = state.items.filter((i) => {
      if (i.kind !== state.tab) return false;
      if (!state.search) return true;
      const hay = `${i.name} ${i.brand} ${i.material} ${i.colorName} ${i.category} ${i.notes}`.toLowerCase();
      return hay.includes(state.search);
    });

    if (filtered.length === 0) {
      const empty = el(
        "div",
        "crm-empty",
        isPt
          ? "Nenhum item nesta aba ainda. Clique em \"+ Novo item\" para cadastrar."
          : "No items here yet. Click \"+ New item\" to add one."
      );
      listSlot.append(empty);
      return;
    }

    const grid = el("div", "studio-inv-grid");
    for (const item of filtered) {
      const card = el("div", `sheet-card studio-inv-card${item.qty <= 0 ? " is-empty-stock" : ""}`);
      const top = el("div", "studio-inv-top");

      const titleGroup = el("div", "studio-inv-title-group");
      if (item.kind === "filament") {
        const dot = el("span", "studio-color-dot");
        dot.style.backgroundColor = item.colorHex || "#1C5F67";
        titleGroup.append(dot);
      }
      const titles = el("div");
      titles.append(el("strong", "studio-inv-name", item.name));
      const subParts = [];
      if (item.material) subParts.push(item.material);
      if (item.brand) subParts.push(item.brand);
      if (item.colorName) subParts.push(item.colorName);
      if (item.category) subParts.push(item.category);
      if (subParts.length) titles.append(el("span", "studio-inv-meta", subParts.join(" · ")));
      titleGroup.append(titles);

      const badge = el(
        "span",
        `studio-stock-badge${item.qty <= 0 ? " is-zero" : ""}`,
        item.qty <= 0
          ? isPt
            ? "Esgotado"
            : "Out"
          : `${item.qty} ${item.unit || (item.kind === "filament" ? "rolos" : "un")}`
      );
      top.append(titleGroup, badge);

      const stats = el("div", "studio-inv-stats");
      if (item.kind === "filament") {
        const totalG = (Number(item.qty) || 0) * (Number(item.weightPerRollG) || 1000);
        stats.append(
          el("span", "", `${formatMoney(item.unitCost, lang)}/${isPt ? "rolo" : "spool"}`),
          el("span", "", `${(totalG / 1000).toFixed(2)} kg`)
        );
      } else if (item.kind === "product") {
        const margin =
          item.salePrice > 0 ? Math.round(((item.salePrice - item.unitCost) / item.salePrice) * 100) : 0;
        stats.append(
          el("span", "", `${isPt ? "Custo" : "Cost"}: ${formatMoney(item.unitCost, lang)}`),
          el("span", "", `${isPt ? "Venda" : "Price"}: ${formatMoney(item.salePrice, lang)} (${margin}%)`)
        );
      } else {
        stats.append(
          el("span", "", `${isPt ? "Unit." : "Unit"}: ${formatMoney(item.unitCost, lang)}`),
          el("span", "", `${isPt ? "Total" : "Total"}: ${formatMoney(item.unitCost * item.qty, lang)}`)
        );
      }

      const footer = el("div", "studio-inv-actions");
      const qtyControls = el("div", "studio-qty-controls");
      const btnMinus = el("button", "btn btn-ghost btn-xs", "−");
      btnMinus.type = "button";
      btnMinus.addEventListener("click", async () => {
        await saveInventoryItem({ ...item, qty: Math.max(0, (Number(item.qty) || 0) - 1) });
        await reload();
      });
      const btnPlus = el("button", "btn btn-ghost btn-xs", "+");
      btnPlus.type = "button";
      btnPlus.addEventListener("click", async () => {
        await saveInventoryItem({ ...item, qty: (Number(item.qty) || 0) + 1 });
        await reload();
      });
      qtyControls.append(btnMinus, btnPlus);

      const rightBtns = el("div", "studio-qty-controls");
      const btnEdit = el("button", "btn btn-ghost btn-xs", isPt ? "Editar" : "Edit");
      btnEdit.type = "button";
      btnEdit.addEventListener("click", () => {
        state.editing = item;
        state.formOpen = true;
        renderForm();
        formSlot.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
      const btnDel = el("button", "btn btn-ghost btn-xs crm-btn-danger", isPt ? "Excluir" : "Delete");
      btnDel.type = "button";
      btnDel.addEventListener("click", async () => {
        await deleteInventoryItem(item.id);
        await reload();
        showToast(isPt ? "Item removido." : "Item removed.");
      });
      rightBtns.append(btnEdit, btnDel);

      footer.append(qtyControls, rightBtns);
      card.append(top, stats);
      if (item.notes) card.append(el("p", "studio-inv-notes", item.notes));
      card.append(footer);
      grid.append(card);
    }

    listSlot.append(grid);
  }

  async function reload() {
    state.items = await listInventory();
    renderKpis();
    renderBody();
  }

  reload();
  return root;
}
