/**
 * Consignment Management (Consignados) + Partner Stores + Loss-Liability Contract
 * with direct Gmail/Email dispatch from the configured studio email and printable PDF.
 */

import {
  deleteConsignment,
  deleteConsignmentStore,
  formatMoney,
  getStudioSettings,
  listConsignmentStores,
  listConsignments,
  listInventory,
  recordConsignmentPayment,
  saveConsignment,
  saveConsignmentStore,
  saveStudioSettings,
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

export function buildConsignmentContractText(c, settings = getStudioSettings(), lang = "pt") {
  const studioName = settings.studioName || "Sala de Máquinas 3D";
  const senderEmail = settings.senderEmail || "";
  const pixKey = settings.pixKey || "";
  const totalLotValue = (Number(c.qtyLeft) || 0) * (Number(c.unitPrice) || 0);
  const netUnit = (Number(c.unitPrice) || 0) * (1 - (Number(c.commissionPct) || 0) / 100);

  return [
    `TERMO / CONTRATO DE CONSIGNAÇÃO DE MERCADORIAS — #${c.contractNumber}`,
    `================================================================`,
    ``,
    `CONSIGNANTE: ${studioName}`,
    senderEmail ? `E-mail oficial: ${senderEmail}` : "",
    settings.sellerPhone ? `Contato: ${settings.sellerPhone}` : "",
    ``,
    `CONSIGNATÁRIO (ESTABELECIMENTO): ${c.storeName}`,
    c.storeDocument ? `CPF/CNPJ: ${c.storeDocument}` : "",
    c.storeContact ? `Responsável: ${c.storeContact}` : "",
    c.storeEmail ? `E-mail: ${c.storeEmail}` : "",
    c.storeAddress ? `Endereço: ${c.storeAddress}` : "",
    ``,
    `1. OBJETO DA CONSIGNAÇÃO`,
    `O Consignante entrega ao Consignatário, em regime de consignação para exposição e revenda, os seguintes itens:`,
    `• Produto: ${c.itemName}`,
    `• Quantidade entregue: ${c.qtyLeft} unidade(s)`,
    `• Valor unitário de referência: ${formatMoney(c.unitPrice, lang)}`,
    `• Comissão do estabelecimento: ${c.commissionPct || 0}% (repasse líquido por unidade vendida: ${formatMoney(netUnit, lang)})`,
    `• Valor total do lote em guarda: ${formatMoney(totalLotValue, lang)}`,
    `• Data de entrega: ${c.startDate || new Date().toISOString().slice(0, 10)}`,
    c.nextCheckDate ? `• Previsão de conferência: ${c.nextCheckDate}` : "",
    ``,
    `2. GUARDA, CONSERVAÇÃO E RESPONSABILIDADE INTEGRAL POR PERDAS`,
    `O estabelecimento Consignatário assume total e irrestrita responsabilidade pela guarda, conservação e integridade das mercadorias desde o momento do recebimento até sua efetiva venda ou devolução formal ao Consignante.`,
    `Em caso de perda, extravio, furto, roubo, quebra ou qualquer dano que impossibilite a comercialização ou devolução das peças em perfeito estado, é de responsabilidade exclusiva do Consignatário efetuar o pagamento integral (100% do valor unitário de referência: ${formatMoney(c.unitPrice, lang)} por unidade) referente a cada item faltante ou danificado, sem desconto de comissão.`,
    ``,
    `3. CONFERÊNCIA, ACERTO DE CONTAS E DEVOLUÇÃO`,
    `Na data de conferência acordada, será feita a contagem física das peças remanescentes. O valor devido referente às unidades vendidas (líquido de comissão) somado a eventuais perdas/extravios deverá ser quitado no ato da conferência.`,
    pixKey ? `Chave PIX para acerto: ${pixKey}` : "",
    `Peças não vendidas e em perfeito estado poderão ser devolvidas ao Consignante mediante conferência conjunta.`,
    ``,
    c.notes ? `Observações: ${c.notes}\n` : "",
    `Ao responder este e-mail com "DE ACORDO" ou assinar a via física/PDF, o Consignatário declara ciência e concordância integral com todos os termos acima.`,
    ``,
    `Atenciosamente,`,
    senderEmail ? `${studioName} (${senderEmail})` : studioName,
  ]
    .filter((line, idx, arr) => line !== "" || (idx > 0 && arr[idx - 1] !== ""))
    .join("\n");
}

export function buildGmailComposeUrl(toEmail, subject, body, senderEmail = "") {
  const params = new URLSearchParams({
    view: "cm",
    fs: "1",
    to: String(toEmail || "").trim(),
    su: subject,
    body,
  });
  if (senderEmail) params.set("authuser", String(senderEmail).trim());
  return `https://mail.google.com/mail/?${params.toString()}`;
}

function openPrintableContract(c, settings, lang) {
  const win = window.open("", "_blank", "noopener,noreferrer");
  if (!win) return;
  const studioName = settings.studioName || "Sala de Máquinas 3D";
  const senderEmail = settings.senderEmail || "";
  const totalLotValue = (Number(c.qtyLeft) || 0) * (Number(c.unitPrice) || 0);
  const netUnit = (Number(c.unitPrice) || 0) * (1 - (Number(c.commissionPct) || 0) / 100);

  const html = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8"><title>Contrato Consignação #${escapeHtml(c.contractNumber)}</title>
<style>
  body{font-family:Inter,-apple-system,sans-serif;color:#222c28;margin:0;padding:38px;background:#fff;line-height:1.58}
  .doc{max-width:760px;margin:0 auto}
  .top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #1C5F67;padding-bottom:14px;margin-bottom:22px}
  h1{margin:0;font-size:20px;color:#1C5F67}
  h2{font-size:14px;text-transform:uppercase;letter-spacing:.04em;color:#1C5F67;margin:22px 0 8px}
  .meta{font-size:12.5px;color:#52615d}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:16px}
  .box{background:#f4f7f7;border:1px solid #dbe4e4;border-radius:8px;padding:12px 14px;font-size:13px}
  .clause-warn{background:#fff8ec;border:1px solid #e7c98f;border-left:4px solid #b45309;border-radius:8px;padding:12px 16px;font-size:13.5px;margin:10px 0}
  table{width:100%;border-collapse:collapse;margin:12px 0}
  th,td{padding:9px 8px;border-bottom:1px solid #e2e8e8;font-size:13px;text-align:left}
  th{color:#52615d;font-size:11.5px;text-transform:uppercase}
  .sigs{display:grid;grid-template-columns:1fr 1fr;gap:40px;margin-top:52px}
  .sig-line{border-top:1px solid #363e3a;padding-top:8px;font-size:12.5px;text-align:center}
  @media print{.no-print{display:none} body{padding:12px}}
</style></head><body><div class="doc">
  <div class="top">
    <div>
      <h1>CONTRATO DE CONSIGNAÇÃO DE MERCADORIAS</h1>
      <div class="meta">${escapeHtml(studioName)} · ${escapeHtml(senderEmail)}</div>
    </div>
    <div style="text-align:right">
      <strong>#${escapeHtml(c.contractNumber)}</strong>
      <div class="meta">Entrega: ${escapeHtml(c.startDate || "")}</div>
    </div>
  </div>

  <div class="grid">
    <div class="box">
      <strong>CONSIGNANTE</strong><br>
      ${escapeHtml(studioName)}<br>
      E-mail: ${escapeHtml(senderEmail)}
      ${settings.sellerPhone ? `<br>Tel: ${escapeHtml(settings.sellerPhone)}` : ""}
      ${settings.pixKey ? `<br>PIX: ${escapeHtml(settings.pixKey)}` : ""}
    </div>
    <div class="box">
      <strong>CONSIGNATÁRIO (ESTABELECIMENTO)</strong><br>
      ${escapeHtml(c.storeName)}<br>
      ${c.storeDocument ? `CPF/CNPJ: ${escapeHtml(c.storeDocument)}<br>` : ""}
      ${c.storeContact ? `Resp.: ${escapeHtml(c.storeContact)}<br>` : ""}
      ${c.storeEmail ? `E-mail: ${escapeHtml(c.storeEmail)}<br>` : ""}
      ${c.storeAddress ? escapeHtml(c.storeAddress) : ""}
    </div>
  </div>

  <h2>1. Mercadorias Entregues em Consignação</h2>
  <table>
    <thead><tr>
      <th>Produto</th><th>Qtd</th><th>Valor Unit.</th><th>Comissão</th><th>Repasse Unit.</th><th>Total Lote</th>
    </tr></thead>
    <tbody><tr>
      <td><strong>${escapeHtml(c.itemName)}</strong></td>
      <td>${c.qtyLeft}</td>
      <td>${escapeHtml(formatMoney(c.unitPrice, lang))}</td>
      <td>${c.commissionPct || 0}%</td>
      <td>${escapeHtml(formatMoney(netUnit, lang))}</td>
      <td><strong>${escapeHtml(formatMoney(totalLotValue, lang))}</strong></td>
    </tr></tbody>
  </table>

  <h2>2. Guarda e Responsabilidade Integral por Perdas e Extravios</h2>
  <div class="clause-warn">
    <strong>CLÁUSULA DE RESPONSABILIDADE POR PERDAS:</strong> O estabelecimento Consignatário assume integral responsabilidade pela guarda, conservação e integridade das mercadorias recebidas em consignação. Em caso de <strong>perda, extravio, furto, roubo, quebra ou dano</strong> que impeça a venda ou devolução das peças em perfeito estado, obriga-se o Consignatário a pagar ao Consignante <strong>100% do valor unitário de referência (${escapeHtml(formatMoney(c.unitPrice, lang))} por unidade)</strong> referente a cada item faltante ou danificado, sem aplicação de desconto de comissão.
  </div>

  <h2>3. Conferência, Acerto e Devolução</h2>
  <p style="font-size:13.5px">As conferências de estoque serão realizadas periodicamente${c.nextCheckDate ? ` (próxima prevista para <strong>${escapeHtml(c.nextCheckDate)}</strong>)` : ""}. No ato da conferência, será efetuado o pagamento das peças vendidas (valor líquido após comissão) acrescido de eventuais perdas apuradas. Peças não vendidas e intactas podem ser devolvidas mediante conferência.</p>
  ${c.notes ? `<p style="font-size:13px;color:#52615d"><strong>Observações:</strong> ${escapeHtml(c.notes)}</p>` : ""}

  <div class="sigs">
    <div class="sig-line"><strong>${escapeHtml(studioName)}</strong><br>Consignante (${escapeHtml(senderEmail)})</div>
    <div class="sig-line"><strong>${escapeHtml(c.storeName)}</strong><br>Consignatário${c.storeContact ? ` — ${escapeHtml(c.storeContact)}` : ""}</div>
  </div>

  <div class="no-print" style="margin-top:28px;text-align:right">
    <button onclick="window.print()" style="background:#1C5F67;color:#fff;border:none;padding:10px 18px;border-radius:8px;cursor:pointer;font-weight:600">Imprimir / Salvar PDF</button>
  </div>
</div></body></html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
}

export function buildConsignmentView({ t, getLang, onBack, onDataChanged }) {
  const lang = getLang();
  const isPt = lang === "pt";
  const root = el("div", "sheet-wrap studio-module-wrap");

  const state = {
    tab: "lots", // "lots" | "stores"
    stores: [],
    lots: [],
    products: [],
    lotFormOpen: false,
    storeFormOpen: false,
    editingStore: null,
    checkingLotId: null,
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
    el("h1", "sheet-title", isPt ? "Gestão de Consignados" : "Consignment Management"),
    el(
      "p",
      "sheet-sub",
      isPt
        ? "Controle quantidades deixadas em lojas parceiras, registre conferências e envie o contrato de responsabilidade por perdas por e-mail."
        : "Track consigned quantities at partner stores, run stock check-ins, and email loss-liability contracts."
    )
  );

  const headRight = el("div", "sheet-head-right crm-header-actions");
  const btnNewLot = el("button", "btn btn-primary btn-sm", isPt ? "+ Novo consignado" : "+ New consignment");
  btnNewLot.type = "button";
  const btnNewStore = el("button", "btn btn-secondary btn-sm", isPt ? "+ Nova loja" : "+ New store");
  btnNewStore.type = "button";
  headRight.append(btnNewLot, btnNewStore);
  header.append(headLeft, headRight);
  root.append(header);

  const kpiStrip = el("div", "crm-kpi-grid");
  root.append(kpiStrip);

  // Toolbar
  const toolbar = el("div", "crm-toolbar");
  const tabsWrap = el("div", "lang-switch");
  const tabLots = el("button", "lang-btn is-active", isPt ? "Consignados" : "Consignments");
  tabLots.type = "button";
  const tabStores = el("button", "lang-btn", isPt ? "Lojas Parceiras" : "Partner Stores");
  tabStores.type = "button";
  tabsWrap.append(tabLots, tabStores);

  const senderWrap = el("div", "studio-qty-controls");
  const senderInp = el("input", "pricing-input studio-compact-select");
  senderInp.type = "email";
  senderInp.placeholder = isPt ? "Seu e-mail remetente (ex: estudio@example.com)" : "Sender email (e.g. studio@example.com)";
  senderInp.value = getStudioSettings().senderEmail || "";
  senderInp.title = isPt ? "Remetente usado nos contratos e no Gmail" : "Sender email used in contracts and Gmail";
  senderInp.addEventListener("change", () => {
    saveStudioSettings({ senderEmail: senderInp.value.trim() });
    showToast(isPt ? "E-mail remetente salvo localmente." : "Sender email saved locally.");
    renderBody();
  });
  senderWrap.append(senderInp);

  const feedback = el("span", "crm-feedback");
  toolbar.append(tabsWrap, senderWrap, feedback);
  root.append(toolbar);

  const formSlot = el("div", "studio-form-slot");
  const bodySlot = el("div", "studio-list-slot");
  root.append(formSlot, bodySlot);

  function showToast(msg) {
    feedback.textContent = msg;
    setTimeout(() => {
      if (feedback.textContent === msg) feedback.textContent = "";
    }, 3500);
  }

  function setTab(next) {
    state.tab = next;
    tabLots.classList.toggle("is-active", next === "lots");
    tabStores.classList.toggle("is-active", next === "stores");
    state.lotFormOpen = false;
    state.storeFormOpen = false;
    state.editingStore = null;
    renderBody();
  }

  tabLots.addEventListener("click", () => setTab("lots"));
  tabStores.addEventListener("click", () => setTab("stores"));

  btnNewLot.addEventListener("click", () => {
    if (state.tab !== "lots") setTab("lots");
    state.lotFormOpen = !state.lotFormOpen;
    renderForms();
  });
  btnNewStore.addEventListener("click", () => {
    if (state.tab !== "stores") setTab("stores");
    state.editingStore = null;
    state.storeFormOpen = !state.storeFormOpen;
    renderForms();
  });

  function mk(lbl, node) {
    const w = el("label", "pricing-field");
    w.append(el("span", "pricing-label", lbl), node);
    return w;
  }

  function renderKpis() {
    kpiStrip.replaceChildren();
    const inStores = state.lots.reduce((s, l) => s + (Number(l.qtyInStore) || 0), 0);
    const receivable = state.lots.reduce(
      (s, l) => s + Math.max(0, (Number(l.amountDue) || 0) - (Number(l.amountPaid) || 0)),
      0
    );
    const totalSold = state.lots.reduce((s, l) => s + (Number(l.qtySold) || 0), 0);
    const totalLost = state.lots.reduce((s, l) => s + (Number(l.qtyLost) || 0), 0);

    const kpis = [
      [isPt ? "Peças nas lojas" : "Units in stores", `${inStores} un`],
      [isPt ? "A receber (vendas + perdas)" : "Receivable (sales + losses)", formatMoney(receivable, lang)],
      [isPt ? "Vendidos" : "Sold", `${totalSold} un`],
      [isPt ? "Perdas cobradas" : "Charged losses", `${totalLost} un`],
    ];
    for (const [label, val] of kpis) {
      const box = el("div", "crm-kpi-card");
      box.append(el("span", "crm-kpi-label", label), el("strong", "crm-kpi-val", val));
      kpiStrip.append(box);
    }
  }

  function renderLotForm() {
    const card = el("div", "sheet-card studio-inline-card");
    card.append(
      el("h3", "studio-card-title", isPt ? "Novo Lote em Consignação" : "New Consignment Lot"),
      el(
        "p",
        "studio-muted-note",
        isPt
          ? "Ao salvar, você poderá gerar o PDF do contrato e enviar direto por e-mail para o estabelecimento."
          : "Once saved, you can print the PDF contract and email it directly to the store."
      )
    );

    const form = el("form", "studio-form-grid");

    const storeSel = el("select", "pricing-input");
    const s0 = document.createElement("option");
    s0.value = "";
    s0.textContent = isPt ? "— Selecionar loja cadastrada —" : "— Select partner store —";
    storeSel.append(s0);
    for (const st of state.stores) {
      const opt = document.createElement("option");
      opt.value = st.id;
      opt.textContent = `${st.name}${st.email ? ` (${st.email})` : ""}`;
      storeSel.append(opt);
    }

    const storeNameInp = el("input", "pricing-input");
    storeNameInp.required = true;
    storeNameInp.placeholder = isPt ? "Nome do estabelecimento *" : "Store name *";

    const storeEmailInp = el("input", "pricing-input");
    storeEmailInp.type = "email";
    storeEmailInp.required = true;
    storeEmailInp.placeholder = "contato@example.com";

    const storeDocInp = el("input", "pricing-input");
    storeDocInp.placeholder = "CNPJ / CPF";

    const storeContactInp = el("input", "pricing-input");
    storeContactInp.placeholder = isPt ? "Responsável na loja" : "Contact person";

    const itemInp = el("input", "pricing-input");
    itemInp.required = true;
    itemInp.placeholder = isPt ? "Ex: Chaveiros 3D sortidos" : "e.g. Assorted 3D Keychains";

    const qtyInp = el("input", "pricing-input mono");
    qtyInp.type = "number";
    qtyInp.min = "1";
    qtyInp.value = "20";

    const priceInp = el("input", "pricing-input mono");
    priceInp.type = "number";
    priceInp.min = "0";
    priceInp.step = "0.01";
    priceInp.value = "15.00";

    const commInp = el("input", "pricing-input mono");
    commInp.type = "number";
    commInp.min = "0";
    commInp.max = "100";
    commInp.value = "30";

    const nextCheckInp = el("input", "pricing-input");
    nextCheckInp.type = "date";
    nextCheckInp.value = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

    const notesInp = el("input", "pricing-input");
    notesInp.placeholder = isPt ? "Ex: Expositor acrílico com 20 ganchos" : "e.g. Acrylic display stand with 20 hooks";

    storeSel.addEventListener("change", () => {
      const st = state.stores.find((x) => x.id === storeSel.value);
      if (st) {
        storeNameInp.value = st.name;
        storeEmailInp.value = st.email || "";
        storeDocInp.value = st.document || "";
        storeContactInp.value = st.contactName || "";
        commInp.value = String(st.commissionPct || 0);
      }
    });

    if (state.products.length > 0) {
      const prodSel = el("select", "pricing-input");
      const p0 = document.createElement("option");
      p0.value = "";
      p0.textContent = isPt ? "— Puxar produto do Estoque (opcional) —" : "— Pick from Inventory (optional) —";
      prodSel.append(p0);
      for (const p of state.products) {
        const opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = `${p.name} (${formatMoney(p.salePrice || p.unitCost, lang)})`;
        prodSel.append(opt);
      }
      prodSel.addEventListener("change", () => {
        const p = state.products.find((x) => x.id === prodSel.value);
        if (p) {
          itemInp.value = p.name;
          if (p.salePrice > 0) priceInp.value = String(p.salePrice);
        }
      });
      form.append(mk(isPt ? "Produto do estoque" : "Inventory product", prodSel));
    }

    form.append(
      mk(isPt ? "Loja cadastrada" : "Saved store", storeSel),
      mk(isPt ? "Estabelecimento *" : "Store name *", storeNameInp),
      mk(isPt ? "E-mail do estabelecimento *" : "Store email *", storeEmailInp),
      mk("CNPJ / CPF", storeDocInp),
      mk(isPt ? "Responsável" : "Contact", storeContactInp),
      mk(isPt ? "Produto / Lote *" : "Item / Lot *", itemInp),
      mk(isPt ? "Qtd deixada *" : "Qty left *", qtyInp),
      mk(isPt ? "Valor unitário *" : "Unit price *", priceInp),
      mk(isPt ? "Comissão loja (%)" : "Store commission (%)", commInp),
      mk(isPt ? "Próxima conferência" : "Next check-in", nextCheckInp)
    );

    const notesWrap = mk(isPt ? "Observações" : "Notes", notesInp);
    notesWrap.classList.add("studio-form-span");
    form.append(notesWrap);

    const actions = el("div", "studio-form-actions studio-form-span");
    const submitBtn = el("button", "btn btn-primary btn-sm", isPt ? "Salvar consignado" : "Save consignment");
    submitBtn.type = "submit";
    const cancelBtn = el("button", "btn btn-ghost btn-sm", isPt ? "Cancelar" : "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      state.lotFormOpen = false;
      renderForms();
    });
    actions.append(submitBtn, cancelBtn);
    form.append(actions);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      let storeId = storeSel.value;
      const matchedStore = state.stores.find((s) => s.id === storeId);
      // Auto-save new store if not yet registered
      if (!matchedStore && storeNameInp.value.trim()) {
        const createdStore = await saveConsignmentStore({
          name: storeNameInp.value,
          email: storeEmailInp.value,
          document: storeDocInp.value,
          contactName: storeContactInp.value,
          commissionPct: Number(commInp.value) || 0,
        });
        storeId = createdStore.id;
      }
      await saveConsignment({
        storeId,
        storeName: storeNameInp.value,
        storeEmail: storeEmailInp.value,
        storeDocument: storeDocInp.value,
        storeContact: storeContactInp.value,
        storeAddress: matchedStore?.address || "",
        itemName: itemInp.value,
        qtyLeft: Number(qtyInp.value) || 0,
        unitPrice: Number(priceInp.value) || 0,
        commissionPct: Number(commInp.value) || 0,
        nextCheckDate: nextCheckInp.value,
        notes: notesInp.value,
      });
      state.lotFormOpen = false;
      showToast(isPt ? "Lote consignado registrado! Contrato pronto para envio." : "Consignment saved! Contract ready.");
      await reload();
    });

    card.append(form);
    return card;
  }

  function renderStoreForm() {
    const ed = state.editingStore;
    const card = el("div", "sheet-card studio-inline-card");
    card.append(
      el(
        "h3",
        "studio-card-title",
        ed ? (isPt ? "Editar Loja Parceira" : "Edit Partner Store") : isPt ? "Nova Loja Parceira" : "New Partner Store"
      )
    );
    const form = el("form", "studio-form-grid");

    const nameInp = el("input", "pricing-input");
    nameInp.required = true;
    nameInp.value = ed?.name || "";
    nameInp.placeholder = isPt ? "Ex: Papelaria Central" : "Store name";

    const emailInp = el("input", "pricing-input");
    emailInp.type = "email";
    emailInp.required = true;
    emailInp.value = ed?.email || "";
    emailInp.placeholder = "contrato@example.com";

    const contactInp = el("input", "pricing-input");
    contactInp.value = ed?.contactName || "";
    contactInp.placeholder = isPt ? "Nome do responsável" : "Contact name";

    const waInp = el("input", "pricing-input");
    waInp.value = ed?.whatsapp || "";
    waInp.placeholder = "(11) 99999-9999";

    const docInp = el("input", "pricing-input");
    docInp.value = ed?.document || "";
    docInp.placeholder = "CNPJ / CPF";

    const commInp = el("input", "pricing-input mono");
    commInp.type = "number";
    commInp.min = "0";
    commInp.max = "100";
    commInp.value = String(ed?.commissionPct ?? 30);

    const addrInp = el("input", "pricing-input");
    addrInp.value = ed?.address || "";
    addrInp.placeholder = isPt ? "Endereço completo" : "Address";
    const addrWrap = mk(isPt ? "Endereço" : "Address", addrInp);
    addrWrap.classList.add("studio-form-span");

    form.append(
      mk(isPt ? "Nome da loja *" : "Store name *", nameInp),
      mk(isPt ? "E-mail para contrato *" : "Contract email *", emailInp),
      mk(isPt ? "Responsável" : "Contact person", contactInp),
      mk("WhatsApp", waInp),
      mk("CNPJ / CPF", docInp),
      mk(isPt ? "Comissão padrão (%)" : "Default commission (%)", commInp),
      addrWrap
    );

    const actions = el("div", "studio-form-actions studio-form-span");
    const submitBtn = el("button", "btn btn-primary btn-sm", isPt ? "Salvar loja" : "Save store");
    submitBtn.type = "submit";
    const cancelBtn = el("button", "btn btn-ghost btn-sm", isPt ? "Cancelar" : "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      state.storeFormOpen = false;
      state.editingStore = null;
      renderForms();
    });
    actions.append(submitBtn, cancelBtn);
    form.append(actions);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      await saveConsignmentStore({
        ...(ed || {}),
        name: nameInp.value,
        email: emailInp.value,
        contactName: contactInp.value,
        whatsapp: waInp.value,
        document: docInp.value,
        commissionPct: Number(commInp.value) || 0,
        address: addrInp.value,
      });
      state.storeFormOpen = false;
      state.editingStore = null;
      showToast(isPt ? "Loja salva." : "Store saved.");
      await reload();
    });

    card.append(form);
    return card;
  }

  function renderForms() {
    formSlot.replaceChildren();
    if (state.tab === "lots" && state.lotFormOpen) {
      formSlot.append(renderLotForm());
    } else if (state.tab === "stores" && state.storeFormOpen) {
      formSlot.append(renderStoreForm());
    }
  }

  function renderCheckInPanel(lot) {
    const box = el("div", "studio-checkin-panel");
    box.append(
      el("strong", "", isPt ? "Conferência de Estoque & Acerto" : "Stock Check-in & Settlement"),
      el(
        "p",
        "studio-muted-note",
        isPt
          ? `Na loja atualmente: ${lot.qtyInStore} un. Perdas/extravios são cobrados 100% (${formatMoney(lot.unitPrice, lang)}/un) conforme contrato.`
          : `Currently in store: ${lot.qtyInStore} units. Losses are charged 100% (${formatMoney(lot.unitPrice, lang)}/unit) per contract.`
      )
    );

    const form = el("form", "studio-form-grid");
    const addSold = el("input", "pricing-input mono");
    addSold.type = "number";
    addSold.min = "0";
    addSold.value = "0";

    const addLost = el("input", "pricing-input mono");
    addLost.type = "number";
    addLost.min = "0";
    addLost.value = "0";

    const addRet = el("input", "pricing-input mono");
    addRet.type = "number";
    addRet.min = "0";
    addRet.value = "0";

    const addRestock = el("input", "pricing-input mono");
    addRestock.type = "number";
    addRestock.min = "0";
    addRestock.value = "0";

    const payAmt = el("input", "pricing-input mono");
    payAmt.type = "number";
    payAmt.min = "0";
    payAmt.step = "0.01";
    payAmt.value = "0";

    form.append(
      mk(isPt ? "+ Vendidos" : "+ Sold", addSold),
      mk(isPt ? "+ Perdas (100%)" : "+ Lost (100%)", addLost),
      mk(isPt ? "+ Devolvidos" : "+ Returned", addRet),
      mk(isPt ? "+ Reposição deixada" : "+ Restocked", addRestock),
      mk(isPt ? "Pagamento recebido" : "Payment received", payAmt)
    );

    const acts = el("div", "studio-form-actions studio-form-span");
    const saveBtn = el("button", "btn btn-primary btn-xs", isPt ? "Aplicar conferência" : "Apply check-in");
    saveBtn.type = "submit";
    const closeBtn = el("button", "btn btn-ghost btn-xs", isPt ? "Fechar" : "Close");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => {
      state.checkingLotId = null;
      renderBody();
    });
    acts.append(saveBtn, closeBtn);
    form.append(acts);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const updated = await saveConsignment({
        ...lot,
        qtyLeft: (Number(lot.qtyLeft) || 0) + (Number(addRestock.value) || 0),
        qtySold: (Number(lot.qtySold) || 0) + (Number(addSold.value) || 0),
        qtyLost: (Number(lot.qtyLost) || 0) + (Number(addLost.value) || 0),
        qtyReturned: (Number(lot.qtyReturned) || 0) + (Number(addRet.value) || 0),
      });
      const paid = Number(payAmt.value) || 0;
      if (paid > 0) {
        await recordConsignmentPayment(updated.id, paid);
      }
      state.checkingLotId = null;
      showToast(isPt ? "Conferência registrada!" : "Check-in saved!");
      await reload();
      if (typeof onDataChanged === "function") onDataChanged();
    });

    box.append(form);
    return box;
  }

  function renderLotsTab() {
    if (state.lots.length === 0) {
      return el(
        "div",
        "crm-empty",
        isPt
          ? "Nenhum lote em consignação ainda. Clique em \"+ Novo consignado\" para registrar peças deixadas em uma loja e gerar o contrato."
          : "No consignments yet. Click \"+ New consignment\" to track items left at a store and generate the contract."
      );
    }

    const list = el("div", "studio-inv-grid");
    const settings = getStudioSettings();
    const senderEmail = settings.senderEmail || "";

    for (const lot of state.lots) {
      const balanceDue = Math.max(0, (Number(lot.amountDue) || 0) - (Number(lot.amountPaid) || 0));
      const card = el("div", "sheet-card studio-inv-card");

      const top = el("div", "studio-inv-top");
      const titleBox = el("div");
      titleBox.append(
        el("strong", "studio-inv-name", `${lot.storeName} · ${lot.itemName}`),
        el(
          "span",
          "studio-inv-meta",
          `#${lot.contractNumber}${lot.storeEmail ? ` · ${lot.storeEmail}` : ""}${lot.nextCheckDate ? ` · Conf.: ${lot.nextCheckDate}` : ""}`
        )
      );
      const badge = el(
        "span",
        `studio-stock-badge${lot.qtyInStore <= 0 ? " is-zero" : ""}`,
        `${lot.qtyInStore}/${lot.qtyLeft} ${isPt ? "na loja" : "in store"}`
      );
      top.append(titleBox, badge);

      const stats = el("div", "studio-inv-stats");
      stats.append(
        el("span", "", `${isPt ? "Vend." : "Sold"}: ${lot.qtySold} · ${isPt ? "Perdas" : "Lost"}: ${lot.qtyLost}`),
        el("span", "", `${isPt ? "A receber" : "Due"}: ${formatMoney(balanceDue, lang)}`)
      );

      const contractMeta = el(
        "div",
        "studio-inv-notes",
        lot.contractSentAt
          ? `${isPt ? "Contrato enviado" : "Contract sent"}${senderEmail ? ` (${senderEmail})` : ""} · ${lot.contractSentAt.slice(0, 10)}`
          : senderEmail
            ? `${isPt ? "Remetente do contrato" : "Contract sender"}: ${senderEmail}`
            : isPt
              ? "Informe o e-mail remetente acima para enviar pelo Gmail"
              : "Set sender email above to dispatch via Gmail"
      );

      const actions = el("div", "studio-inv-actions");
      const leftBtns = el("div", "studio-qty-controls");

      const btnCheck = el("button", "btn btn-primary btn-xs", isPt ? "Conferir" : "Check-in");
      btnCheck.type = "button";
      btnCheck.addEventListener("click", () => {
        state.checkingLotId = state.checkingLotId === lot.id ? null : lot.id;
        renderBody();
      });

      const btnEmail = el("button", "btn btn-secondary btn-xs", isPt ? "Enviar E-mail" : "Send Email");
      btnEmail.type = "button";
      btnEmail.title = `${isPt ? "Abrir Gmail com" : "Open Gmail with"} ${senderEmail}`;
      btnEmail.addEventListener("click", async () => {
        const subject = `Contrato de Consignação #${lot.contractNumber} — ${lot.itemName} (${settings.studioName || "Sala de Máquinas 3D"})`;
        const body = buildConsignmentContractText(lot, settings, lang);
        const gmailUrl = buildGmailComposeUrl(lot.storeEmail, subject, body, senderEmail);
        window.open(gmailUrl, "_blank", "noopener,noreferrer");
        await saveConsignment({ ...lot, contractSentAt: new Date().toISOString() });
        showToast(
          isPt
            ? `Gmail aberto para ${lot.storeEmail || "o estabelecimento"} (conta ${senderEmail}).`
            : `Gmail opened for ${lot.storeEmail || "store"} (${senderEmail}).`
        );
        await reload();
      });

      const btnPdf = el("button", "btn btn-ghost btn-xs", "Contrato PDF");
      btnPdf.type = "button";
      btnPdf.addEventListener("click", () => openPrintableContract(lot, settings, lang));

      leftBtns.append(btnCheck, btnEmail, btnPdf);

      const btnDel = el("button", "btn btn-ghost btn-xs crm-btn-danger", "×");
      btnDel.type = "button";
      btnDel.title = isPt ? "Excluir" : "Delete";
      btnDel.addEventListener("click", async () => {
        await deleteConsignment(lot.id);
        await reload();
      });

      actions.append(leftBtns, btnDel);
      card.append(top, stats, contractMeta, actions);
      if (state.checkingLotId === lot.id) {
        card.append(renderCheckInPanel(lot));
      }
      list.append(card);
    }

    return list;
  }

  function renderStoresTab() {
    if (state.stores.length === 0) {
      return el(
        "div",
        "crm-empty",
        isPt
          ? "Nenhuma loja parceira cadastrada. Clique em \"+ Nova loja\" para cadastrar estabelecimentos e seus e-mails."
          : "No partner stores yet. Click \"+ New store\" to register stores and their emails."
      );
    }
    const grid = el("div", "studio-inv-grid");
    for (const st of state.stores) {
      const storeLots = state.lots.filter((l) => l.storeId === st.id);
      const units = storeLots.reduce((s, l) => s + (Number(l.qtyInStore) || 0), 0);

      const card = el("div", "sheet-card studio-inv-card");
      const top = el("div", "studio-inv-top");
      const titleBox = el("div");
      titleBox.append(
        el("strong", "studio-inv-name", st.name),
        el("span", "studio-inv-meta", [st.email, st.contactName, st.document].filter(Boolean).join(" · "))
      );
      top.append(titleBox, el("span", "studio-stock-badge", `${units} un`));

      const stats = el("div", "studio-inv-stats");
      stats.append(
        el("span", "", `${isPt ? "Comissão" : "Commission"}: ${st.commissionPct || 0}%`),
        el("span", "", `${storeLots.length} ${storeLots.length === 1 ? "lote" : "lotes"}`)
      );

      const actions = el("div", "studio-inv-actions");
      const left = el("div", "studio-qty-controls");
      const btnEdit = el("button", "btn btn-ghost btn-xs", isPt ? "Editar" : "Edit");
      btnEdit.type = "button";
      btnEdit.addEventListener("click", () => {
        state.editingStore = st;
        state.storeFormOpen = true;
        renderForms();
      });
      const btnDel = el("button", "btn btn-ghost btn-xs crm-btn-danger", isPt ? "Excluir" : "Delete");
      btnDel.type = "button";
      btnDel.addEventListener("click", async () => {
        await deleteConsignmentStore(st.id);
        await reload();
      });
      left.append(btnEdit, btnDel);
      actions.append(left);

      card.append(top, stats);
      if (st.address) card.append(el("p", "studio-inv-notes", st.address));
      card.append(actions);
      grid.append(card);
    }
    return grid;
  }

  function renderBody() {
    renderForms();
    bodySlot.replaceChildren(state.tab === "lots" ? renderLotsTab() : renderStoresTab());
  }

  async function reload() {
    const [stores, lots, products] = await Promise.all([
      listConsignmentStores(),
      listConsignments(),
      listInventory("product"),
    ]);
    state.stores = stores;
    state.lots = lots;
    state.products = products;
    renderKpis();
    renderBody();
  }

  reload();
  return root;
}
