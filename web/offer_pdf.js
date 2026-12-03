/**
 * Branded Portuguese Commercial Offer (Proposta Comercial) A4 PDF generator
 * for Sala de Máquinas 3D — zero external dependencies, 100% local in browser.
 */

const STUDIO_STORAGE_KEY = "sdm3d_pricing_prefs_v1";

function loadStudioIdentity() {
  let saved = {};
  try {
    const raw = localStorage.getItem(STUDIO_STORAGE_KEY);
    if (raw) saved = JSON.parse(raw);
  } catch {
    saved = {};
  }
  return {
    studioName: saved.studioName || "Sala de Máquinas 3D",
    studioWhatsapp: saved.studioWhatsapp || "",
    studioEmail: saved.studioEmail || "",
    studioPix: saved.studioPix || "",
    studioPaymentTerms:
      saved.studioPaymentTerms || "50% na aprovação do orçamento e 50% na entrega (Pix ou cartão).",
  };
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtBRL(value) {
  const n = Number.isFinite(Number(value)) ? Number(value) : 0;
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

function fmtDateBR(date) {
  return new Intl.DateTimeFormat("pt-BR").format(date);
}

function makeProposalCode(seedId) {
  const now = new Date();
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  const tail = seedId
    ? String(seedId).replace(/[^a-zA-Z0-9]/g, "").slice(-4).toUpperCase()
    : String(Math.floor(1000 + Math.random() * 9000));
  return `ORC-${ymd}-${tail}`;
}

function channelLabelPt(channel) {
  if (channel === "shopee") return "Shopee";
  if (channel === "ml") return "Mercado Livre Clássico";
  return "Venda direta (Pix / Cartão)";
}

/**
 * Build the complete standalone A4 HTML document for a Portuguese Commercial Offer.
 */
export function buildCommercialOfferHtml(offer) {
  const studio = loadStudioIdentity();
  const now = offer.createdAt ? new Date(offer.createdAt) : new Date();
  const validDays = Math.max(1, Number(offer.validDays) || 7);
  const validUntil = new Date(now.getTime() + validDays * 86400000);
  const code = offer.proposalCode || makeProposalCode(offer.id);

  const qty = Math.max(1, Number(offer.qty) || 1);
  const unitPrice = Number(offer.priceUnit) || 0;
  const total = Number(offer.total) || unitPrice * qty;
  const weightG = Number(offer.weightG) || 0;
  const hours = Number(offer.hours) || 0;
  const hoursLabel =
    hours > 0
      ? hours >= 1
        ? `${Math.floor(hours)}h ${String(Math.round((hours % 1) * 60)).padStart(2, "0")}min`
        : `${Math.max(1, Math.round(hours * 60))} min`
      : "—";

  const logoUrl =
    typeof window !== "undefined" && window.location
      ? new URL("./assets/logo.png", window.location.href).href
      : "./assets/logo.png";

  const clientName = offer.customerName || "Cliente";
  const clientWa = offer.customerWhatsapp || "";
  const clientEmail = offer.customerEmail || "";
  const clientAddr = offer.customerAddress || "";
  const partDesc = offer.description || offer.filename || "Peça impressa em 3D";
  const material = offer.material || "PLA";
  const leadTime = offer.leadTime || "3 dias úteis após aprovação";
  const previewUrl = offer.previewDataUrl || "";

  const studioContactParts = [studio.studioWhatsapp, studio.studioEmail].filter(Boolean);
  const fileTitle = `Proposta_${code}_${clientName.replace(/[^a-zA-Z0-9_-]+/g, "_")}`;

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>${esc(fileTitle)}</title>
  <style>
    @page {
      size: A4;
      margin: 14mm 15mm;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
      color: #262e2a;
      background: #f4f7f7;
      font-size: 13px;
      line-height: 1.5;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .toolbar {
      position: sticky;
      top: 0;
      z-index: 10;
      background: #262e2a;
      color: #fff;
      padding: 10px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      font-size: 13px;
    }
    .toolbar-actions { display: flex; gap: 8px; }
    .tb-btn {
      border: 0;
      border-radius: 7px;
      padding: 7px 14px;
      font-weight: 600;
      font-size: 13px;
      cursor: pointer;
    }
    .tb-btn--primary { background: #1C5F67; color: #fff; }
    .tb-btn--ghost { background: rgba(255,255,255,0.14); color: #fff; }
    .sheet {
      max-width: 794px;
      margin: 22px auto;
      background: #ffffff;
      border-radius: 12px;
      box-shadow: 0 10px 30px rgba(20, 40, 44, 0.12);
      overflow: hidden;
    }
    .top-accent {
      height: 7px;
      background: #1C5F67;
    }
    .doc-body {
      padding: 28px 34px 32px;
    }
    .header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 20px;
      padding-bottom: 18px;
      border-bottom: 2px solid #e6eded;
    }
    .brand-block {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .brand-logo {
      width: 68px;
      height: 68px;
      object-fit: contain;
    }
    .studio-name {
      margin: 0;
      font-size: 20px;
      font-weight: 800;
      letter-spacing: -0.02em;
      color: #262e2a;
    }
    .studio-sub {
      margin: 2px 0 0;
      font-size: 12px;
      color: #5b6661;
    }
    .meta-block {
      text-align: right;
    }
    .doc-badge {
      display: inline-block;
      background: #e9f3f4;
      color: #144B52;
      font-weight: 700;
      font-size: 11px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      padding: 4px 10px;
      border-radius: 999px;
      margin-bottom: 6px;
    }
    .meta-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13.5px;
      font-weight: 700;
      color: #1C5F67;
    }
    .meta-dates {
      font-size: 12px;
      color: #5b6661;
      margin-top: 3px;
    }
    .info-grid {
      display: grid;
      grid-template-columns: ${previewUrl ? "1fr 140px" : "1fr"};
      gap: 18px;
      margin-top: 20px;
      padding: 14px 16px;
      border-radius: 10px;
      background: #f5f9f9;
      border: 1px solid #dfecec;
      align-items: center;
    }
    .section-label {
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.07em;
      text-transform: uppercase;
      color: #1C5F67;
      margin: 0 0 6px;
    }
    .client-name {
      font-size: 16px;
      font-weight: 700;
      color: #262e2a;
      margin: 0 0 4px;
    }
    .client-meta {
      font-size: 12.5px;
      color: #515c57;
      margin: 0;
    }
    .preview-box {
      width: 140px;
      height: 110px;
      border-radius: 8px;
      border: 1px solid #d7e5e5;
      background: #ffffff;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .preview-box img {
      max-width: 100%;
      max-height: 100%;
      object-fit: contain;
    }
    .items-section {
      margin-top: 22px;
    }
    table.items {
      width: 100%;
      border-collapse: collapse;
      margin-top: 8px;
    }
    table.items th {
      text-align: left;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #5b6661;
      background: #f2f6f6;
      padding: 9px 10px;
      border-bottom: 2px solid #d9e6e6;
    }
    table.items td {
      padding: 12px 10px;
      border-bottom: 1px solid #e7efef;
      vertical-align: top;
    }
    table.items .num {
      text-align: right;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      white-space: nowrap;
    }
    .item-title {
      font-weight: 700;
      color: #262e2a;
      font-size: 13.5px;
    }
    .item-sub {
      font-size: 11.5px;
      color: #64706b;
      margin-top: 3px;
    }
    .total-bar {
      margin-top: 16px;
      display: flex;
      justify-content: flex-end;
    }
    .total-card {
      min-width: 260px;
      padding: 14px 18px;
      border-radius: 10px;
      background: #1C5F67;
      color: #ffffff;
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 16px;
    }
    .total-label {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      opacity: 0.9;
    }
    .total-value {
      font-size: 22px;
      font-weight: 800;
      letter-spacing: -0.02em;
    }
    .terms-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
      margin-top: 24px;
    }
    .term-box {
      padding: 12px 14px;
      border-radius: 9px;
      border: 1px solid #e3ecec;
      background: #fbfdfd;
    }
    .term-box p {
      margin: 0;
      font-size: 12.5px;
      color: #3f4a45;
    }
    .pix-highlight {
      margin-top: 6px;
      padding: 6px 9px;
      border-radius: 6px;
      background: #e9f3f4;
      color: #144B52;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      font-weight: 700;
    }
    .notes-box {
      margin-top: 18px;
      padding-top: 14px;
      border-top: 1px solid #e6eded;
      font-size: 11.5px;
      color: #66726d;
    }
    .notes-box ul {
      margin: 4px 0 0;
      padding-left: 16px;
    }
    .footer {
      margin-top: 24px;
      padding-top: 12px;
      border-top: 1px solid #e6eded;
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      color: #7c8782;
    }
    @media print {
      body { background: #ffffff; }
      .toolbar { display: none !important; }
      .sheet {
        margin: 0;
        max-width: none;
        border-radius: 0;
        box-shadow: none;
      }
      .doc-body { padding: 16px 6px 0; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <span><strong>${esc(code)}</strong> · Clique em “Salvar como PDF” e envie o arquivo no WhatsApp do cliente</span>
    <div class="toolbar-actions">
      <button class="tb-btn tb-btn--primary" type="button" onclick="window.print()">Salvar como PDF / Imprimir</button>
      <button class="tb-btn tb-btn--ghost" type="button" onclick="window.close()">Fechar</button>
    </div>
  </div>

  <div class="sheet">
    <div class="top-accent"></div>
    <div class="doc-body">
      <header class="header">
        <div class="brand-block">
          <img class="brand-logo" src="${esc(logoUrl)}" alt="${esc(studio.studioName)}" />
          <div>
            <h1 class="studio-name">${esc(studio.studioName)}</h1>
            <p class="studio-sub">Impressão 3D sob encomenda · Alta qualidade e acabamento</p>
            ${studioContactParts.length ? `<p class="studio-sub">${esc(studioContactParts.join(" · "))}</p>` : ""}
          </div>
        </div>
        <div class="meta-block">
          <div class="doc-badge">Proposta Comercial</div>
          <div class="meta-code">${esc(code)}</div>
          <div class="meta-dates">
            Emissão: ${esc(fmtDateBR(now))}<br />
            Validade: ${esc(fmtDateBR(validUntil))} (${validDays} dias)
          </div>
        </div>
      </header>

      <section class="info-grid">
        <div>
          <p class="section-label">Dados do Cliente</p>
          <p class="client-name">${esc(clientName)}</p>
          <p class="client-meta">
            ${[
              clientWa ? `WhatsApp: ${clientWa}` : "",
              clientEmail ? `E-mail: ${clientEmail}` : "",
              clientAddr ? `Endereço: ${clientAddr}` : "",
            ]
              .filter(Boolean)
              .map(esc)
              .join(" · ") || "Orçamento sob encomenda"}
          </p>
        </div>
        ${
          previewUrl
            ? `<div class="preview-box"><img src="${esc(previewUrl)}" alt="Prévia 3D da peça" /></div>`
            : ""
        }
      </section>

      <section class="items-section">
        <p class="section-label">Itens da Proposta</p>
        <table class="items">
          <thead>
            <tr>
              <th>Descrição da Peça</th>
              <th>Material</th>
              <th class="num">Qtd.</th>
              <th class="num">Unitário</th>
              <th class="num">Subtotal</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <div class="item-title">${esc(partDesc)}</div>
                <div class="item-sub">
                  ${[
                    offer.filename ? `Arquivo: ${offer.filename}` : "",
                    weightG > 0 ? `Peso estimado: ${weightG.toFixed(1)} g` : "",
                    hours > 0 ? `Tempo de impressão: ${hoursLabel}` : "",
                    `Canal: ${channelLabelPt(offer.channel)}`,
                  ]
                    .filter(Boolean)
                    .map(esc)
                    .join(" · ")}
                </div>
              </td>
              <td>${esc(material)}</td>
              <td class="num">${qty} un.</td>
              <td class="num">${esc(fmtBRL(unitPrice))}</td>
              <td class="num"><strong>${esc(fmtBRL(total))}</strong></td>
            </tr>
          </tbody>
        </table>

        <div class="total-bar">
          <div class="total-card">
            <span class="total-label">Total da Proposta</span>
            <span class="total-value">${esc(fmtBRL(total))}</span>
          </div>
        </div>
      </section>

      <section class="terms-grid">
        <div class="term-box">
          <p class="section-label">Prazo de Produção / Entrega</p>
          <p>${esc(leadTime)}</p>
        </div>
        <div class="term-box">
          <p class="section-label">Condições de Pagamento</p>
          <p>${esc(studio.studioPaymentTerms)}</p>
          ${studio.studioPix ? `<div class="pix-highlight">Chave Pix: ${esc(studio.studioPix)}</div>` : ""}
        </div>
      </section>

      <section class="notes-box">
        <p class="section-label">Observações Técnicas</p>
        <ul>
          <li>Peças produzidas sob encomenda em impressão 3D FDM com acabamento revisado.</li>
          <li>Pequenas linhas de camada são características naturais do processo de fabricação aditiva.</li>
          <li>A produção é iniciada mediante aprovação desta proposta e confirmação do sinal.</li>
        </ul>
      </section>

      <footer class="footer">
        <span>${esc(studio.studioName)} · Proposta ${esc(code)}</span>
        <span>Documento gerado em ${esc(fmtDateBR(now))}</span>
      </footer>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Open the branded Portuguese Commercial Offer and trigger the browser's
 * Save-as-PDF / Print dialog. Falls back to a hidden iframe if popups are blocked.
 */
export function openCommercialOfferPdf(offer) {
  const html = buildCommercialOfferHtml(offer);
  const popup = window.open("", "_blank", "width=880,height=980");
  if (popup && popup.document) {
    popup.document.open();
    popup.document.write(html);
    popup.document.close();
    popup.focus();
    setTimeout(() => {
      try {
        popup.print();
      } catch {
        // user can click the toolbar print button
      }
    }, 350);
    return;
  }

  // Fallback when browser blocks popups: print via hidden iframe
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow && iframe.contentWindow.document;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } finally {
        setTimeout(() => iframe.remove(), 2000);
      }
    }, 350);
  }
}
