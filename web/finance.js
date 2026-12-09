/**
 * Clean Finance & Studio Settings view backed by IndexedDB (web/db.js).
 * Includes Cash Flow KPIs, SVG bar chart, Income/Expense logs, CSV export,
 * and Studio Settings (PIX key, currency, auto-sync).
 */

import {
  deleteTransaction,
  exportFinanceCsv,
  formatMoney,
  getStudioSettings,
  listOrders,
  listTransactions,
  saveStudioSettings,
  saveTransaction,
} from "./db.js";

const INCOME_CATEGORIES = ["Pedido 3D", "Vendas", "Consultoria", "Outros"];
const EXPENSE_CATEGORIES = ["Filamentos", "Insumos", "Energia", "Manutenção", "Embalagem", "Frete", "Marketing", "Outros"];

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

function currentMonthKey() {
  return new Date().toISOString().slice(0, 7);
}

function shiftMonth(ym, delta) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function formatMonthLabel(ym, lang) {
  if (ym === "all") return lang === "pt" ? "Todo o período" : "All time";
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1, 1);
  return new Intl.DateTimeFormat(lang === "pt" ? "pt-BR" : "en-US", {
    month: "long",
    year: "numeric",
  }).format(d);
}

export function buildFinanceView({ t, getLang, onBack, onDataChanged }) {
  const lang = getLang();
  const isPt = lang === "pt";
  const root = el("div", "sheet-wrap studio-module-wrap");

  const state = {
    tab: "overview", // "overview" | "income" | "expense" | "settings"
    month: currentMonthKey(),
    transactions: [],
    orders: [],
    formType: null, // "income" | "expense" | null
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
    el("h1", "sheet-title", isPt ? "Financeiro & Estúdio" : "Finance & Studio"),
    el(
      "p",
      "sheet-sub",
      isPt
        ? "Fluxo de caixa, valores a receber, despesas e configurações de PIX e moeda."
        : "Cash flow, receivables, expenses, and studio PIX & currency settings."
    )
  );

  const headRight = el("div", "sheet-head-right crm-header-actions");
  const btnAddIn = el("button", "btn btn-primary btn-sm", isPt ? "+ Entrada" : "+ Income");
  btnAddIn.type = "button";
  const btnAddOut = el("button", "btn btn-secondary btn-sm", isPt ? "+ Despesa" : "+ Expense");
  btnAddOut.type = "button";
  const btnCsv = el("button", "btn btn-ghost btn-sm", "CSV");
  btnCsv.type = "button";
  headRight.append(btnAddIn, btnAddOut, btnCsv);
  header.append(headLeft, headRight);
  root.append(header);

  // Month Navigator + Tabs
  const kpiStrip = el("div", "crm-kpi-grid");
  root.append(kpiStrip);

  const toolbar = el("div", "crm-toolbar");
  const tabsWrap = el("div", "lang-switch");
  const tabDefs = [
    ["overview", isPt ? "Visão Geral" : "Overview"],
    ["income", isPt ? "Entradas" : "Income"],
    ["expense", isPt ? "Saídas" : "Expenses"],
    ["settings", isPt ? "Configurações" : "Settings"],
  ];
  const tabBtns = new Map();
  for (const [key, label] of tabDefs) {
    const b = el("button", `lang-btn${state.tab === key ? " is-active" : ""}`, label);
    b.type = "button";
    b.addEventListener("click", () => {
      state.tab = key;
      for (const [k, btn] of tabBtns.entries()) btn.classList.toggle("is-active", k === key);
      renderBody();
    });
    tabBtns.set(key, b);
    tabsWrap.append(b);
  }

  const monthBar = el("div", "studio-month-bar");
  const prevBtn = el("button", "btn btn-ghost btn-xs", "‹");
  prevBtn.type = "button";
  const monthLabel = el("span", "studio-month-label", formatMonthLabel(state.month, lang));
  const nextBtn = el("button", "btn btn-ghost btn-xs", "›");
  nextBtn.type = "button";
  const allBtn = el("button", "btn btn-ghost btn-xs", isPt ? "Tudo" : "All");
  allBtn.type = "button";

  prevBtn.addEventListener("click", () => {
    state.month = state.month === "all" ? currentMonthKey() : shiftMonth(state.month, -1);
    monthLabel.textContent = formatMonthLabel(state.month, lang);
    renderKpis();
    renderBody();
  });
  nextBtn.addEventListener("click", () => {
    state.month = state.month === "all" ? currentMonthKey() : shiftMonth(state.month, 1);
    monthLabel.textContent = formatMonthLabel(state.month, lang);
    renderKpis();
    renderBody();
  });
  allBtn.addEventListener("click", () => {
    state.month = state.month === "all" ? currentMonthKey() : "all";
    monthLabel.textContent = formatMonthLabel(state.month, lang);
    allBtn.classList.toggle("is-active", state.month === "all");
    renderKpis();
    renderBody();
  });
  monthBar.append(prevBtn, monthLabel, nextBtn, allBtn);

  const feedback = el("span", "crm-feedback");
  toolbar.append(tabsWrap, monthBar, feedback);
  root.append(toolbar);

  const formSlot = el("div", "studio-form-slot");
  const bodySlot = el("div", "studio-list-slot");
  root.append(formSlot, bodySlot);

  function showToast(msg) {
    feedback.textContent = msg;
    setTimeout(() => {
      if (feedback.textContent === msg) feedback.textContent = "";
    }, 3000);
  }

  btnAddIn.addEventListener("click", () => {
    state.formType = state.formType === "income" ? null : "income";
    renderForm();
  });
  btnAddOut.addEventListener("click", () => {
    state.formType = state.formType === "expense" ? null : "expense";
    renderForm();
  });
  btnCsv.addEventListener("click", async () => {
    const csv = await exportFinanceCsv();
    downloadTextFile(`financeiro_sdm3d_${new Date().toISOString().slice(0, 10)}.csv`, csv, "text/csv;charset=utf-8");
    showToast(isPt ? "CSV financeiro exportado." : "Finance CSV exported.");
  });

  function filteredTx() {
    if (state.month === "all") return state.transactions;
    return state.transactions.filter((tx) => String(tx.date || "").startsWith(state.month));
  }

  function renderKpis() {
    kpiStrip.replaceChildren();
    const txs = filteredTx();
    const received = txs.filter((tx) => tx.type === "income").reduce((s, tx) => s + (Number(tx.amount) || 0), 0);
    const expenses = txs.filter((tx) => tx.type === "expense").reduce((s, tx) => s + (Number(tx.amount) || 0), 0);
    const receivable = state.orders
      .filter((o) => o.status !== "cancelled" && o.status !== "delivered" && o.paymentStatus !== "paid")
      .reduce((s, o) => s + (Number(o.total) || 0), 0);
    const balance = received - expenses;

    const kpis = [
      [isPt ? "Recebido" : "Received", formatMoney(received, lang), "is-positive"],
      [isPt ? "A Receber (Pedidos)" : "Receivable (Orders)", formatMoney(receivable, lang), ""],
      [isPt ? "Despesas" : "Expenses", formatMoney(expenses, lang), "is-negative"],
      [isPt ? "Saldo Líquido" : "Net Balance", formatMoney(balance, lang), balance >= 0 ? "is-positive" : "is-negative"],
    ];
    for (const [label, val, tone] of kpis) {
      const box = el("div", `crm-kpi-card ${tone}`.trim());
      box.append(el("span", "crm-kpi-label", label), el("strong", "crm-kpi-val", val));
      kpiStrip.append(box);
    }
  }

  function renderForm() {
    formSlot.replaceChildren();
    if (!state.formType) return;
    const isInc = state.formType === "income";
    const card = el("div", "sheet-card studio-inline-card");
    card.append(
      el(
        "h3",
        "studio-card-title",
        isInc ? (isPt ? "Nova Entrada" : "New Income") : isPt ? "Nova Despesa" : "New Expense"
      )
    );

    const form = el("form", "studio-form-grid");
    const descInp = el("input", "pricing-input");
    descInp.required = true;
    descInp.placeholder = isInc
      ? isPt
        ? "Ex: Venda kit organizador"
        : "e.g. Organizer kit sale"
      : isPt
        ? "Ex: Compra 2 rolos PLA Preto"
        : "e.g. 2 spools Black PLA";

    const amountInp = el("input", "pricing-input");
    amountInp.type = "number";
    amountInp.required = true;
    amountInp.min = "0.01";
    amountInp.step = "0.01";
    amountInp.placeholder = "0.00";

    const catSel = el("select", "pricing-input");
    for (const c of isInc ? INCOME_CATEGORIES : EXPENSE_CATEGORIES) {
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = c;
      catSel.append(opt);
    }

    const dateInp = el("input", "pricing-input");
    dateInp.type = "date";
    dateInp.value = new Date().toISOString().slice(0, 10);

    const mk = (lbl, node) => {
      const w = el("label", "pricing-field");
      w.append(el("span", "pricing-label", lbl), node);
      return w;
    };

    form.append(
      mk(isPt ? "Descrição *" : "Description *", descInp),
      mk(isPt ? "Valor *" : "Amount *", amountInp),
      mk(isPt ? "Categoria" : "Category", catSel),
      mk(isPt ? "Data" : "Date", dateInp)
    );

    const actions = el("div", "studio-form-actions studio-form-span");
    const submitBtn = el("button", "btn btn-primary btn-sm", isPt ? "Salvar lançamento" : "Save entry");
    submitBtn.type = "submit";
    const cancelBtn = el("button", "btn btn-ghost btn-sm", isPt ? "Cancelar" : "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      state.formType = null;
      renderForm();
    });
    actions.append(submitBtn, cancelBtn);
    form.append(actions);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      await saveTransaction({
        type: state.formType,
        description: descInp.value,
        amount: Number(amountInp.value) || 0,
        category: catSel.value,
        date: dateInp.value,
      });
      state.formType = null;
      showToast(isPt ? "Lançamento salvo." : "Entry saved.");
      await reload();
    });

    card.append(form);
    formSlot.append(card);
  }

  function renderChart(txs) {
    const card = el("div", "sheet-card studio-chart-card");
    card.append(el("h3", "studio-card-title", isPt ? "Fluxo de Caixa" : "Cash Flow"));

    // Group by bucket (YYYY-MM if "all", else DD)
    const buckets = new Map();
    for (const tx of txs) {
      const key = state.month === "all" ? String(tx.date || "").slice(0, 7) : String(tx.date || "").slice(8, 10);
      if (!key) continue;
      if (!buckets.has(key)) buckets.set(key, { inc: 0, exp: 0 });
      const b = buckets.get(key);
      if (tx.type === "income") b.inc += Number(tx.amount) || 0;
      else b.exp += Number(tx.amount) || 0;
    }

    const keys = Array.from(buckets.keys()).sort();
    if (keys.length === 0) {
      card.append(
        el(
          "p",
          "studio-muted-note",
          isPt ? "Sem movimentações neste período." : "No transactions in this period."
        )
      );
      return card;
    }

    const maxVal = Math.max(
      1,
      ...keys.map((k) => Math.max(buckets.get(k).inc, buckets.get(k).exp))
    );

    const barsWrap = el("div", "studio-bar-chart");
    for (const k of keys.slice(-14)) {
      const { inc, exp } = buckets.get(k);
      const col = el("div", "studio-bar-col");
      const pair = el("div", "studio-bar-pair");

      const incBar = el("div", "studio-bar is-income");
      incBar.style.height = `${Math.max(4, Math.round((inc / maxVal) * 100))}%`;
      incBar.title = `${isPt ? "Entradas" : "Income"}: ${formatMoney(inc, lang)}`;

      const expBar = el("div", "studio-bar is-expense");
      expBar.style.height = `${Math.max(4, Math.round((exp / maxVal) * 100))}%`;
      expBar.title = `${isPt ? "Saídas" : "Expenses"}: ${formatMoney(exp, lang)}`;

      pair.append(incBar, expBar);
      col.append(pair, el("span", "studio-bar-label", k));
      barsWrap.append(col);
    }

    const legend = el("div", "studio-chart-legend");
    legend.innerHTML = `<span><i class="dot-in"></i>${isPt ? "Entradas" : "Income"}</span><span><i class="dot-out"></i>${isPt ? "Saídas" : "Expenses"}</span>`;
    card.append(barsWrap, legend);
    return card;
  }

  function renderTxTable(txs) {
    if (txs.length === 0) {
      return el(
        "div",
        "crm-empty",
        isPt ? "Nenhum lançamento encontrado neste período." : "No entries found for this period."
      );
    }
    const card = el("div", "sheet-card crm-table-card");
    const scroll = el("div", "table-scroll");
    const table = el("table", "sheet-table crm-table");
    const thead = document.createElement("thead");
    const hrow = document.createElement("tr");
    for (const h of [
      isPt ? "Data" : "Date",
      isPt ? "Categoria" : "Category",
      isPt ? "Descrição" : "Description",
      isPt ? "Valor" : "Amount",
      "",
    ]) {
      hrow.append(el("th", "", h));
    }
    thead.append(hrow);
    const tbody = document.createElement("tbody");

    for (const tx of txs) {
      const tr = document.createElement("tr");
      const isInc = tx.type === "income";
      tr.append(
        el("td", "mono", tx.date || ""),
        el("td", "", tx.category || ""),
        el("td", "", tx.description || ""),
        el("td", `mono ${isInc ? "tx-in" : "tx-out"}`, `${isInc ? "+" : "−"} ${formatMoney(tx.amount, lang)}`)
      );
      const actTd = el("td", "crm-actions-cell");
      const delBtn = el("button", "btn btn-ghost btn-xs crm-btn-danger", isPt ? "Excluir" : "Delete");
      delBtn.type = "button";
      delBtn.addEventListener("click", async () => {
        await deleteTransaction(tx.id);
        await reload();
      });
      actTd.append(delBtn);
      tr.append(actTd);
      tbody.append(tr);
    }
    table.append(thead, tbody);
    scroll.append(table);
    card.append(scroll);
    return card;
  }

  function renderSettingsTab() {
    const s = getStudioSettings();
    const card = el("div", "sheet-card studio-inline-card");
    card.append(
      el("h3", "studio-card-title", isPt ? "Configurações do Estúdio" : "Studio Settings"),
      el(
        "p",
        "studio-muted-note",
        isPt
          ? "Usado automaticamente nos orçamentos, mensagens de WhatsApp e integração financeira."
          : "Used automatically in quotes, WhatsApp messages, and finance auto-sync."
      )
    );

    const form = el("form", "studio-form-grid");
    const nameInp = el("input", "pricing-input");
    nameInp.value = s.studioName || "";
    const emailInp = el("input", "pricing-input");
    emailInp.type = "email";
    emailInp.placeholder = "estudio@example.com";
    emailInp.value = s.senderEmail || "";
    const phoneInp = el("input", "pricing-input");
    phoneInp.placeholder = "(11) 99999-9999";
    phoneInp.value = s.sellerPhone || "";
    const pixInp = el("input", "pricing-input");
    pixInp.placeholder = isPt ? "CPF, CNPJ, e-mail ou chave aleatória" : "PIX key";
    pixInp.value = s.pixKey || "";

    const currSel = el("select", "pricing-input");
    for (const c of ["BRL", "USD", "EUR", "GBP"]) {
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = c;
      if ((s.currency || "BRL") === c) opt.selected = true;
      currSel.append(opt);
    }

    const alertInp = el("input", "pricing-input");
    alertInp.type = "number";
    alertInp.min = "1";
    alertInp.max = "30";
    alertInp.value = String(s.deadlineAlertDays || 3);

    const syncChk = document.createElement("input");
    syncChk.type = "checkbox";
    syncChk.checked = Boolean(s.autoSyncFinance);

    const mk = (lbl, node) => {
      const w = el("label", "pricing-field");
      w.append(el("span", "pricing-label", lbl), node);
      return w;
    };

    form.append(
      mk(isPt ? "Nome do Estúdio / Vendedor" : "Studio / Seller Name", nameInp),
      mk(isPt ? "E-mail remetente (Contratos)" : "Sender Email (Contracts)", emailInp),
      mk(isPt ? "WhatsApp / Telefone" : "WhatsApp / Phone", phoneInp),
      mk(isPt ? "Chave PIX (enviada no orçamento)" : "PIX Key (included in quotes)", pixInp),
      mk(isPt ? "Moeda padrão" : "Default Currency", currSel),
      mk(isPt ? "Aviso de urgência (dias antes do prazo)" : "Urgency alert (days before due)", alertInp)
    );

    const syncLabel = el("label", "studio-check-row studio-form-span");
    syncLabel.append(
      syncChk,
      el(
        "span",
        "",
        isPt
          ? "Sincronizar automaticamente pedidos pagos e compras de estoque com o Financeiro"
          : "Auto-sync paid orders and inventory purchases to Finance"
      )
    );
    form.append(syncLabel);

    const actions = el("div", "studio-form-actions studio-form-span");
    const saveBtn = el("button", "btn btn-primary btn-sm", isPt ? "Salvar configurações" : "Save settings");
    saveBtn.type = "submit";
    actions.append(saveBtn);
    form.append(actions);

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      saveStudioSettings({
        studioName: nameInp.value.trim() || "Sala de Máquinas 3D",
        senderEmail: emailInp.value.trim(),
        sellerPhone: phoneInp.value.trim(),
        pixKey: pixInp.value.trim(),
        currency: currSel.value,
        deadlineAlertDays: Math.max(1, Number(alertInp.value) || 3),
        autoSyncFinance: syncChk.checked,
      });
      showToast(isPt ? "Configurações salvas." : "Settings saved.");
      renderKpis();
      if (typeof onDataChanged === "function") onDataChanged();
    });

    card.append(form);
    return card;
  }

  function renderBody() {
    bodySlot.replaceChildren();
    if (state.tab === "settings") {
      bodySlot.append(renderSettingsTab());
      return;
    }
    const txs = filteredTx();
    if (state.tab === "overview") {
      bodySlot.append(renderChart(txs), renderTxTable(txs));
    } else if (state.tab === "income") {
      bodySlot.append(renderTxTable(txs.filter((tx) => tx.type === "income")));
    } else {
      bodySlot.append(renderTxTable(txs.filter((tx) => tx.type === "expense")));
    }
  }

  async function reload() {
    const [txs, orders] = await Promise.all([listTransactions(), listOrders()]);
    state.transactions = txs;
    state.orders = orders;
    renderKpis();
    renderBody();
  }

  reload();
  return root;
}
