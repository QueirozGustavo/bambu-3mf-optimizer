/**
 * Studio Utility Belt:
 *   1. Scale Calculator (mm / cm / m -> exact slicer %)
 *   2. Filament Color Matcher (matches target HEX against stocked filaments + 2-color blend)
 *   3. Paint Mixer (RGB / CMY + White/Black -> % and ml recipe)
 *   4. 3D Print Pre-Flight Checklist (material-aware for PLA, PETG, ABS/ASA, TPU)
 */

import { listInventory } from "./db.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function hexToRgb(hex) {
  const clean = String(hex || "#1C5F67").replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.padEnd(6, "0");
  return {
    r: parseInt(full.slice(0, 2), 16) || 0,
    g: parseInt(full.slice(2, 4), 16) || 0,
    b: parseInt(full.slice(4, 6), 16) || 0,
  };
}

function rgbDist(a, b) {
  // Weighted perceptual Euclidean RGB distance
  const rMean = (a.r + b.r) / 2;
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt((2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db);
}

function computePaintRecipe(hex, mode = "cmy") {
  const { r, g, b } = hexToRgb(hex);
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;

  if (mode === "rgb") {
    const black = 1 - Math.max(rn, gn, bn);
    const white = Math.min(rn, gn, bn);
    const red = Math.max(0, rn - white);
    const green = Math.max(0, gn - white);
    const blue = Math.max(0, bn - white);
    const raw = [
      { key: "Vermelho", keyEn: "Red", color: "#DC2626", val: red },
      { key: "Verde", keyEn: "Green", color: "#16A34A", val: green },
      { key: "Azul", keyEn: "Blue", color: "#2563EB", val: blue },
      { key: "Branco", keyEn: "White", color: "#F8FAFC", val: white },
      { key: "Preto", keyEn: "Black", color: "#18181B", val: black },
    ];
    const sum = raw.reduce((s, x) => s + x.val, 0) || 1;
    return raw.map((x) => ({ ...x, pct: (x.val / sum) * 100 })).filter((x) => x.pct >= 0.5);
  }

  // Artist CMY + White + Black
  const k = 1 - Math.max(rn, gn, bn);
  const denom = 1 - k || 1;
  const c = (1 - rn - k) / denom;
  const m = (1 - gn - k) / denom;
  const y = (1 - bn - k) / denom;
  const white = Math.min(rn, gn, bn) * (1 - k);
  const raw = [
    { key: "Ciano", keyEn: "Cyan", color: "#06B6D4", val: c * (1 - k) },
    { key: "Magenta", keyEn: "Magenta", color: "#DB2777", val: m * (1 - k) },
    { key: "Amarelo", keyEn: "Yellow", color: "#EAB308", val: y * (1 - k) },
    { key: "Branco", keyEn: "White", color: "#F8FAFC", val: white },
    { key: "Preto", keyEn: "Black", color: "#18181B", val: k },
  ];
  const sum = raw.reduce((s, x) => s + x.val, 0) || 1;
  return raw.map((x) => ({ ...x, pct: (x.val / sum) * 100 })).filter((x) => x.pct >= 0.5);
}

const CHECKLIST_BY_MAT = {
  PLA: {
    temp: "Bico 205–220 °C · Mesa 60–65 °C",
    itemsPt: [
      "Mesa texturizada limpa com detergente neutro e água morna (sem gordura de dedos)",
      "Filamento seco e livre de nós no carretel / AMS",
      "Preenchimento Gyroid ou sem cruzamento ativado (evita raspagem do bico)",
      "Suporte árvore forte (tree_strong) com Z-distance 0.18–0.20 mm se houver overhangs",
      "Brim externo (5–8 mm) ativado para peças altas com pouca base de contato",
      "Fluxo de calibração / nivelamento automático marcado no envio",
      "Porta/tampa aberta ou ventilação adequada para evitar heat creep",
    ],
    itemsEn: [
      "Textured PEI plate washed with warm water & dish soap (oil-free)",
      "Filament dry and tangle-free on spool / AMS",
      "Non-crossing infill (Gyroid) enabled to avoid nozzle scraping",
      "Strong tree supports with 0.18–0.20 mm top Z distance if overhangs exist",
      "Outer brim (5–8 mm) enabled for tall/slender parts",
      "Auto bed leveling & flow dynamics checked before print",
      "Adequate part cooling / open chamber to avoid heat creep",
    ],
  },
  PETG: {
    temp: "Bico 235–250 °C · Mesa 70–80 °C",
    itemsPt: [
      "Filamento PETG seco em secadora (55–65 °C por 4–6 h) — PETG absorve muita umidade",
      "Mesa texturizada PEI limpa (evitar placa lisa sem agente desmoldante)",
      "Velocidade de suporte reduzida (≤ 50 mm/s) e Z-distance aumentado (+0.04 mm)",
      "Ventoinha moderada (30–50%) para boa adesão entre camadas",
      "Z-hop ≥ 0.4 mm e redução de cruzamento de paredes ativados",
      "Verificar se não há mistura de PLA + PETG na mesma peça sem interface dedicada",
    ],
    itemsEn: [
      "PETG dried (55–65 °C for 4–6 h) — highly hygroscopic",
      "Clean textured PEI plate (avoid bare smooth PEI without release agent)",
      "Support speed lowered (≤ 50 mm/s) and top Z distance increased (+0.04 mm)",
      "Moderate cooling (30–50%) for strong layer adhesion",
      "Z-hop ≥ 0.4 mm and reduce crossing walls enabled",
      "Confirm no accidental PLA + PETG mixing without dedicated interface",
    ],
  },
  ABS: {
    temp: "Bico 250–270 °C · Mesa 95–105 °C",
    itemsPt: [
      "Impressora fechada e pré-aquecida (evitar em impressora aberta tipo A1)",
      "Ventilação/filtragem ativa no ambiente (emissão de VOCs/estireno)",
      "Brim obrigatório em peças médias/grandes para evitar warping",
      "Ventoinha de peça baixa (0–20%) exceto em pontes/overhangs",
      "Filamento seco e livre de umidade",
    ],
    itemsEn: [
      "Enclosed chamber preheated (avoid open-frame printers like A1)",
      "Active room ventilation / filtration for styrene VOCs",
      "Brim enabled on medium/large parts to prevent warping",
      "Low part cooling (0–20%) except overhangs/bridges",
      "Filament properly dried",
    ],
  },
  TPU: {
    temp: "Bico 220–235 °C · Mesa 40–50 °C",
    itemsPt: [
      "Usar carretel externo (NÃO passar TPU macio pelo AMS padrão)",
      "Secar TPU antes de imprimir (50–55 °C por 6 h) para evitar stringing",
      "Velocidade volumétrica baixa (≤ 3–4 mm³/s) e retração mínima",
      "Evitar suportes sempre que possível (TPU gruda muito forte)",
    ],
    itemsEn: [
      "Feed from external spool holder (do NOT feed soft TPU through standard AMS)",
      "Dry TPU before printing (50–55 °C for 6 h) to avoid stringing",
      "Low max volumetric speed (≤ 3–4 mm³/s) and minimal retraction",
      "Avoid supports whenever possible (TPU bonds tightly)",
    ],
  },
};

export function buildUtilitiesView({ t, getLang, onBack }) {
  const lang = getLang();
  const isPt = lang === "pt";
  const root = el("div", "sheet-wrap studio-module-wrap");

  const state = {
    tab: "scale", // "scale" | "filament" | "paint" | "checklist"
    filaments: [],
    checklistMat: "PLA",
    checkedSet: new Set(),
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
    el("h1", "sheet-title", isPt ? "Utilitários de Produção" : "Production Utilities"),
    el(
      "p",
      "sheet-sub",
      isPt
        ? "Calculadora de escala, combinador de filamentos do estoque, misturador de tintas e checklist pré-impressão."
        : "Scale calculator, stock filament color matcher, paint recipe mixer, and pre-flight print checklist."
    )
  );
  header.append(headLeft);
  root.append(header);

  const toolbar = el("div", "crm-toolbar");
  const tabsWrap = el("div", "lang-switch");
  const tabDefs = [
    ["scale", isPt ? "Escala" : "Scale"],
    ["filament", isPt ? "Filamentos" : "Filament Match"],
    ["paint", isPt ? "Tintas" : "Paint Mixer"],
    ["checklist", "Checklist"],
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
  toolbar.append(tabsWrap);
  root.append(toolbar);

  const bodySlot = el("div", "studio-list-slot");
  root.append(bodySlot);

  function mk(lbl, node) {
    const w = el("label", "pricing-field");
    w.append(el("span", "pricing-label", lbl), node);
    return w;
  }

  function renderScaleTool() {
    const card = el("div", "sheet-card studio-inline-card");
    card.append(
      el("h3", "studio-card-title", isPt ? "Calculadora de Escala para Fatiador" : "Slicer Scale Calculator"),
      el(
        "p",
        "studio-muted-note",
        isPt
          ? "Informe a medida atual do modelo e o tamanho desejado para obter o percentual exato no Bambu Studio."
          : "Enter the model's original dimension and target size to get the exact slicer scale percentage."
      )
    );

    const units = { mm: 1, cm: 10, m: 1000 };
    const origInp = el("input", "pricing-input mono");
    origInp.type = "number";
    origInp.step = "any";
    origInp.value = "120";

    const origUnit = el("select", "pricing-input");
    const targetUnit = el("select", "pricing-input");
    for (const u of ["mm", "cm", "m"]) {
      const o1 = document.createElement("option");
      o1.value = u;
      o1.textContent = u;
      origUnit.append(o1);
      const o2 = document.createElement("option");
      o2.value = u;
      o2.textContent = u;
      targetUnit.append(o2);
    }

    const targetInp = el("input", "pricing-input mono");
    targetInp.type = "number";
    targetInp.step = "any";
    targetInp.value = "180";

    const resultBox = el("div", "studio-result-highlight");
    const pctBig = el("strong", "studio-big-metric", "150.00%");
    const factorSub = el("span", "studio-muted-note");
    resultBox.append(el("span", "crm-kpi-label", isPt ? "Escala no Fatiador" : "Slicer Scale"), pctBig, factorSub);

    function update() {
      const oMm = (Number(origInp.value) || 0) * units[origUnit.value];
      const tMm = (Number(targetInp.value) || 0) * units[targetUnit.value];
      if (oMm <= 0 || tMm <= 0) {
        pctBig.textContent = "—";
        factorSub.textContent = "";
        return;
      }
      const factor = tMm / oMm;
      const pct = factor * 100;
      const volFactor = Math.pow(factor, 3);
      pctBig.textContent = `${pct.toFixed(2)}%`;
      factorSub.textContent = isPt
        ? `Fator linear: ${factor.toFixed(3)}× · Volume/filamento estimado: ${volFactor.toFixed(2)}×`
        : `Linear factor: ${factor.toFixed(3)}× · Est. volume/filament: ${volFactor.toFixed(2)}×`;
    }

    for (const n of [origInp, origUnit, targetInp, targetUnit]) {
      n.addEventListener("input", update);
      n.addEventListener("change", update);
    }

    const grid = el("div", "studio-form-grid");
    grid.append(
      mk(isPt ? "Tamanho original" : "Original size", origInp),
      mk(isPt ? "Unidade original" : "Original unit", origUnit),
      mk(isPt ? "Tamanho desejado" : "Target size", targetInp),
      mk(isPt ? "Unidade desejada" : "Target unit", targetUnit)
    );

    // Common miniature ratios
    const presets = el("div", "crm-filter-pills");
    for (const [label, ratio] of [
      ["50%", 0.5],
      ["75%", 0.75],
      ["125%", 1.25],
      ["150%", 1.5],
      ["200%", 2],
    ]) {
      const p = el("button", "cat-pill", label);
      p.type = "button";
      p.addEventListener("click", () => {
        const oMm = (Number(origInp.value) || 100) * units[origUnit.value];
        targetInp.value = ((oMm * ratio) / units[targetUnit.value]).toFixed(2);
        update();
      });
      presets.append(p);
    }

    update();
    card.append(grid, presets, resultBox);
    return card;
  }

  function renderFilamentTool() {
    const card = el("div", "sheet-card studio-inline-card");
    card.append(
      el("h3", "studio-card-title", isPt ? "Combinador de Filamentos do Estoque" : "Stock Filament Color Matcher"),
      el(
        "p",
        "studio-muted-note",
        isPt
          ? "Escolha uma cor alvo para encontrar o filamento mais próximo ou a melhor combinação em 2 cores do seu estoque."
          : "Pick a target color to find the closest single spool or 2-filament blend from your stocked filaments."
      )
    );

    const picker = el("input", "pricing-input studio-color-input");
    picker.type = "color";
    picker.value = "#2A8A8C";
    const hexInp = el("input", "pricing-input mono");
    hexInp.value = "#2A8A8C";

    const outWrap = el("div", "studio-match-results");

    function renderMatches() {
      outWrap.replaceChildren();
      const target = hexToRgb(hexInp.value);
      const pool = state.filaments.filter((f) => (Number(f.qty) || 0) > 0);
      if (pool.length === 0) {
        outWrap.append(
          el(
            "div",
            "crm-empty",
            isPt
              ? "Cadastre filamentos com cor no módulo Estoque para ver combinações automáticas aqui."
              : "Add colored filaments in the Inventory module to see automatic matches here."
          )
        );
        return;
      }

      const ranked = pool
        .map((f) => {
          const d = rgbDist(target, hexToRgb(f.colorHex));
          const sim = Math.max(0, Math.round(100 - (d / 765) * 100));
          return { f, d, sim };
        })
        .sort((a, b) => a.d - b.d);

      outWrap.append(el("h4", "studio-subhead", isPt ? "Cor única mais próxima" : "Closest single filament"));
      for (const { f, sim } of ranked.slice(0, 4)) {
        const row = el("div", "studio-match-row");
        const dot = el("span", "studio-color-dot");
        dot.style.backgroundColor = f.colorHex || "#1C5F67";
        row.append(
          dot,
          el("span", "studio-match-name", `${f.name} (${f.material}${f.brand ? ` · ${f.brand}` : ""})`),
          el("strong", "mono", `${sim}%`)
        );
        outWrap.append(row);
      }

      if (pool.length >= 2) {
        let bestPair = null;
        for (let i = 0; i < pool.length; i++) {
          for (let j = i + 1; j < pool.length; j++) {
            const c1 = hexToRgb(pool[i].colorHex);
            const c2 = hexToRgb(pool[j].colorHex);
            const mid = { r: (c1.r + c2.r) / 2, g: (c1.g + c2.g) / 2, b: (c1.b + c2.b) / 2 };
            const d = rgbDist(target, mid);
            if (!bestPair || d < bestPair.d) {
              bestPair = { a: pool[i], b: pool[j], mid, d };
            }
          }
        }
        if (bestPair) {
          const sim = Math.max(0, Math.round(100 - (bestPair.d / 765) * 100));
          outWrap.append(
            el("h4", "studio-subhead", isPt ? "Melhor mistura em camadas (50/50)" : "Best 2-color layer blend (50/50)")
          );
          const row = el("div", "studio-match-row");
          const d1 = el("span", "studio-color-dot");
          d1.style.backgroundColor = bestPair.a.colorHex;
          const d2 = el("span", "studio-color-dot");
          d2.style.backgroundColor = bestPair.b.colorHex;
          row.append(
            d1,
            d2,
            el("span", "studio-match-name", `${bestPair.a.name} + ${bestPair.b.name}`),
            el("strong", "mono", `${sim}%`)
          );
          outWrap.append(row);
        }
      }
    }

    picker.addEventListener("input", () => {
      hexInp.value = picker.value.toUpperCase();
      renderMatches();
    });
    hexInp.addEventListener("input", () => {
      if (/^#[0-9a-fA-F]{6}$/.test(hexInp.value.trim())) {
        picker.value = hexInp.value.trim();
        renderMatches();
      }
    });

    const grid = el("div", "studio-form-grid");
    grid.append(mk(isPt ? "Cor alvo" : "Target color", picker), mk("HEX", hexInp));
    renderMatches();
    card.append(grid, outWrap);
    return card;
  }

  function renderPaintTool() {
    const card = el("div", "sheet-card studio-inline-card");
    card.append(
      el("h3", "studio-card-title", isPt ? "Misturador de Tintas (Pintura de Peças)" : "Paint Recipe Mixer"),
      el(
        "p",
        "studio-muted-note",
        isPt
          ? "Calcule a proporção em % e ml para reproduzir qualquer cor na pintura acrílica das suas peças 3D."
          : "Calculate exact % and ml ratios to mix acrylic paints for post-processing 3D prints."
      )
    );

    const picker = el("input", "pricing-input studio-color-input");
    picker.type = "color";
    picker.value = "#C87D55";
    const volInp = el("input", "pricing-input mono");
    volInp.type = "number";
    volInp.min = "1";
    volInp.value = "30";
    const modeSel = el("select", "pricing-input");
    for (const [val, lbl] of [
      ["cmy", isPt ? "Artista (CMY + Branco/Preto)" : "Artist (CMY + White/Black)"],
      ["rgb", isPt ? "Tradicional (RGB + Branco/Preto)" : "Traditional (RGB + White/Black)"],
    ]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = lbl;
      modeSel.append(opt);
    }

    const recipeOut = el("div", "studio-match-results");

    function update() {
      recipeOut.replaceChildren();
      const vol = Math.max(1, Number(volInp.value) || 30);
      const parts = computePaintRecipe(picker.value, modeSel.value);
      for (const p of parts) {
        const ml = (vol * p.pct) / 100;
        const row = el("div", "studio-match-row");
        const dot = el("span", "studio-color-dot");
        dot.style.backgroundColor = p.color;
        row.append(
          dot,
          el("span", "studio-match-name", isPt ? p.key : p.keyEn),
          el("strong", "mono", `${p.pct.toFixed(1)}% · ${ml.toFixed(1)} ml`)
        );
        recipeOut.append(row);
      }
    }

    for (const n of [picker, volInp, modeSel]) {
      n.addEventListener("input", update);
      n.addEventListener("change", update);
    }

    const grid = el("div", "studio-form-grid");
    grid.append(
      mk(isPt ? "Cor desejada" : "Target color", picker),
      mk(isPt ? "Volume total (ml)" : "Total volume (ml)", volInp),
      mk(isPt ? "Sistema de cores" : "Color system", modeSel)
    );
    update();
    card.append(grid, recipeOut);
    return card;
  }

  function renderChecklistTool() {
    const card = el("div", "sheet-card studio-inline-card");
    const matBar = el("div", "crm-filter-pills");
    for (const m of Object.keys(CHECKLIST_BY_MAT)) {
      const pill = el("button", `cat-pill${state.checklistMat === m ? " is-active" : ""}`, m);
      pill.type = "button";
      pill.addEventListener("click", () => {
        state.checklistMat = m;
        state.checkedSet.clear();
        renderBody();
      });
      matBar.append(pill);
    }

    const cfg = CHECKLIST_BY_MAT[state.checklistMat];
    const items = isPt ? cfg.itemsPt : cfg.itemsEn;
    const progressText = el("span", "studio-stock-badge", `${state.checkedSet.size}/${items.length}`);
    const headRow = el("div", "studio-items-head");
    headRow.append(
      el("h3", "studio-card-title", `${state.checklistMat} — ${cfg.temp}`),
      progressText
    );

    const list = el("div", "studio-checklist");
    items.forEach((text, idx) => {
      const key = `${state.checklistMat}:${idx}`;
      const label = el("label", `studio-check-item${state.checkedSet.has(key) ? " is-done" : ""}`);
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = state.checkedSet.has(key);
      chk.addEventListener("change", () => {
        if (chk.checked) state.checkedSet.add(key);
        else state.checkedSet.delete(key);
        label.classList.toggle("is-done", chk.checked);
        progressText.textContent = `${state.checkedSet.size}/${items.length}`;
      });
      label.append(chk, el("span", "", text));
      list.append(label);
    });

    card.append(matBar, headRow, list);
    return card;
  }

  function renderBody() {
    bodySlot.replaceChildren(
      state.tab === "scale"
        ? renderScaleTool()
        : state.tab === "filament"
          ? renderFilamentTool()
          : state.tab === "paint"
            ? renderPaintTool()
            : renderChecklistTool()
    );
  }

  async function reload() {
    state.filaments = await listInventory("filament");
    renderBody();
  }

  reload();
  return root;
}
