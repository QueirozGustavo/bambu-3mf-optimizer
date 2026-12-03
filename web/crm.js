/**
 * Customers & Orders (CRM) view backed by local IndexedDB (web/db.js).
 */

import {
  ORDER_STATUSES,
  buildWhatsAppUrl,
  deleteCustomer,
  deleteOrder,
  exportBackupJson,
  exportCustomersCsv,
  exportOrdersCsv,
  importBackupJson,
  listCustomers,
  listOrders,
  saveCustomer,
  updateOrderStatus,
} from "./db.js";
import { openCommercialOfferPdf } from "./offer_pdf.js";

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

export function buildCrmView({ t, getLang, onBack, onDataChanged }) {
  const lang = getLang();
  const root = el("div", "sheet-wrap crm-wrap");

  const state = {
    tab: "orders", // "orders" | "customers"
    statusFilter: "all",
    search: "",
    editingCustomer: null,
    customers: [],
    orders: [],
  };

  function statusLabel(st) {
    const keyMap = {
      quote: "crmStatusQuote",
      approved: "crmStatusApproved",
      printing: "crmStatusPrinting",
      delivered: "crmStatusDelivered",
      cancelled: "crmStatusCancelled",
    };
    return t(keyMap[st] || "crmStatusQuote");
  }

  // Header
  const header = el("div", "sheet-header");
  const headLeft = el("div", "sheet-head-left");
  const backBtn = el("button", "btn btn-secondary btn-sm", t("sheetBack"));
  backBtn.type = "button";
  backBtn.addEventListener("click", () => {
    if (typeof onBack === "function") onBack();
  });
  headLeft.append(backBtn, el("h1", "sheet-title", t("crmTitle")), el("p", "sheet-sub", t("crmSub")));

  const headRight = el("div", "sheet-head-right crm-header-actions");
  const btnCsv = el("button", "btn btn-secondary btn-sm", t("crmExportCsv"));
  btnCsv.type = "button";
  const btnBackup = el("button", "btn btn-secondary btn-sm", t("crmBackupJson"));
  btnBackup.type = "button";
  const btnImport = el("button", "btn btn-ghost btn-sm", t("crmImportJson"));
  btnImport.type = "button";
  const importInput = document.createElement("input");
  importInput.type = "file";
  importInput.accept = "application/json,.json";
  importInput.className = "file-input-hidden";

  const feedbackMsg = el("span", "crm-feedback");
  headRight.append(btnCsv, btnBackup, btnImport, importInput);
  header.append(headLeft, headRight);
  root.append(header);

  // KPI strip
  const kpiStrip = el("div", "crm-kpi-grid");
  root.append(kpiStrip);

  // Sub-tabs + search
  const toolbar = el("div", "crm-toolbar");
  const tabsWrap = el("div", "lang-switch");
  const tabOrders = el("button", "lang-btn is-active", t("crmTabOrders"));
  tabOrders.type = "button";
  const tabCustomers = el("button", "lang-btn", t("crmTabCustomers"));
  tabCustomers.type = "button";
  tabsWrap.append(tabOrders, tabCustomers);

  const searchInp = document.createElement("input");
  searchInp.type = "search";
  searchInp.className = "pricing-input crm-search-input";
  searchInp.placeholder = t("crmSearchPh");
  searchInp.addEventListener("input", () => {
    state.search = searchInp.value.trim().toLowerCase();
    renderBody();
  });

  toolbar.append(tabsWrap, searchInp, feedbackMsg);
  root.append(toolbar);

  const bodyContainer = el("div", "crm-body");
  root.append(bodyContainer);

  function showToast(msg) {
    feedbackMsg.textContent = msg;
    setTimeout(() => {
      if (feedbackMsg.textContent === msg) feedbackMsg.textContent = "";
    }, 3000);
  }

  tabOrders.addEventListener("click", () => {
    state.tab = "orders";
    tabOrders.classList.add("is-active");
    tabCustomers.classList.remove("is-active");
    renderBody();
  });

  tabCustomers.addEventListener("click", () => {
    state.tab = "customers";
    tabCustomers.classList.add("is-active");
    tabOrders.classList.remove("is-active");
    renderBody();
  });

  btnCsv.addEventListener("click", async () => {
    const dateTag = new Date().toISOString().slice(0, 10);
    if (state.tab === "customers") {
      const csv = await exportCustomersCsv();
      downloadTextFile(`clientes_sdm3d_${dateTag}.csv`, csv, "text/csv;charset=utf-8");
    } else {
      const csv = await exportOrdersCsv();
      downloadTextFile(`pedidos_sdm3d_${dateTag}.csv`, csv, "text/csv;charset=utf-8");
    }
    showToast(t("crmExported"));
  });

  btnBackup.addEventListener("click", async () => {
    const dateTag = new Date().toISOString().slice(0, 10);
    const json = await exportBackupJson();
    downloadTextFile(`backup_sdm3d_${dateTag}.json`, json, "application/json;charset=utf-8");
    showToast(t("crmBackupDone"));
  });

  btnImport.addEventListener("click", () => importInput.click());
  importInput.addEventListener("change", async () => {
    const file = importInput.files && importInput.files[0];
    importInput.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const { customersImported, ordersImported } = await importBackupJson(text);
      showToast(t("crmImported", { c: customersImported, o: ordersImported }));
      await reload();
      if (typeof onDataChanged === "function") onDataChanged();
    } catch {
      showToast(t("crmImportError"));
    }
  });

  function renderKpis() {
    kpiStrip.replaceChildren();
    const activeQuotes = state.orders.filter((o) => o.status === "quote" || o.status === "approved").length;
    const printing = state.orders.filter((o) => o.status === "printing").length;
    const delivered = state.orders.filter((o) => o.status === "delivered");
    const revenue = delivered.reduce((s, o) => s + (Number(o.total) || 0), 0);
    const profit = delivered.reduce((s, o) => s + (Number(o.profitTotal) || 0), 0);

    const kpis = [
      [t("crmKpiCustomers"), String(state.customers.length)],
      [t("crmKpiQuotes"), String(activeQuotes)],
      [t("crmKpiPrinting"), String(printing)],
      [t("crmKpiRevenue"), fmtBRL(revenue, lang)],
      [t("crmKpiProfit"), fmtBRL(profit, lang)],
    ];
    for (const [label, val] of kpis) {
      const box = el("div", "crm-kpi-card");
      box.append(el("span", "crm-kpi-label", label), el("strong", "crm-kpi-val", val));
      kpiStrip.append(box);
    }
  }

  function renderOrdersTab() {
    const wrap = el("div", "crm-section");

    // Status filter pills
    const filterBar = el("div", "crm-filter-pills");
    const statuses = [["all", t("crmFilterAll")], ...ORDER_STATUSES.map((s) => [s, statusLabel(s)])];
    for (const [stKey, stLabel] of statuses) {
      const pill = el("button", `cat-pill${state.statusFilter === stKey ? " is-active" : ""}`, stLabel);
      pill.type = "button";
      pill.addEventListener("click", () => {
        state.statusFilter = stKey;
        renderBody();
      });
      filterBar.append(pill);
    }
    wrap.append(filterBar);

    const filtered = state.orders.filter((o) => {
      if (state.statusFilter !== "all" && o.status !== state.statusFilter) return false;
      if (!state.search) return true;
      const hay = `${o.customerName} ${o.description} ${o.filename} ${o.material} ${o.channel}`.toLowerCase();
      return hay.includes(state.search);
    });

    if (filtered.length === 0) {
      wrap.append(el("div", "crm-empty", t("crmNoOrders")));
      return wrap;
    }

    const card = el("div", "sheet-card crm-table-card");
    const scroll = el("div", "table-scroll");
    const table = el("table", "sheet-table crm-table");
    const thead = document.createElement("thead");
    const hrow = document.createElement("tr");
    for (const h of [
      t("crmColDate"),
      t("crmColClient"),
      t("crmColPart"),
      t("crmColSpec"),
      t("crmColTotal"),
      t("crmColProfit"),
      t("crmColStatus"),
      "",
    ]) {
      hrow.append(el("th", "", h));
    }
    thead.append(hrow);
    table.append(thead);

    const tbody = document.createElement("tbody");
    for (const o of filtered) {
      const tr = document.createElement("tr");
      tr.append(el("td", "crm-mono", (o.createdAt || "").slice(0, 10)));

      const tdClient = el("td", "sheet-mat-name");
      tdClient.append(el("div", "", o.customerName || "—"));
      if (o.customerWhatsapp) {
        tdClient.append(el("div", "crm-sub-cell", o.customerWhatsapp));
      }
      tr.append(tdClient);

      const tdPart = el("td");
      tdPart.append(el("div", "sheet-mat-name", o.description || o.filename || "—"));
      if (o.filename) {
        tdPart.append(el("div", "crm-sub-cell", o.filename));
      }
      tr.append(tdPart);

      const tdSpec = el("td", "crm-mono");
      tdSpec.append(
        el("div", "", `${o.material} · ${Number(o.weightG || 0).toFixed(0)}g · ${o.qty}x`)
      );
      if (o.spoolLabel) {
        const deductedNote = o.stockDeducted
          ? ` · ${t("crmStockDeducted", { g: Math.round((Number(o.weightG) || 0) * Math.max(1, Number(o.qty) || 1)) })}`
          : "";
        tdSpec.append(el("div", "crm-sub-cell", `${o.spoolLabel}${deductedNote}`));
      }
      tr.append(tdSpec);
      tr.append(el("td", "crm-mono crm-strong", fmtBRL(o.total, lang)));
      tr.append(el("td", "crm-mono", fmtBRL(o.profitTotal, lang)));

      const tdStatus = el("td");
      const sel = document.createElement("select");
      sel.className = `pricing-input crm-status-select crm-status--${o.status}`;
      for (const st of ORDER_STATUSES) {
        const opt = document.createElement("option");
        opt.value = st;
        opt.textContent = statusLabel(st);
        if (st === o.status) opt.selected = true;
        sel.append(opt);
      }
      sel.addEventListener("change", async () => {
        await updateOrderStatus(o.id, sel.value);
        await reload();
        if (typeof onDataChanged === "function") onDataChanged();
      });
      tdStatus.append(sel);
      tr.append(tdStatus);

      const tdAct = el("td", "crm-actions-cell");
      const pdfBtn = el("button", "btn btn-secondary btn-sm", "PDF");
      pdfBtn.type = "button";
      pdfBtn.title = t("priceOfferPdfBtn");
      pdfBtn.addEventListener("click", () => {
        const cust = state.customers.find((c) => c.id === o.customerId);
        openCommercialOfferPdf({
          ...o,
          customerEmail: (cust && cust.email) || "",
          customerAddress: (cust && cust.address) || "",
        });
      });
      const waLink = document.createElement("a");
      waLink.className = "btn btn-secondary btn-sm";
      waLink.href = buildWhatsAppUrl(o.customerWhatsapp, o.quoteText || `${o.description} — ${fmtBRL(o.total, lang)}`);
      waLink.target = "_blank";
      waLink.rel = "noopener noreferrer";
      waLink.textContent = "WhatsApp";
      const delBtn = el("button", "btn btn-ghost btn-sm", "✕");
      delBtn.type = "button";
      delBtn.title = t("btnRemove");
      delBtn.addEventListener("click", async () => {
        await deleteOrder(o.id);
        await reload();
        if (typeof onDataChanged === "function") onDataChanged();
      });
      tdAct.append(pdfBtn, waLink, delBtn);
      tr.append(tdAct);

      tbody.append(tr);
    }
    table.append(tbody);
    scroll.append(table);
    card.append(scroll);
    wrap.append(card);
    return wrap;
  }

  function renderCustomersTab() {
    const wrap = el("div", "crm-section");

    // Add / Edit Customer Form
    const formCard = el("form", "sheet-card crm-form-card");
    const editing = state.editingCustomer;
    formCard.append(el("h2", "sheet-card-title", editing ? t("crmEditCustomer") : t("crmNewCustomer")));

    const fieldsGrid = el("div", "crm-form-grid");
    function makeInput(labelText, name, placeholder, value = "", required = false) {
      const lbl = el("label", "pricing-field");
      lbl.append(el("span", "pricing-field-label", labelText));
      const inp = document.createElement("input");
      inp.type = "text";
      inp.name = name;
      inp.className = "pricing-input";
      inp.placeholder = placeholder;
      inp.value = value;
      inp.required = required;
      lbl.append(inp);
      return { lbl, inp };
    }

    const fName = makeInput(t("crmFieldName"), "name", "Ex: João Silva", editing ? editing.name : "", true);
    const fWa = makeInput(t("crmFieldWhatsapp"), "whatsapp", "(11) 99999-9999", editing ? editing.whatsapp : "");
    const fEmail = makeInput(t("crmFieldEmail"), "email", "cliente@email.com", editing ? editing.email : "");
    const fAddr = makeInput(t("crmFieldAddress"), "address", "Cidade / Bairro", editing ? editing.address : "");
    const fNotes = makeInput(t("crmFieldNotes"), "notes", t("crmFieldNotesPh"), editing ? editing.notes : "");

    fieldsGrid.append(fName.lbl, fWa.lbl, fEmail.lbl, fAddr.lbl, fNotes.lbl);
    formCard.append(fieldsGrid);

    const formActions = el("div", "crm-form-actions");
    const submitBtn = el("button", "btn btn-primary btn-sm", editing ? t("crmUpdateBtn") : t("crmSaveCustomerBtn"));
    submitBtn.type = "submit";
    formActions.append(submitBtn);
    if (editing) {
      const cancelBtn = el("button", "btn btn-ghost btn-sm", t("crmCancelEdit"));
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", () => {
        state.editingCustomer = null;
        renderBody();
      });
      formActions.append(cancelBtn);
    }
    formCard.append(formActions);

    formCard.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!fName.inp.value.trim()) return;
      await saveCustomer({
        id: editing ? editing.id : undefined,
        createdAt: editing ? editing.createdAt : undefined,
        name: fName.inp.value,
        whatsapp: fWa.inp.value,
        email: fEmail.inp.value,
        address: fAddr.inp.value,
        notes: fNotes.inp.value,
      });
      state.editingCustomer = null;
      showToast(t("crmCustomerSaved"));
      await reload();
      if (typeof onDataChanged === "function") onDataChanged();
    });

    wrap.append(formCard);

    // Customer List Table
    const filtered = state.customers.filter((c) => {
      if (!state.search) return true;
      const hay = `${c.name} ${c.whatsapp} ${c.email} ${c.address} ${c.notes}`.toLowerCase();
      return hay.includes(state.search);
    });

    if (filtered.length === 0) {
      wrap.append(el("div", "crm-empty", t("crmNoCustomers")));
      return wrap;
    }

    const listCard = el("div", "sheet-card crm-table-card");
    const scroll = el("div", "table-scroll");
    const table = el("table", "sheet-table crm-table");
    const thead = document.createElement("thead");
    const hrow = document.createElement("tr");
    for (const h of [
      t("crmFieldName"),
      t("crmFieldWhatsapp"),
      t("crmFieldAddress"),
      t("crmColOrders"),
      t("crmColTotal"),
      "",
    ]) {
      hrow.append(el("th", "", h));
    }
    thead.append(hrow);
    table.append(thead);

    const tbody = document.createElement("tbody");
    for (const c of filtered) {
      const cOrders = state.orders.filter((o) => o.customerId === c.id);
      const cTotal = cOrders.reduce((s, o) => s + (Number(o.total) || 0), 0);

      const tr = document.createElement("tr");
      const tdName = el("td");
      tdName.append(el("div", "sheet-mat-name", c.name));
      if (c.email || c.notes) {
        tdName.append(el("div", "crm-sub-cell", [c.email, c.notes].filter(Boolean).join(" · ")));
      }
      tr.append(tdName);
      tr.append(el("td", "crm-mono", c.whatsapp || "—"));
      tr.append(el("td", "", c.address || "—"));
      tr.append(el("td", "crm-mono", String(cOrders.length)));
      tr.append(el("td", "crm-mono crm-strong", fmtBRL(cTotal, lang)));

      const tdAct = el("td", "crm-actions-cell");
      if (c.whatsapp) {
        const waLink = document.createElement("a");
        waLink.className = "btn btn-secondary btn-sm";
        waLink.href = buildWhatsAppUrl(c.whatsapp, `Olá ${c.name}!`);
        waLink.target = "_blank";
        waLink.rel = "noopener noreferrer";
        waLink.textContent = "WhatsApp";
        tdAct.append(waLink);
      }
      const editBtn = el("button", "btn btn-secondary btn-sm", t("crmEditBtn"));
      editBtn.type = "button";
      editBtn.addEventListener("click", () => {
        state.editingCustomer = c;
        renderBody();
      });
      const delBtn = el("button", "btn btn-ghost btn-sm", "✕");
      delBtn.type = "button";
      delBtn.title = t("btnRemove");
      delBtn.addEventListener("click", async () => {
        await deleteCustomer(c.id);
        await reload();
        if (typeof onDataChanged === "function") onDataChanged();
      });
      tdAct.append(editBtn, delBtn);
      tr.append(tdAct);
      tbody.append(tr);
    }
    table.append(tbody);
    scroll.append(table);
    listCard.append(scroll);
    wrap.append(listCard);
    return wrap;
  }

  function renderBody() {
    bodyContainer.replaceChildren(
      state.tab === "customers" ? renderCustomersTab() : renderOrdersTab()
    );
  }

  async function reload() {
    const [customers, orders] = await Promise.all([listCustomers(), listOrders()]);
    state.customers = customers;
    state.orders = orders;
    renderKpis();
    renderBody();
  }

  reload();
  return root;
}
