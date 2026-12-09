/**
 * Multi-Item Commercial Quote Builder + Saved History.
 * Integrates with Customers, Inventory Products, Studio Settings (PIX),
 * WhatsApp sharing, printable PDF, and 1-click conversion to CRM Order.
 */

import {
  buildWhatsAppUrl,
  deleteQuote,
  formatMoney,
  getStudioSettings,
  listCustomers,
  listInventory,
  listQuotes,
  saveOrder,
  saveQuote,
} from "./db.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildQuoteMessage(q, lang) {
  const isPt = lang === "pt";
  const lines = [
    `*${q.sellerName || "Sala de Máquinas 3D"}*`,
    `${isPt ? "Orçamento" : "Quote"} *#${q.quoteNumber}*`,
    q.customerName ? `${isPt ? "Cliente" : "Customer"}: ${q.customerName}` : "",
    "",
    isPt ? "*Itens:*" : "*Items:*",
  ];
  for (const it of q.items || []) {
    const qty = Math.max(1, Number(it.qty) || 1);
    const price = Math.max(0, Number(it.unitPrice) || 0);
    const disc = Math.min(100, Math.max(0, Number(it.discountPct) || 0));
    const lineTotal = qty * price * (1 - disc / 100);
    lines.push(
      `• ${qty}× ${it.name}${it.description ? ` (${it.description})` : ""} — ${formatMoney(lineTotal, lang)}${disc > 0 ? ` (-${disc}%)` : ""}`
    );
  }
  lines.push("");
  if (q.globalDiscountPct > 0) {
    lines.push(`${isPt ? "Desconto geral" : "Global discount"}: -${q.globalDiscountPct}%`);
  }
  if (q.shipping > 0) {
    lines.push(`${isPt ? "Frete" : "Shipping"}: ${formatMoney(q.shipping, lang)}`);
  }
  lines.push(`*${isPt ? "Total" : "Total"}: ${formatMoney(q.total, lang)}*`);
  if (q.leadTime) lines.push(`${isPt ? "Prazo estimado" : "Lead time"}: ${q.leadTime}`);
  if (q.validityDays) {
    lines.push(`${isPt ? "Validade" : "Valid for"}: ${q.validityDays} ${isPt ? "dias" : "days"}`);
  }
  if (q.pixKey) {
    lines.push("", `*PIX:* ${q.pixKey}`);
  }
  if (q.notes) {
    lines.push("", q.notes);
  }
  return lines.filter((l, idx) => l !== "" || (idx > 0 && lines[idx - 1] !== "")).join("\n");
}

function openPrintableQuote(q, lang) {
  const isPt = lang === "pt";
  const win = window.open("", "_blank", "noopener,noreferrer");
  if (!win) return;
  const rows = (q.items || [])
    .map((it) => {
      const qty = Math.max(1, Number(it.qty) || 1);
      const price = Math.max(0, Number(it.unitPrice) || 0);
      const disc = Math.min(100, Math.max(0, Number(it.discountPct) || 0));
      const lineTotal = qty * price * (1 - disc / 100);
      return `<tr>
        <td><strong>${escapeHtml(it.name)}</strong>${it.description ? `<br><small style="color:#5b6764">${escapeHtml(it.description)}</small>` : ""}</td>
        <td style="text-align:center">${qty}</td>
        <td style="text-align:right">${escapeHtml(formatMoney(price, lang))}</td>
        <td style="text-align:right">${disc > 0 ? `${disc}%` : "—"}</td>
        <td style="text-align:right"><strong>${escapeHtml(formatMoney(lineTotal, lang))}</strong></td>
      </tr>`;
    })
    .join("");

  const html = `<!DOCTYPE html>
<html lang="${isPt ? "pt-BR" : "en"}"><head><meta charset="UTF-8"><title>${escapeHtml(q.quoteNumber)}</title>
<style>
  body{font-family:Inter,-apple-system,sans-serif;color:#27312d;margin:0;padding:36px;background:#fff}
  .doc{max-width:760px;margin:0 auto}
  .top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #1C5F67;padding-bottom:16px;margin-bottom:20px}
  h1{margin:0;font-size:22px;color:#1C5F67}
  .meta{font-size:13px;color:#55635f;margin-top:4px}
  table{width:100%;border-collapse:collapse;margin:18px 0}
  th,td{padding:10px 8px;border-bottom:1px solid #e2e8e8;font-size:13.5px}
  th{text-align:left;color:#55635f;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
  .totals{margin-left:auto;width:280px;margin-top:16px;font-size:14px}
  .totals div{display:flex;justify-content:space-between;padding:5px 0}
  .totals .grand{font-size:18px;font-weight:700;color:#1C5F67;border-top:2px solid #1C5F67;padding-top:10px;margin-top:6px}
  .box{background:#f4f7f7;border:1px solid #dbe4e4;border-radius:10px;padding:12px 16px;margin-top:18px;font-size:13px}
  @media print{.no-print{display:none} body{padding:12px}}
</style></head><body><div class="doc">
  <div class="top">
    <div><h1>${escapeHtml(q.sellerName || "Sala de Máquinas 3D")}</h1>
      <div class="meta">${q.sellerPhone ? `${isPt ? "Contato" : "Phone"}: ${escapeHtml(q.sellerPhone)}` : ""}</div>
    </div>
    <div style="text-align:right">
      <div style="font-weight:700;font-size:16px">${isPt ? "ORÇAMENTO" : "QUOTE"} #${escapeHtml(q.quoteNumber)}</div>
      <div class="meta">${(q.createdAt || new Date().toISOString()).slice(0, 10)} · ${isPt ? "Validade" : "Valid"}: ${q.validityDays}d</div>
    </div>
  </div>
  <div class="box">
    <strong>${isPt ? "Cliente" : "Customer"}:</strong> ${escapeHtml(q.customerName || "—")}
    ${q.customerWhatsapp ? ` · <strong>WhatsApp:</strong> ${escapeHtml(q.customerWhatsapp)}` : ""}
    ${q.leadTime ? ` · <strong>${isPt ? "Prazo" : "Lead time"}:</strong> ${escapeHtml(q.leadTime)}` : ""}
  </div>
  <table>
    <thead><tr>
      <th>${isPt ? "Item" : "Item"}</th>
      <th style="text-align:center">${isPt ? "Qtd" : "Qty"}</th>
      <th style="text-align:right">${isPt ? "Unit." : "Unit"}</th>
      <th style="text-align:right">${isPt ? "Desc." : "Disc."}</th>
      <th style="text-align:right">${isPt ? "Subtotal" : "Subtotal"}</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="totals">
    <div><span>Subtotal</span><span>${escapeHtml(formatMoney(q.subtotal, lang))}</span></div>
    ${q.globalDiscountPct > 0 ? `<div><span>${isPt ? "Desconto" : "Discount"} (${q.globalDiscountPct}%)</span><span>−${escapeHtml(formatMoney(q.subtotal * (q.globalDiscountPct / 100), lang))}</span></div>` : ""}
    ${q.shipping > 0 ? `<div><span>${isPt ? "Frete" : "Shipping"}</span><span>${escapeHtml(formatMoney(q.shipping, lang))}</span></div>` : ""}
    <div class="grand"><span>Total</span><span>${escapeHtml(formatMoney(q.total, lang))}</span></div>
  </div>
  ${q.pixKey ? `<div class="box"><strong>PIX:</strong> ${escapeHtml(q.pixKey)}</div>` : ""}
  ${q.notes ? `<div class="box"><strong>${isPt ? "Observações" : "Notes"}:</strong> ${escapeHtml(q.notes)}</div>` : ""}
  <div class="no-print" style="margin-top:24px;text-align:right">
    <button onclick="window.print()" style="background:#1C5F67;color:#fff;border:none;padding:10px 18px;border-radius:8px;cursor:pointer;font-weight:600">${isPt ? "Imprimir / Salvar PDF" : "Print / Save PDF"}</button>
  </div>
</div></body></html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
}

export function buildQuotesView({ t, getLang, onBack, onDataChanged }) {
  const lang = getLang();
  const isPt = lang === "pt";
  const settings = getStudioSettings();
  const root = el("div", "sheet-wrap studio-module-wrap");

  const state = {
    tab: "builder", // "builder" | "history"
    customers: [],
    products: [],
    quotes: [],
    draft: {
      quoteNumber: `ORC-${Date.now().toString().slice(-5)}`,
      validityDays: 7,
      sellerName: settings.studioName || "Sala de Máquinas 3D",
      sellerPhone: settings.sellerPhone || "",
      pixKey: settings.pixKey || "",
      customerId: "",
      customerName: "",
      customerWhatsapp: "",
      leadTime: isPt ? "5 dias úteis" : "5 business days",
      globalDiscountPct: 0,
      shipping: 0,
      notes: "",
      items: [{ name: "", description: "", qty: 1, unitPrice: 0, discountPct: 0 }],
    },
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
    el("h1", "sheet-title", isPt ? "Gerador de Orçamentos" : "Quote Generator"),
    el(
      "p",
      "sheet-sub",
      isPt
        ? "Monte propostas multi-item, importe do estoque, envie no WhatsApp com PIX ou gere PDF."
        : "Build multi-item quotes, import from inventory, share on WhatsApp with PIX, or export PDF."
    )
  );
  header.append(headLeft);
  root.append(header);

  // Toolbar
  const toolbar = el("div", "crm-toolbar");
  const tabsWrap = el("div", "lang-switch");
  const tabBuilder = el("button", "lang-btn is-active", isPt ? "Novo Orçamento" : "New Quote");
  tabBuilder.type = "button";
  const tabHistory = el("button", "lang-btn", isPt ? "Histórico" : "History");
  tabHistory.type = "button";
  tabsWrap.append(tabBuilder, tabHistory);
  const feedback = el("span", "crm-feedback");
  toolbar.append(tabsWrap, feedback);
  root.append(toolbar);

  const bodySlot = el("div", "studio-list-slot");
  root.append(bodySlot);

  function showToast(msg) {
    feedback.textContent = msg;
    setTimeout(() => {
      if (feedback.textContent === msg) feedback.textContent = "";
    }, 3200);
  }

  tabBuilder.addEventListener("click", () => {
    state.tab = "builder";
    tabBuilder.classList.add("is-active");
    tabHistory.classList.remove("is-active");
    renderBody();
  });
  tabHistory.addEventListener("click", () => {
    state.tab = "history";
    tabHistory.classList.add("is-active");
    tabBuilder.classList.remove("is-active");
    renderBody();
  });

  function computeDraftTotals() {
    const subtotal = state.draft.items.reduce((sum, it) => {
      const q = Math.max(1, Number(it.qty) || 1);
      const p = Math.max(0, Number(it.unitPrice) || 0);
      const d = Math.min(100, Math.max(0, Number(it.discountPct) || 0));
      return sum + q * p * (1 - d / 100);
    }, 0);
    const gDisc = Math.min(100, Math.max(0, Number(state.draft.globalDiscountPct) || 0));
    const ship = Math.max(0, Number(state.draft.shipping) || 0);
    const total = Math.max(0, subtotal * (1 - gDisc / 100) + ship);
    return { subtotal, total };
  }

  function renderBuilder() {
    const wrap = el("div", "studio-quote-layout");
    const mainCard = el("div", "sheet-card studio-inline-card");

    const mk = (lbl, node) => {
      const w = el("label", "pricing-field");
      w.append(el("span", "pricing-label", lbl), node);
      return w;
    };

    // Customer & quote meta
    const metaGrid = el("div", "studio-form-grid");

    const custSel = el("select", "pricing-input");
    const emptyOpt = document.createElement("option");
    emptyOpt.value = "";
    emptyOpt.textContent = isPt ? "— Selecionar cliente cadastrado —" : "— Select saved customer —";
    custSel.append(emptyOpt);
    for (const c of state.customers) {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = `${c.name}${c.whatsapp ? ` (${c.whatsapp})` : ""}`;
      if (state.draft.customerId === c.id) opt.selected = true;
      custSel.append(opt);
    }

    const custNameInp = el("input", "pricing-input");
    custNameInp.placeholder = isPt ? "Nome do cliente *" : "Customer name *";
    custNameInp.value = state.draft.customerName;
    custNameInp.addEventListener("input", () => {
      state.draft.customerName = custNameInp.value;
    });

    const custWaInp = el("input", "pricing-input");
    custWaInp.placeholder = "(11) 99999-9999";
    custWaInp.value = state.draft.customerWhatsapp;
    custWaInp.addEventListener("input", () => {
      state.draft.customerWhatsapp = custWaInp.value;
    });

    custSel.addEventListener("change", () => {
      const c = state.customers.find((x) => x.id === custSel.value);
      state.draft.customerId = c ? c.id : "";
      if (c) {
        state.draft.customerName = c.name;
        state.draft.customerWhatsapp = c.whatsapp || "";
        custNameInp.value = c.name;
        custWaInp.value = c.whatsapp || "";
      }
    });

    const numInp = el("input", "pricing-input mono");
    numInp.value = state.draft.quoteNumber;
    numInp.addEventListener("input", () => {
      state.draft.quoteNumber = numInp.value;
    });

    const leadInp = el("input", "pricing-input");
    leadInp.value = state.draft.leadTime;
    leadInp.addEventListener("input", () => {
      state.draft.leadTime = leadInp.value;
    });

    const pixInp = el("input", "pricing-input");
    pixInp.placeholder = isPt ? "Chave PIX opcional" : "Optional PIX key";
    pixInp.value = state.draft.pixKey;
    pixInp.addEventListener("input", () => {
      state.draft.pixKey = pixInp.value;
    });

    metaGrid.append(
      mk(isPt ? "Cliente cadastrado" : "Saved customer", custSel),
      mk(isPt ? "Nome do cliente" : "Customer name", custNameInp),
      mk("WhatsApp", custWaInp),
      mk(isPt ? "Nº do Orçamento" : "Quote #", numInp),
      mk(isPt ? "Prazo de entrega" : "Lead time", leadInp),
      mk(isPt ? "Chave PIX" : "PIX Key", pixInp)
    );
    mainCard.append(metaGrid);

    // Line items header + Import from inventory
    const itemsHead = el("div", "studio-items-head");
    itemsHead.append(el("h3", "studio-card-title", isPt ? "Itens do Orçamento" : "Line Items"));
    const itemTools = el("div", "studio-qty-controls");
    if (state.products.length > 0) {
      const prodSel = el("select", "pricing-input studio-compact-select");
      const p0 = document.createElement("option");
      p0.value = "";
      p0.textContent = isPt ? "+ Importar do Estoque…" : "+ Import from Inventory…";
      prodSel.append(p0);
      for (const p of state.products) {
        const opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = `${p.name} (${formatMoney(p.salePrice || p.unitCost, lang)})`;
        prodSel.append(opt);
      }
      prodSel.addEventListener("change", () => {
        const prod = state.products.find((x) => x.id === prodSel.value);
        if (!prod) return;
        state.draft.items.push({
          name: prod.name,
          description: prod.category || "",
          qty: 1,
          unitPrice: prod.salePrice || prod.unitCost || 0,
          discountPct: 0,
        });
        renderBody();
      });
      itemTools.append(prodSel);
    }
    const addItemBtn = el("button", "btn btn-secondary btn-xs", isPt ? "+ Adicionar item" : "+ Add item");
    addItemBtn.type = "button";
    addItemBtn.addEventListener("click", () => {
      state.draft.items.push({ name: "", description: "", qty: 1, unitPrice: 0, discountPct: 0 });
      renderBody();
    });
    itemTools.append(addItemBtn);
    itemsHead.append(itemTools);
    mainCard.append(itemsHead);

    // Items list
    const totalValEl = el("strong", "studio-quote-total-val");
    const subtotalValEl = el("span", "mono");

    function updateLiveTotals() {
      const { subtotal, total } = computeDraftTotals();
      subtotalValEl.textContent = formatMoney(subtotal, lang);
      totalValEl.textContent = formatMoney(total, lang);
    }

    const itemsWrap = el("div", "studio-quote-items");
    state.draft.items.forEach((it, idx) => {
      const row = el("div", "studio-quote-item-row");
      const nInp = el("input", "pricing-input");
      nInp.placeholder = isPt ? "Nome do item *" : "Item name *";
      nInp.value = it.name;
      nInp.addEventListener("input", () => {
        it.name = nInp.value;
      });

      const dInp = el("input", "pricing-input");
      dInp.placeholder = isPt ? "Cor / detalhes" : "Color / details";
      dInp.value = it.description;
      dInp.addEventListener("input", () => {
        it.description = dInp.value;
      });

      const qInp = el("input", "pricing-input mono");
      qInp.type = "number";
      qInp.min = "1";
      qInp.value = String(it.qty);
      qInp.title = isPt ? "Quantidade" : "Quantity";
      qInp.addEventListener("input", () => {
        it.qty = Math.max(1, Number(qInp.value) || 1);
        updateLiveTotals();
      });

      const pInp = el("input", "pricing-input mono");
      pInp.type = "number";
      pInp.min = "0";
      pInp.step = "0.01";
      pInp.value = String(it.unitPrice);
      pInp.title = isPt ? "Preço unitário" : "Unit price";
      pInp.addEventListener("input", () => {
        it.unitPrice = Math.max(0, Number(pInp.value) || 0);
        updateLiveTotals();
      });

      const rmBtn = el("button", "btn btn-ghost btn-xs crm-btn-danger", "×");
      rmBtn.type = "button";
      rmBtn.disabled = state.draft.items.length === 1;
      rmBtn.addEventListener("click", () => {
        state.draft.items.splice(idx, 1);
        renderBody();
      });

      row.append(nInp, dInp, qInp, pInp, rmBtn);
      itemsWrap.append(row);
    });
    mainCard.append(itemsWrap);

    // Discount, shipping, notes
    const extraGrid = el("div", "studio-form-grid");
    const discInp = el("input", "pricing-input mono");
    discInp.type = "number";
    discInp.min = "0";
    discInp.max = "100";
    discInp.value = String(state.draft.globalDiscountPct);
    discInp.addEventListener("input", () => {
      state.draft.globalDiscountPct = Number(discInp.value) || 0;
      updateLiveTotals();
    });

    const shipInp = el("input", "pricing-input mono");
    shipInp.type = "number";
    shipInp.min = "0";
    shipInp.step = "0.01";
    shipInp.value = String(state.draft.shipping);
    shipInp.addEventListener("input", () => {
      state.draft.shipping = Number(shipInp.value) || 0;
      updateLiveTotals();
    });

    const notesInp = el("input", "pricing-input");
    notesInp.placeholder = isPt ? "Condições de pagamento, observações…" : "Payment terms, notes…";
    notesInp.value = state.draft.notes;
    notesInp.addEventListener("input", () => {
      state.draft.notes = notesInp.value;
    });

    extraGrid.append(
      mk(isPt ? "Desconto geral (%)" : "Global discount (%)", discInp),
      mk(isPt ? "Frete" : "Shipping", shipInp),
      mk(isPt ? "Observações" : "Notes", notesInp)
    );
    mainCard.append(extraGrid);

    // Summary bar + Actions
    const summaryBar = el("div", "studio-quote-summary");
    const totalsBox = el("div", "studio-quote-totals");
    const subRow = el("div", "studio-quote-subrow");
    subRow.append(el("span", "", "Subtotal: "), subtotalValEl);
    totalsBox.append(subRow, totalValEl);
    updateLiveTotals();

    const actGroup = el("div", "studio-form-actions");
    const btnSave = el("button", "btn btn-primary btn-sm", isPt ? "Salvar" : "Save");
    btnSave.type = "button";
    const btnWa = el("button", "btn btn-secondary btn-sm", "WhatsApp");
    btnWa.type = "button";
    const btnPdf = el("button", "btn btn-secondary btn-sm", "PDF");
    btnPdf.type = "button";
    const btnOrder = el("button", "btn btn-ghost btn-sm", isPt ? "Virar Pedido" : "Create Order");
    btnOrder.type = "button";

    function currentQuoteObject() {
      const { subtotal, total } = computeDraftTotals();
      return {
        ...state.draft,
        items: state.draft.items.filter((i) => i.name.trim() || i.unitPrice > 0),
        subtotal,
        total,
      };
    }

    btnSave.addEventListener("click", async () => {
      const q = currentQuoteObject();
      if (!q.items.length) {
        showToast(isPt ? "Adicione pelo menos um item." : "Add at least one item.");
        return;
      }
      await saveQuote(q);
      showToast(isPt ? "Orçamento salvo no histórico." : "Quote saved to history.");
      await reload();
    });

    btnWa.addEventListener("click", () => {
      const q = currentQuoteObject();
      const msg = buildQuoteMessage(q, lang);
      window.open(buildWhatsAppUrl(q.customerWhatsapp, msg), "_blank", "noopener,noreferrer");
    });

    btnPdf.addEventListener("click", () => {
      const q = currentQuoteObject();
      openPrintableQuote(q, lang);
    });

    btnOrder.addEventListener("click", async () => {
      const q = currentQuoteObject();
      if (!q.items.length) {
        showToast(isPt ? "Adicione pelo menos um item." : "Add at least one item.");
        return;
      }
      const desc = q.items.map((i) => `${i.qty}× ${i.name || "Item"}`).join(", ");
      await saveOrder({
        customerId: q.customerId,
        customerName: q.customerName || "Cliente avulso",
        customerWhatsapp: q.customerWhatsapp,
        description: desc,
        qty: q.items.reduce((s, i) => s + (Number(i.qty) || 1), 0),
        total: q.total,
        priceUnit: q.total,
        profitTotal: q.total * 0.5,
        status: "approved",
        paymentStatus: "pending",
        leadTime: q.leadTime,
        quoteText: buildQuoteMessage(q, lang),
      });
      showToast(isPt ? "Pedido criado no CRM!" : "Order created in CRM!");
      if (typeof onDataChanged === "function") onDataChanged();
    });

    actGroup.append(btnSave, btnWa, btnPdf, btnOrder);
    summaryBar.append(totalsBox, actGroup);
    mainCard.append(summaryBar);

    wrap.append(mainCard);
    return wrap;
  }

  function renderHistory() {
    if (state.quotes.length === 0) {
      return el(
        "div",
        "crm-empty",
        isPt ? "Nenhum orçamento salvo ainda." : "No saved quotes yet."
      );
    }
    const card = el("div", "sheet-card crm-table-card");
    const scroll = el("div", "table-scroll");
    const table = el("table", "sheet-table crm-table");
    const thead = document.createElement("thead");
    const hrow = document.createElement("tr");
    for (const h of [
      isPt ? "Número" : "Number",
      isPt ? "Data" : "Date",
      isPt ? "Cliente" : "Customer",
      isPt ? "Itens" : "Items",
      "Total",
      "",
    ]) {
      hrow.append(el("th", "", h));
    }
    thead.append(hrow);
    const tbody = document.createElement("tbody");

    for (const q of state.quotes) {
      const tr = document.createElement("tr");
      tr.append(
        el("td", "mono", `#${q.quoteNumber}`),
        el("td", "mono", (q.createdAt || "").slice(0, 10)),
        el("td", "", q.customerName || "—"),
        el("td", "", `${(q.items || []).length} ${(q.items || []).length === 1 ? "item" : "itens"}`),
        el("td", "mono", formatMoney(q.total, lang))
      );
      const actTd = el("td", "crm-actions-cell");
      const waBtn = el("button", "btn btn-ghost btn-xs", "WhatsApp");
      waBtn.type = "button";
      waBtn.addEventListener("click", () => {
        window.open(buildWhatsAppUrl(q.customerWhatsapp, buildQuoteMessage(q, lang)), "_blank", "noopener,noreferrer");
      });
      const pdfBtn = el("button", "btn btn-ghost btn-xs", "PDF");
      pdfBtn.type = "button";
      pdfBtn.addEventListener("click", () => openPrintableQuote(q, lang));
      const delBtn = el("button", "btn btn-ghost btn-xs crm-btn-danger", isPt ? "Excluir" : "Delete");
      delBtn.type = "button";
      delBtn.addEventListener("click", async () => {
        await deleteQuote(q.id);
        await reload();
      });
      actTd.append(waBtn, pdfBtn, delBtn);
      tr.append(actTd);
      tbody.append(tr);
    }

    table.append(thead, tbody);
    scroll.append(table);
    card.append(scroll);
    return card;
  }

  function renderBody() {
    bodySlot.replaceChildren(state.tab === "builder" ? renderBuilder() : renderHistory());
  }

  async function reload() {
    const [customers, products, quotes] = await Promise.all([
      listCustomers(),
      listInventory("product"),
      listQuotes(),
    ]);
    state.customers = customers;
    state.products = products;
    state.quotes = quotes;
    renderBody();
  }

  reload();
  return root;
}
