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
  formatMoney,
  getStudioSettings,
  importBackupJson,
  listCustomers,
  listOrders,
  saveCustomer,
  saveOrder,
  updateOrderPayment,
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
  return formatMoney(value, lang);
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

  const isPt = lang === "pt";
  const nowDate = new Date();
  const state = {
    tab: "orders", // "orders" | "calendar" | "customers"
    statusFilter: "all", // "all" | "overdue" | "urgent" | "unpaid" | ORDER_STATUSES
    search: "",
    editingCustomer: null,
    newOrderOpen: false,
    calYear: nowDate.getFullYear(),
    calMonth: nowDate.getMonth(),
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
  const btnNewOrder = el("button", "btn btn-primary btn-sm", isPt ? "+ Novo pedido" : "+ New order");
  btnNewOrder.type = "button";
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
  headRight.append(btnNewOrder, btnCsv, btnBackup, btnImport, importInput);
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
  const tabCalendar = el("button", "lang-btn", isPt ? "Calendário" : "Calendar");
  tabCalendar.type = "button";
  const tabCustomers = el("button", "lang-btn", t("crmTabCustomers"));
  tabCustomers.type = "button";
  tabsWrap.append(tabOrders, tabCalendar, tabCustomers);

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

  function setActiveTab(nextTab) {
    state.tab = nextTab;
    tabOrders.classList.toggle("is-active", nextTab === "orders");
    tabCalendar.classList.toggle("is-active", nextTab === "calendar");
    tabCustomers.classList.toggle("is-active", nextTab === "customers");
    renderBody();
  }

  tabOrders.addEventListener("click", () => setActiveTab("orders"));
  tabCalendar.addEventListener("click", () => setActiveTab("calendar"));
  tabCustomers.addEventListener("click", () => setActiveTab("customers"));

  btnNewOrder.addEventListener("click", () => {
    state.newOrderOpen = !state.newOrderOpen;
    if (state.tab !== "orders") setActiveTab("orders");
    else renderBody();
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

  function isOverdue(o) {
    if (!o.dueDate || o.status === "delivered" || o.status === "cancelled") return false;
    return o.dueDate < new Date().toISOString().slice(0, 10);
  }

  function isUrgent(o) {
    if (!o.dueDate || o.status === "delivered" || o.status === "cancelled") return false;
    const today = new Date().toISOString().slice(0, 10);
    const alertDays = getStudioSettings().deadlineAlertDays || 3;
    const limit = new Date(Date.now() + alertDays * 86400000).toISOString().slice(0, 10);
    return o.dueDate >= today && o.dueDate <= limit;
  }

  function renderKpis() {
    kpiStrip.replaceChildren();
    const activeOrders = state.orders.filter((o) => o.status !== "delivered" && o.status !== "cancelled");
    const overdueCount = activeOrders.filter(isOverdue).length;
    const receivable = activeOrders
      .filter((o) => o.paymentStatus !== "paid")
      .reduce((s, o) => s + (Number(o.total) || 0), 0);
    const delivered = state.orders.filter((o) => o.status === "delivered");
    const revenue = delivered.reduce((s, o) => s + (Number(o.total) || 0), 0);
    const profit = delivered.reduce((s, o) => s + (Number(o.profitTotal) || 0), 0);
    const marginPct = revenue > 0 ? Math.round((profit / revenue) * 100) : 0;

    const kpis = [
      [isPt ? "Pedidos ativos" : "Active orders", String(activeOrders.length)],
      [isPt ? "Atrasados" : "Overdue", String(overdueCount)],
      [isPt ? "A receber" : "Receivable", fmtBRL(receivable, lang)],
      [t("crmKpiRevenue"), fmtBRL(revenue, lang)],
      [t("crmKpiProfit"), `${fmtBRL(profit, lang)}${revenue > 0 ? ` (${marginPct}%)` : ""}`],
    ];
    for (const [label, val] of kpis) {
      const box = el("div", "crm-kpi-card");
      box.append(el("span", "crm-kpi-label", label), el("strong", "crm-kpi-val", val));
      kpiStrip.append(box);
    }
  }

  function renderQuickOrderForm() {
    const card = el("div", "sheet-card studio-inline-card");
    card.append(el("h3", "studio-card-title", isPt ? "Novo Pedido Rápido" : "Quick New Order"));
    const form = el("form", "studio-form-grid");

    const mk = (lbl, node) => {
      const w = el("label", "pricing-field");
      w.append(el("span", "pricing-label", lbl), node);
      return w;
    };

    const custSel = el("select", "pricing-input");
    const c0 = document.createElement("option");
    c0.value = "";
    c0.textContent = isPt ? "— Selecionar cliente —" : "— Select customer —";
    custSel.append(c0);
    for (const c of state.customers) {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = c.name;
      custSel.append(opt);
    }

    const clientInp = el("input", "pricing-input");
    clientInp.required = true;
    clientInp.placeholder = isPt ? "Nome do cliente *" : "Customer name *";

    const waInp = el("input", "pricing-input");
    waInp.placeholder = "(11) 99999-9999";

    custSel.addEventListener("change", () => {
      const c = state.customers.find((x) => x.id === custSel.value);
      if (c) {
        clientInp.value = c.name;
        waInp.value = c.whatsapp || "";
      }
    });

    const descInp = el("input", "pricing-input");
    descInp.required = true;
    descInp.placeholder = isPt ? "Do que se trata o pedido? *" : "Order description *";

    const totalInp = el("input", "pricing-input mono");
    totalInp.type = "number";
    totalInp.min = "0";
    totalInp.step = "0.01";
    totalInp.placeholder = "0.00";

    const costInp = el("input", "pricing-input mono");
    costInp.type = "number";
    costInp.min = "0";
    costInp.step = "0.01";
    costInp.placeholder = "0.00";

    const dueInp = el("input", "pricing-input");
    dueInp.type = "date";
    dueInp.value = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);

    const paySel = el("select", "pricing-input");
    for (const [val, lbl] of [
      ["pending", isPt ? "A pagar" : "Unpaid"],
      ["partial", isPt ? "Sinal (50%)" : "Partial"],
      ["paid", isPt ? "Pago" : "Paid"],
    ]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = lbl;
      paySel.append(opt);
    }

    form.append(
      mk(isPt ? "Cliente cadastrado" : "Saved customer", custSel),
      mk(isPt ? "Cliente *" : "Customer *", clientInp),
      mk("WhatsApp", waInp),
      mk(isPt ? "Descrição da peça *" : "Description *", descInp),
      mk(isPt ? "Valor total" : "Total price", totalInp),
      mk(isPt ? "Custo estimado" : "Est. cost", costInp),
      mk(isPt ? "Prazo de entrega" : "Due date", dueInp),
      mk(isPt ? "Pagamento" : "Payment", paySel)
    );

    const actions = el("div", "studio-form-actions studio-form-span");
    const submitBtn = el("button", "btn btn-primary btn-sm", isPt ? "Criar pedido" : "Create order");
    submitBtn.type = "submit";
    const cancelBtn = el("button", "btn btn-ghost btn-sm", isPt ? "Cancelar" : "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      state.newOrderOpen = false;
      renderBody();
    });
    actions.append(submitBtn, cancelBtn);
    form.append(actions);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const total = Number(totalInp.value) || 0;
      const cost = Number(costInp.value) || 0;
      await saveOrder({
        customerId: custSel.value,
        customerName: clientInp.value,
        customerWhatsapp: waInp.value,
        description: descInp.value,
        qty: 1,
        costUnit: cost,
        priceUnit: total,
        total,
        profitTotal: Math.max(0, total - cost),
        dueDate: dueInp.value,
        paymentStatus: paySel.value,
        status: "approved",
      });
      state.newOrderOpen = false;
      showToast(isPt ? "Pedido criado!" : "Order created!");
      await reload();
      if (typeof onDataChanged === "function") onDataChanged();
    });

    card.append(form);
    return card;
  }

  function renderOrdersTab() {
    const wrap = el("div", "crm-section");
    if (state.newOrderOpen) {
      wrap.append(renderQuickOrderForm());
    }

    // Status + urgency filter pills
    const filterBar = el("div", "crm-filter-pills");
    const statuses = [
      ["all", t("crmFilterAll")],
      ["overdue", isPt ? "Atrasados" : "Overdue"],
      ["urgent", isPt ? "Urgentes" : "Urgent"],
      ["unpaid", isPt ? "A pagar" : "Unpaid"],
      ...ORDER_STATUSES.map((s) => [s, statusLabel(s)]),
    ];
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
      if (state.statusFilter === "overdue" && !isOverdue(o)) return false;
      else if (state.statusFilter === "urgent" && !isUrgent(o)) return false;
      else if (state.statusFilter === "unpaid" && (o.paymentStatus === "paid" || o.status === "cancelled")) return false;
      else if (
        !["all", "overdue", "urgent", "unpaid"].includes(state.statusFilter) &&
        o.status !== state.statusFilter
      ) {
        return false;
      }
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
      const tdDate = el("td", "crm-mono");
      tdDate.append(el("div", "", (o.createdAt || "").slice(0, 10)));
      if (o.dueDate) {
        const dueCls = isOverdue(o) ? "crm-due-late" : isUrgent(o) ? "crm-due-soon" : "crm-sub-cell";
        tdDate.append(el("div", dueCls, `${isPt ? "Ent." : "Due"} ${o.dueDate.slice(5)}`));
      }
      tr.append(tdDate);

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
      const tdTotal = el("td", "crm-mono crm-strong");
      tdTotal.append(el("div", "", fmtBRL(o.total, lang)));
      const payBtn = el(
        "button",
        `studio-pay-pill${o.paymentStatus === "paid" ? " is-paid" : ""}`,
        o.paymentStatus === "paid" ? (isPt ? "Pago" : "Paid") : isPt ? "Pendente" : "Unpaid"
      );
      payBtn.type = "button";
      payBtn.title = isPt ? "Clique para alternar pagamento" : "Click to toggle payment";
      payBtn.addEventListener("click", async () => {
        const nextPay = o.paymentStatus === "paid" ? "pending" : "paid";
        await updateOrderPayment(o.id, nextPay);
        await reload();
        if (typeof onDataChanged === "function") onDataChanged();
      });
      tdTotal.append(payBtn);
      tr.append(tdTotal);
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

  function renderCalendarTab() {
    const wrap = el("div", "crm-section");
    const card = el("div", "sheet-card studio-inline-card");

    const calHead = el("div", "studio-items-head");
    const monthTitle = new Intl.DateTimeFormat(isPt ? "pt-BR" : "en-US", {
      month: "long",
      year: "numeric",
    }).format(new Date(state.calYear, state.calMonth, 1));

    const nav = el("div", "studio-month-bar");
    const prev = el("button", "btn btn-ghost btn-xs", "‹");
    prev.type = "button";
    prev.addEventListener("click", () => {
      state.calMonth -= 1;
      if (state.calMonth < 0) {
        state.calMonth = 11;
        state.calYear -= 1;
      }
      renderBody();
    });
    const todayBtn = el("button", "btn btn-ghost btn-xs", isPt ? "Hoje" : "Today");
    todayBtn.type = "button";
    todayBtn.addEventListener("click", () => {
      const d = new Date();
      state.calYear = d.getFullYear();
      state.calMonth = d.getMonth();
      renderBody();
    });
    const next = el("button", "btn btn-ghost btn-xs", "›");
    next.type = "button";
    next.addEventListener("click", () => {
      state.calMonth += 1;
      if (state.calMonth > 11) {
        state.calMonth = 0;
        state.calYear += 1;
      }
      renderBody();
    });
    nav.append(prev, todayBtn, next);
    calHead.append(el("h3", "studio-card-title", monthTitle), nav);
    card.append(calHead);

    const weekdays = isPt ? ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"] : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const grid = el("div", "studio-cal-grid");
    for (const w of weekdays) grid.append(el("div", "studio-cal-head", w));

    const firstDay = new Date(state.calYear, state.calMonth, 1).getDay();
    const daysInMonth = new Date(state.calYear, state.calMonth + 1, 0).getDate();
    const todayStr = new Date().toISOString().slice(0, 10);

    for (let i = 0; i < firstDay; i++) {
      grid.append(el("div", "studio-cal-cell is-empty"));
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const iso = `${state.calYear}-${String(state.calMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const cell = el("div", `studio-cal-cell${iso === todayStr ? " is-today" : ""}`);
      cell.append(el("span", "studio-cal-day", String(day)));

      const dayOrders = state.orders.filter((o) => o.dueDate === iso && o.status !== "cancelled");
      for (const o of dayOrders.slice(0, 3)) {
        const chip = el(
          "div",
          `studio-cal-chip${o.status === "delivered" ? " is-done" : isOverdue(o) ? " is-late" : ""}`,
          `${o.customerName}: ${o.description}`
        );
        chip.title = `${o.customerName} — ${o.description} (${fmtBRL(o.total, lang)})`;
        cell.append(chip);
      }
      if (dayOrders.length > 3) {
        cell.append(el("span", "crm-sub-cell", `+${dayOrders.length - 3}`));
      }
      grid.append(cell);
    }

    card.append(grid);
    wrap.append(card);
    return wrap;
  }

  function renderBody() {
    bodyContainer.replaceChildren(
      state.tab === "customers"
        ? renderCustomersTab()
        : state.tab === "calendar"
          ? renderCalendarTab()
          : renderOrdersTab()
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
