/**
 * Lightweight PT-BR / EN localization dictionary for Sala de Máquinas 3D.
 */

const STORAGE_KEY = "sdm3d_lang";

export const TRANSLATIONS = {
  pt: {
    pageTitle: "Sala de Máquinas 3D — Otimizador Bambu 3MF",
    brandSub: "Otimizador 3MF",
    navHome: "Início",
    navOptimizer: "Otimizador 3MF",
    navPaint: "Pintar por Foto",
    navOrientation: "Orientação 3D",
    navNozzle: "Bico & Geometria",
    navMaterials: "Materiais AMS",
    navEstimates: "Tempo & Filamento",
    navSectionStudio: "Estúdio",
    navSectionTools: "Ferramentas",
    navPrivacyNote: "100% local no navegador via WebAssembly. Seus arquivos nunca saem do dispositivo.",
    searchPlaceholder: "Filtrar resultados por arquivo ou ajuste…",
    quickUpload: "Abrir .3mf",
    engineIdle: "Motor Python pronto",
    engineLoading: "Carregando motor Python…",
    engineReady: "Python pronto (local)",
    engineError: "Erro no motor Python",
    catAll: "Foco de Impressão:",
    profileQuality: "Qualidade",
    profileQualityDesc: "60 mm/s parede externa · detalhes nítidos e brilho uniforme",
    profileBalanced: "Equilibrado",
    profileBalancedDesc: "120 mm/s externa · ótimo acabamento com menos tempo",
    profileSpeed: "Velocidade",
    profileSpeedDesc: "160 mm/s externa · impressão mais rápida com segurança",
    profileStrength: "Resistência",
    profileStrengthDesc: "4 paredes · 25% gyroid · peças mecânicas robustas",
    heroEyebrow: "Bambu Studio · A1 / A1 mini + AMS",
    heroTitle: "Prepare projetos .3mf para impressões limpas e sem falhas",
    heroDesc:
      "Inspecione fatiamento, ative auto-brim em peças altas, valide materiais AMS, compare tempo e filamento por perfil, analise o bico ideal e pinte modelos a partir de uma foto — 100% local.",
    heroCtaPrimary: "Selecionar arquivos .3mf",
    heroCtaSample: "Testar projeto exemplo",
    exploreHeading: "Ferramentas do Estúdio",
    exploreSub: "Tudo o que você precisa antes de fatiar no Bambu Studio",
    cardOptTag: "Perfis & Brim",
    cardOptTitle: "Otimizador A1 / AMS",
    cardOptDesc: "Gyroid sem colisão, suportes árvore calibrados e auto-brim para peças altas.",
    cardPaintTag: "Multicor AMS",
    cardPaintTitle: "Pintar por Referência",
    cardPaintDesc: "Anexe uma imagem para colorir modelos .3mf sem cor automaticamente.",
    cardOrientTag: "Estabilidade",
    cardOrientTitle: "Orientação Inteligente",
    cardOrientDesc: "Detecta overhangs e gira a peça para esconder suportes da face frontal.",
    cardNozzleTag: "Geometria & Tempo",
    cardNozzleTitle: "Bico & Estimativas",
    cardNozzleDesc: "Recomenda bico 0.2/0.4/0.6 mm e estima tempo e filamento por perfil.",
    workbenchTitle: "Bancada de Otimização",
    profileGuarantee: "Todos os modos mantêm gyroid, suportes árvore calibrados, z-hop e adesão na mesa",
    dropTitle: "Arraste arquivos .3mf do Bambu Studio aqui",
    dropSub: "Vários arquivos aceitos · Arraste uma imagem junto para pintar · .gcode.3mf ignorados",
    paintOptTitle: "Opcional: Pintar a partir de uma foto de referência",
    paintOptDesc: "Anexe uma imagem para colorir automaticamente modelos .3mf sem cor para o AMS",
    btnAttachImg: "Anexar imagem",
    paintActiveSub: "Projeção quantizada para AMS · clique em qualquer cor para editar",
    btnRepaint: "Re-pintar .3mf carregados",
    btnChange: "Trocar",
    btnRemove: "Remover",
    lblAmsColors: "Cores AMS",
    lblProjection: "Projeção",
    projFront: "Frontal (X–Z)",
    projTop: "Superior (X–Y)",
    projSide: "Lateral (Y–Z)",
    optMirror: "Espelhar frente → verso",
    optOnlyUncolored: "Apenas se sem cor",
    optAutocrop: "Recortar fundo",
    lblPalette: "Paleta",
    btnResetColors: "Redefinir cores",
    grpStability: "Estabilidade & Orientação",
    optAutoBrim: "Auto-brim para peças altas (5–8 mm)",
    optAutoOrient: "Auto-rotacionar para melhor orientação",
    lblGoal: "Objetivo",
    goalHideFront: "Esconder suportes na frente (-Y)",
    goalMinSupports: "Mínimo de suportes e máxima estabilidade",
    grpSlicing: "Fatiamento",
    optPreserveManual: "Preservar suportes manuais tree(manual)",
    optAnalyzeGeo: "Analisar malha 3D (geometria, bico e tempo)",
    optDryRun: "Apenas prévia (dry run)",
    resultsHeading: "Resultados",
    fileProcessed1: "1 arquivo processado",
    filesProcessedN: "{n} arquivos processados",
    btnRerun: "Re-executar com opções atuais",
    btnDownloadAll: "Baixar todos otimizados",
    btnClear: "Limpar",
    btnDownload: "Baixar .3mf",
    btnCopyReport: "Copiar relatório",
    btnCopied: "Copiado",
    btnCopyFailed: "Falhou",
    btnClose: "Fechar",
    tagDryRun: "Prévia",
    tagOptimal: "Já otimizado",
    tagOptimized: "Otimizado · {n} ajustes",
    tagOptimized1: "Otimizado · 1 ajuste",
    tagFocus: "Foco: {p}",
    tagAutoBrim: "Auto-brim · {w} mm",
    tagPainted: "Pintado · {n} cores ({proj})",
    tagWouldPaint: "Pintaria · {n} cores",
    tagPaintSkipped: "Pintura ignorada",
    tagRotated: "Rotacionado · {n} peças",
    tagTryNozzle: "Use bico {n} mm",
    tagMatIncompatible: "AMS incompatível",
    tagMatCaution: "Atenção AMS",
    tagError: "Erro",
    tagSkipped: "Ignorado",
    fromFile: "de {f}",
    specPrinter: "Impressora",
    specMaterial: "Material",
    specLayer: "Camada",
    specObjects: "Objetos",
    specAmsColors: "Cores AMS",
    specSupports: "Suportes",
    supOn: "Ativo",
    supOnPainted: "Ativo (pintado)",
    supOnEnforcers: "Ativo (reforçador)",
    supOff: "Desligado",
    amsSlots: "Slots AMS",
    platesLabel: "Mesas",
    // Estimates panel
    estTitle: "Estimativa de Tempo & Filamento",
    estSub: "Estimativa geométrica (±25%) · clique em um perfil para aplicar",
    estOriginal: "Original",
    estSelected: "Ativo",
    estLayers: "{n} camadas",
    estBambuSlice: "Fatiamento salvo no .3mf (Bambu Studio): {t} · {g} g",
    estClickApply: "Clique para aplicar este perfil",
    // Material compatibility panel
    matTitle: "Compatibilidade de Materiais AMS",
    matStatusOk: "Compatível",
    matStatusCaution: "Atenção",
    matStatusIncompatible: "Incompatível",
    matAllGood: "Todos os filamentos ativos são compatíveis entre si para esta impressora.",
    matSlotNozzle: "Bico",
    matSlotBed: "Mesa",
    // Brim panel
    brimTitle: "Estabilidade de Peças Altas (Brim)",
    brimAppliedMsg: "Auto-brim aplicado: outer_only com {w} mm para evitar tombamento na mesa móvel.",
    brimNeededMsg: "{n} peça(s) alta(s) com pouca área de contato — recomendamos brim externo de {w} mm.",
    brimApplyBtn: "Aplicar auto-brim e re-executar",
    // Nozzle panel
    nozzleTitle: "Geometria & Bico Ideal",
    nozzleOptimal: "Bico: {cur} mm · Ideal",
    nozzleChange: "Bico: {cur} mm → {rec} mm",
    // Parts calculator
    partsTitle: "Peças & Calculadora de Altura",
    partsCount1: "1 peça",
    partsCountN: "{n} peças",
    partsMaxZ: "Z máx: {z} mm",
    partsSelectAll: "Todas",
    partsNone: "Nenhuma",
    partsHint: "Marque as peças que empilham na vertical; troque o eixo se a peça imprime deitada.",
    partsOverlap: "Encaixe (mm):",
    partsColPart: "Peça",
    partsColSize: "Tamanho (X × Y × Z)",
    partsColAxis: "Eixo altura",
    partsColContact: "Contato mesa",
    partsTall: "Alta",
    partsNoneSel: "Nenhuma peça selecionada",
    partsSel1: "1 peça selecionada",
    partsSelN: "{sel} de {tot} peças empilhadas",
    partsStacked: "Empilhado: {mm} mm ({cm} cm)",
    // Orientation panel
    orientTitle: "Análise de Orientação",
    orientApplied: "Rotacionado: {n}",
    orientFound: "{n} ângulo(s) melhor(es)",
    orientAllOptimal: "Todas as peças já estão ótimas",
    orientTagApplied: "Aplicado",
    orientTagRec: "Recomendado",
    orientTagOpt: "Ótimo",
    orientNoteManual: "Auto-rotação ignorada pois há suportes pintados ou reforçadores — rotacione manualmente no Bambu Studio se desejar.",
    orientNoteAdvisory: "Apenas sugestão — marque “Auto-rotacionar para melhor orientação” acima e clique em “Re-executar com opções atuais”.",
    // Tables & warnings
    warningsTitle: "Avisos ({n})",
    colSetting: "Configuração",
    colBefore: "Antes",
    colAfter: "Depois",
    colReason: "Motivo",
    noChanges: "Nenhum ajuste necessário — este projeto já segue o perfil escolhido.",
    diagnosedIssues: "Problemas diagnosticados ({n})",
    // Guarantees & footer
    g1Title: "100% Local no Navegador",
    g1Desc: "Executa o otimizador Python localmente via WebAssembly (Pyodide). Seus arquivos .3mf e fotos nunca são enviados a servidores.",
    g2Title: "Integridade Verificada",
    g2Desc: "Todo arquivo gerado passa por testzip(), validação JSON e verificação de CRC. O original nunca é sobrescrito.",
    g3Title: "Pronto para o Bambu Studio",
    g3Desc: "As alterações são sincronizadas em different_settings_to_system para o Bambu Studio destacar cada ajuste ao abrir.",
    footerTip: "Abra o arquivo _optimized.3mf no Bambu Studio e fatie normalmente.",
    progressOptimizing: "Otimizando {name} ({i} de {n})…",
    progressRerun: "Re-processando {name} ({i} de {n})…",
    progressSample: "Gerando e otimizando projeto de exemplo A1…",
  },
  en: {
    pageTitle: "Sala de Máquinas 3D — Bambu 3MF Optimizer",
    brandSub: "3MF Optimizer",
    navHome: "Home",
    navOptimizer: "3MF Optimizer",
    navPaint: "Image Painter",
    navOrientation: "3D Orientation",
    navNozzle: "Nozzle & Geometry",
    navMaterials: "AMS Materials",
    navEstimates: "Time & Filament",
    navSectionStudio: "Studio",
    navSectionTools: "Tools",
    navPrivacyNote: "100% local in your browser via WebAssembly. Your files never leave your device.",
    searchPlaceholder: "Filter results by filename or setting…",
    quickUpload: "Open .3mf",
    engineIdle: "Python runtime idle",
    engineLoading: "Loading Python runtime…",
    engineReady: "Python ready (local)",
    engineError: "Python runtime error",
    catAll: "Print Focus:",
    profileQuality: "Quality",
    profileQualityDesc: "60 mm/s outer wall · crisp details & uniform sheen",
    profileBalanced: "Balanced",
    profileBalancedDesc: "120 mm/s outer · clean surface & faster print",
    profileSpeed: "Speed / Time",
    profileSpeedDesc: "160 mm/s outer · shortest safe bed-slinger print",
    profileStrength: "Strength",
    profileStrengthDesc: "4 walls · 25% gyroid · mechanical durability",
    heroEyebrow: "Bambu Studio · A1 / A1 mini + AMS",
    heroTitle: "Prepare .3mf projects for clean, rock-solid prints",
    heroDesc:
      "Inspect slicing settings, auto-brim tall parts, verify AMS material compatibility, compare print time & filament per profile, check nozzle recommendations, and auto-paint from a photo — 100% locally.",
    heroCtaPrimary: "Select .3mf files",
    heroCtaSample: "Try sample project",
    exploreHeading: "Studio Tools",
    exploreSub: "Everything you need before slicing in Bambu Studio",
    cardOptTag: "Profiles & Brim",
    cardOptTitle: "A1 / AMS Optimizer",
    cardOptDesc: "Collision-free gyroid infill, calibrated tree supports, and auto-brim for tall parts.",
    cardPaintTag: "AMS Multicolor",
    cardPaintTitle: "Paint from Photo",
    cardPaintDesc: "Attach a reference picture to auto-paint unpainted .3mf models for AMS.",
    cardOrientTag: "Stability",
    cardOrientTitle: "Smart Orientation",
    cardOrientDesc: "Detects overhangs and rotates parts to keep supports off visible front faces.",
    cardNozzleTag: "Geometry & Time",
    cardNozzleTitle: "Nozzle & Estimates",
    cardNozzleDesc: "Recommends 0.2/0.4/0.6 mm nozzles and compares time & filament per profile.",
    workbenchTitle: "Optimization Workbench",
    profileGuarantee: "Every mode guarantees gyroid infill, calibrated tree supports, z-hop & bed adhesion",
    dropTitle: "Drop Bambu Studio .3mf files here",
    dropSub: "Multiple files supported · Drop a reference image alongside to paint · .gcode.3mf skipped",
    paintOptTitle: "Optional: Paint from reference picture",
    paintOptDesc: "Attach an image to auto-paint unpainted .3mf models into AMS filament colors",
    btnAttachImg: "Attach image",
    paintActiveSub: "Quantized AMS projection · click any swatch below to edit color",
    btnRepaint: "Re-paint loaded .3mf",
    btnChange: "Change",
    btnRemove: "Remove",
    lblAmsColors: "AMS colors",
    lblProjection: "Projection",
    projFront: "Front (X–Z)",
    projTop: "Top (X–Y)",
    projSide: "Side (Y–Z)",
    optMirror: "Mirror front → back",
    optOnlyUncolored: "Only if unpainted",
    optAutocrop: "Auto-crop background",
    lblPalette: "Palette",
    btnResetColors: "Reset colors",
    grpStability: "Stability & Orientation",
    optAutoBrim: "Auto-brim for tall parts (5–8 mm)",
    optAutoOrient: "Auto-rotate for best orientation",
    lblGoal: "Goal",
    goalHideFront: "Hide supports on front (-Y)",
    goalMinSupports: "Min supports & max stability",
    grpSlicing: "Slicing",
    optPreserveManual: "Preserve manual supports tree(manual)",
    optAnalyzeGeo: "Analyze 3D mesh (geometry, nozzle & time)",
    optDryRun: "Preview only (dry run)",
    resultsHeading: "Results",
    fileProcessed1: "1 file processed",
    filesProcessedN: "{n} files processed",
    btnRerun: "Re-run with current options",
    btnDownloadAll: "Download all optimized",
    btnClear: "Clear",
    btnDownload: "Download .3mf",
    btnCopyReport: "Copy report",
    btnCopied: "Copied",
    btnCopyFailed: "Copy failed",
    btnClose: "Close",
    tagDryRun: "Dry run",
    tagOptimal: "Already optimal",
    tagOptimized: "Optimized · {n} changes",
    tagOptimized1: "Optimized · 1 change",
    tagFocus: "Focus: {p}",
    tagAutoBrim: "Auto-brim · {w} mm",
    tagPainted: "Painted · {n} colors ({proj})",
    tagWouldPaint: "Would paint · {n} colors",
    tagPaintSkipped: "Paint skipped",
    tagRotated: "Auto-rotated · {n} parts",
    tagTryNozzle: "Try {n} mm nozzle",
    tagMatIncompatible: "AMS incompatible",
    tagMatCaution: "AMS caution",
    tagError: "Error",
    tagSkipped: "Skipped",
    fromFile: "from {f}",
    specPrinter: "Printer",
    specMaterial: "Material",
    specLayer: "Layer Height",
    specObjects: "Objects",
    specAmsColors: "AMS Colors",
    specSupports: "Supports",
    supOn: "On",
    supOnPainted: "On (painted)",
    supOnEnforcers: "On (enforcers)",
    supOff: "Off",
    amsSlots: "AMS Slots",
    platesLabel: "Plates",
    // Estimates panel
    estTitle: "Print Time & Filament Estimates",
    estSub: "Geometric estimate (±25%) · click a profile to switch & apply",
    estOriginal: "Original",
    estSelected: "Active",
    estLayers: "{n} layers",
    estBambuSlice: "Pre-sliced in .3mf (Bambu Studio): {t} · {g} g",
    estClickApply: "Click to apply this profile",
    // Material compatibility panel
    matTitle: "AMS Material Compatibility",
    matStatusOk: "Compatible",
    matStatusCaution: "Caution",
    matStatusIncompatible: "Incompatible",
    matAllGood: "All active filament slots are compatible with each other for this printer.",
    matSlotNozzle: "Nozzle",
    matSlotBed: "Bed",
    // Brim panel
    brimTitle: "Tall-Part Stability (Brim)",
    brimAppliedMsg: "Auto-brim applied: outer_only at {w} mm to prevent tip-over on a moving bed.",
    brimNeededMsg: "{n} tall/slender part(s) with low bed contact — we recommend a {w} mm outer brim.",
    brimApplyBtn: "Apply auto-brim & re-run",
    // Nozzle panel
    nozzleTitle: "Geometry & Nozzle Advisor",
    nozzleOptimal: "Nozzle: {cur} mm · Optimal",
    nozzleChange: "Nozzle: {cur} mm → {rec} mm",
    // Parts calculator
    partsTitle: "Parts & Height Calculator",
    partsCount1: "1 part",
    partsCountN: "{n} parts",
    partsMaxZ: "Max Z: {z} mm",
    partsSelectAll: "Select all",
    partsNone: "None",
    partsHint: "Check parts that stack vertically; switch axis if a part prints flat.",
    partsOverlap: "Joint overlap (mm):",
    partsColPart: "Part",
    partsColSize: "Size (X × Y × Z)",
    partsColAxis: "Height axis",
    partsColContact: "Bed contact",
    partsTall: "Tall",
    partsNoneSel: "No parts selected",
    partsSel1: "1 part selected",
    partsSelN: "{sel} of {tot} parts stacked",
    partsStacked: "Stacked: {mm} mm ({cm} cm)",
    // Orientation panel
    orientTitle: "Orientation Analysis",
    orientApplied: "Rotated {n}",
    orientFound: "{n} better angle(s) found",
    orientAllOptimal: "All parts already optimal",
    orientTagApplied: "Applied",
    orientTagRec: "Recommended",
    orientTagOpt: "Optimal",
    orientNoteManual: "Auto-rotation skipped because this model has painted supports or support enforcers — rotate manually in Bambu Studio if desired.",
    orientNoteAdvisory: "Advisory only — check “Auto-rotate for best orientation” above and click “Re-run with current options”.",
    // Tables & warnings
    warningsTitle: "Warnings ({n})",
    colSetting: "Setting",
    colBefore: "Before",
    colAfter: "After",
    colReason: "Reason",
    noChanges: "No setting changes needed — this project already matches the profile.",
    diagnosedIssues: "Diagnosed issues ({n})",
    // Guarantees & footer
    g1Title: "100% Local in Your Browser",
    g1Desc: "Runs the exact Python optimizer locally via WebAssembly (Pyodide). Your .3mf meshes and images never leave your device.",
    g2Title: "Verified Archive Integrity",
    g2Desc: "Every output passes zipfile.testzip(), JSON validation, and CRC checks. Original files are never overwritten.",
    g3Title: "Bambu Studio Ready",
    g3Desc: "Modified settings sync into different_settings_to_system so Bambu Studio highlights every adjustment on open.",
    footerTip: "Open the downloaded _optimized.3mf in Bambu Studio and slice as usual.",
    progressOptimizing: "Optimizing {name} ({i} of {n})…",
    progressRerun: "Re-processing {name} ({i} of {n})…",
    progressSample: "Generating and optimizing sample A1 project…",
  },
};

export const MATERIAL_ISSUE_PT = {
  no_bond: "Materiais incompatíveis: não aderem quimicamente entre si e podem delaminar (use apenas como interface de suporte).",
  interface_pair: "Par de suporte configurado corretamente: descolamento limpo na interface.",
  soluble_support: "Suporte solúvel (PVA/BVOH): mantenha o filamento seco e atenção às temperaturas do PETG.",
  temp_gap: "Grande diferença de temperatura de bico (>30 °C) entre slots — aumenta o tempo de purga e risco de entupimento.",
  bed_temp_gap: "Grande diferença de temperatura de mesa (>20 °C) entre materiais — risco de empenamento ou descolamento.",
  enclosure_needed: "Material exige câmara fechada: imprimir em impressora aberta (A1) aumenta o risco de empenamento (warp).",
  tpu_ams: "TPU é flexível demais para o AMS / AMS lite — alimente pelo suporte externo de carretel.",
  abrasive: "Filamento abrasivo (CF/GF) desgasta rapidamente bicos de latão — utilize bico de aço endurecido.",
};

let currentLang = detectInitialLang();

function detectInitialLang() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "pt" || saved === "en") return saved;
  } catch {
    // ignore storage errors
  }
  const nav = (typeof navigator !== "undefined" && (navigator.language || "")) || "";
  return nav.toLowerCase().startsWith("en") ? "en" : "pt";
}

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  if (lang !== "pt" && lang !== "en") return;
  currentLang = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // ignore
  }
  document.documentElement.lang = lang === "pt" ? "pt-BR" : "en";
  applyDomTranslations();
}

export function t(key, vars = null) {
  const dict = TRANSLATIONS[currentLang] || TRANSLATIONS.pt;
  let str = dict[key] !== undefined ? dict[key] : TRANSLATIONS.en[key] || key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replaceAll(`{${k}}`, String(v));
    }
  }
  return str;
}

export function translateMaterialIssue(issue) {
  if (currentLang === "pt" && issue && issue.code && MATERIAL_ISSUE_PT[issue.code]) {
    return MATERIAL_ISSUE_PT[issue.code];
  }
  return (issue && issue.message) || "";
}

export function applyDomTranslations() {
  document.title = t("pageTitle");
  for (const node of document.querySelectorAll("[data-i18n]")) {
    const key = node.getAttribute("data-i18n");
    if (key) node.textContent = t(key);
  }
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) {
    const key = node.getAttribute("data-i18n-placeholder");
    if (key) node.setAttribute("placeholder", t(key));
  }
  for (const btn of document.querySelectorAll("[data-lang-btn]")) {
    const active = btn.getAttribute("data-lang-btn") === currentLang;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  }
}
