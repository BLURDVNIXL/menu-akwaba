/**
 * La Carte — Backend Google Apps Script pour Google Sheets
 *
 * Fonctionnalités :
 * - Initialisation automatique des 4 onglets (Commandes, Invités, Config, Cuisine)
 * - Détection automatique des colonnes Excel dans Invités (Nom + Prénom séparés ou colonne unique)
 * - Vérification tolérante aux fautes (Damerau-Levenshtein + ordre libre) avec désambiguïsation "Qui êtes-vous ?"
 * - Gestion universelle des homonymes 100 % identiques par allocation de slots par clientId
 * - Enchaînement storyboardé (Étape 1 Entrée -> Cooldown -> Étape 2 Plat + Accompagnement)
 * - Verrouillage LockService contre les doublons + accès caché Admin via PropertiesService
 */

const MENU_ENTREE = 'Jardin des tropiques (Crudités)';
const MENU_PLATS = [
  'Le poulet des îles (Poulet braisé)',
  "Le trésor de l’océan (Poisson braisé)",
  "Le trésor de l'océan (Poisson braisé)"
];
const MENU_ACCOMPAGNEMENTS = [
  "Les perles d’ivoire (Attiéké)",
  "Les perles d'ivoire (Attiéké)",
  'Les douceurs dorées des tropiques (Alloco)',
  'Les bâtonnets du soleil (Frites)',
  "Le riz d’or des îles (Riz safrané)",
  "Le riz d'or des îles (Riz safrané)"
];
const VALID_STATUSES = ['En attente', 'En préparation', 'Servi'];

function getAdminKey_() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('ADMIN_KEY');
  if (!key) {
    key = 'ADM-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    props.setProperty('ADMIN_KEY', key);
  }
  return key;
}

/**
 * Exécute cette fonction une fois depuis l'éditeur Apps Script
 * pour créer les 4 onglets et afficher la clé Admin secrète dans les logs.
 */
function setupSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const adminKey = getAdminKey_();

  // 1. Onglet Commandes
  let cmdSheet = ss.getSheetByName('Commandes');
  if (!cmdSheet) cmdSheet = ss.insertSheet('Commandes');
  const cmdHeaders = [
    'Date / Heure',
    'Table',
    'Invité',
    'Étape',
    'Plat',
    'Accompagnement',
    'Statut',
    'Source',
    'SlotID',
    'ClientID'
  ];
  if (cmdSheet.getLastRow() === 0) {
    cmdSheet.appendRow(cmdHeaders);
  } else {
    cmdSheet.getRange(1, 1, 1, cmdHeaders.length).setValues([cmdHeaders]);
  }
  cmdSheet.setFrozenRows(1);
  cmdSheet.getRange(1, 1, 1, cmdHeaders.length)
    .setBackground('#1c1917')
    .setFontColor('#ffffff')
    .setFontWeight('bold');

  const statusRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['En attente', 'En préparation', 'Servi'], true)
    .setAllowInvalid(false)
    .build();
  cmdSheet.getRange(2, 7, 500, 1).setDataValidation(statusRule);

  // 2. Onglet Invités (compatible import Excel Nom / Prénom ou Nom complet)
  let guestSheet = ss.getSheetByName('Invités');
  if (!guestSheet) guestSheet = ss.insertSheet('Invités');
  if (guestSheet.getLastRow() === 0) {
    guestSheet.appendRow(['Prénom', 'Nom']);
  }
  guestSheet.setFrozenRows(1);
  const gCols = Math.max(1, guestSheet.getLastColumn());
  guestSheet.getRange(1, 1, 1, gCols)
    .setBackground('#1c1917')
    .setFontColor('#ffffff')
    .setFontWeight('bold');

  // 3. Onglet Config
  let cfgSheet = ss.getSheetByName('Config');
  if (!cfgSheet) cfgSheet = ss.insertSheet('Config');
  if (cfgSheet.getLastRow() === 0) {
    cfgSheet.appendRow(['Paramètre', 'Valeur', 'Description']);
    cfgSheet.appendRow(['nb_tables', 15, 'Nombre de tables affichées dans la grille (1..N)']);
    cfgSheet.appendRow(['cooldown_min', 15, 'Délai en minutes entre deux commandes par invité']);
    cfgSheet.appendRow(['verif_invites', 'OUI', 'OUI = vérifier la liste Invités / NON = libre']);
    cfgSheet.appendRow(['cooldown_actif', 'OUI', 'OUI = bloquer pendant le cooldown / NON = libre']);
  }
  cfgSheet.setFrozenRows(1);
  cfgSheet.getRange(1, 1, 1, 3)
    .setBackground('#1c1917')
    .setFontColor('#ffffff')
    .setFontWeight('bold');

  // 4. Onglet Cuisine (compteurs dynamiques)
  let kitSheet = ss.getSheetByName('Cuisine');
  if (!kitSheet) kitSheet = ss.insertSheet('Cuisine');
  kitSheet.clear();
  kitSheet.appendRow(['Plat / Accompagnement', 'À servir (non servis)', 'Total commandé']);
  const items = [
    'Jardin des tropiques (Crudités)',
    'Le poulet des îles (Poulet braisé)',
    "Le trésor de l'océan (Poisson braisé)",
    "Les perles d'ivoire (Attiéké)",
    'Les douceurs dorées des tropiques (Alloco)',
    'Les bâtonnets du soleil (Frites)',
    "Le riz d'or des îles (Riz safrané)"
  ];
  items.forEach((label, i) => {
    const row = i + 2;
    const isSide = i >= 3;
    const col = isSide ? 'F' : 'E';
    kitSheet.getRange(row, 1).setValue(label);
    kitSheet.getRange(row, 2).setFormula(
      `=COUNTIFS(Commandes!${col}:${col}, A${row}, Commandes!G:G, "<>Servi")`
    );
    kitSheet.getRange(row, 3).setFormula(`=COUNTIF(Commandes!${col}:${col}, A${row})`);
  });
  kitSheet.setFrozenRows(1);
  kitSheet.getRange(1, 1, 1, 3)
    .setBackground('#1c1917')
    .setFontColor('#ffffff')
    .setFontWeight('bold');

  Logger.log('Installation terminée ! Clé Admin secrète (à mettre dans ?k=...): ' + adminKey);
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function normStr_(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’\-_.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readConfig_(ss) {
  const sheet = ss.getSheetByName('Config');
  const cfg = { nbTables: 15, cooldownMin: 15, verifInvites: true, cooldownActif: true };
  if (!sheet || sheet.getLastRow() < 2) return cfg;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
  rows.forEach(([k, v]) => {
    const key = String(k || '').trim();
    const val = String(v || '').trim();
    if (key === 'nb_tables') cfg.nbTables = Math.max(1, Math.min(200, parseInt(val, 10) || 15));
    if (key === 'cooldown_min') cfg.cooldownMin = Math.max(0, Math.min(180, parseInt(val, 10) || 15));
    if (key === 'verif_invites') cfg.verifInvites = val.toUpperCase() !== 'NON';
    if (key === 'cooldown_actif') cfg.cooldownActif = val.toUpperCase() !== 'NON';
  });
  return cfg;
}

function writeConfig_(ss, patch) {
  const sheet = ss.getSheetByName('Config');
  if (!sheet) return;
  const last = sheet.getLastRow();
  if (last < 2) return;
  const range = sheet.getRange(2, 1, last - 1, 2);
  const rows = range.getValues();
  rows.forEach((row) => {
    const key = String(row[0] || '').trim();
    if (key === 'nb_tables' && patch.nbTables != null) {
      row[1] = Math.max(1, Math.min(200, parseInt(patch.nbTables, 10) || 15));
    }
    if (key === 'cooldown_min' && patch.cooldownMin != null) {
      row[1] = Math.max(0, Math.min(180, parseInt(patch.cooldownMin, 10) || 15));
    }
    if (key === 'verif_invites' && typeof patch.verifInvites === 'boolean') {
      row[1] = patch.verifInvites ? 'OUI' : 'NON';
    }
    if (key === 'cooldown_actif' && typeof patch.cooldownActif === 'boolean') {
      row[1] = patch.cooldownActif ? 'OUI' : 'NON';
    }
  });
  range.setValues(rows);
}

/**
 * Détecte automatiquement les colonnes Nom / Prénom dans l'onglet Invités,
 * même après un import Excel contenant d'autres colonnes (Téléphone, Table, etc.).
 */
function detectGuestColumns_(headers) {
  const normHeaders = headers.map(h => normStr_(h));
  let nomCol = -1;
  let prenomCol = -1;
  let fullCol = -1;

  normHeaders.forEach((h, idx) => {
    if (!h) return;
    if (prenomCol < 0 && /^(prenom|prenoms|first name|firstname|given name)$/.test(h)) {
      prenomCol = idx;
      return;
    }
    if (nomCol < 0 && /^(nom|noms|nom de famille|last name|lastname|surname|family name)$/.test(h)) {
      nomCol = idx;
      return;
    }
    if (fullCol < 0 && /^(nom complet|fullname|full name|invite|invites|guest|name)$/.test(h)) {
      fullCol = idx;
    }
  });

  if (nomCol >= 0 && prenomCol >= 0) {
    return { mode: 'split', nomCol, prenomCol, width: headers.length };
  }
  const col = fullCol >= 0 ? fullCol : (nomCol >= 0 ? nomCol : (prenomCol >= 0 ? prenomCol : 0));
  return { mode: 'single', col, width: headers.length };
}

function parseGuestMatrix_(matrix) {
  if (!matrix || matrix.length === 0) return { schema: { mode: 'single', col: 0, width: 1 }, records: [] };
  const headers = matrix[0] || [];
  const schema = detectGuestColumns_(headers);
  const records = [];

  // Si la ligne 1 ne ressemble pas à un en-tête (ex. liste collée sans titre), inclure aussi la ligne 1
  const h0 = normStr_(headers[0] || '');
  const looksLikeHeader = schema.mode === 'split' ||
    /^(nom|noms|prenom|prenoms|nom complet|fullname|full name|invite|invites|guest|name|first name|last name)$/.test(h0);
  const startIdx = looksLikeHeader ? 1 : 0;

  for (let i = startIdx; i < matrix.length; i++) {
    const row = matrix[i];
    let display = '';
    if (schema.mode === 'split') {
      const p = String(row[schema.prenomCol] || '').trim();
      const n = String(row[schema.nomCol] || '').trim();
      display = [p, n].filter(Boolean).join(' ');
    } else {
      display = String(row[schema.col] || '').trim();
    }
    if (!display) continue;
    records.push({
      rowId: 'G-' + (i + 1),
      rowNum: i + 1,
      display
    });
  }
  return { schema, records };
}

function readGuestRecords_(ss) {
  const sheet = ss.getSheetByName('Invités');
  if (!sheet || sheet.getLastRow() < 1) {
    return { schema: { mode: 'split', prenomCol: 0, nomCol: 1, width: 2 }, records: [] };
  }
  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(1, sheet.getLastColumn());
  const matrix = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  return parseGuestMatrix_(matrix);
}

function readGuests_(ss) {
  return readGuestRecords_(ss).records.map(r => r.display);
}

function levenshtein_(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d = Math.min(d, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = d;
    }
  }
  return dp[m][n];
}

function tokenDist_(a, b) {
  if (a === b) return 0;
  const maxLen = Math.max(a.length, b.length);
  const maxAllowed = maxLen >= 7 ? 2 : (maxLen >= 4 ? 1 : 0);
  const d = levenshtein_(a, b);
  return d <= maxAllowed ? d : Infinity;
}

/**
 * Matching universel sur la liste d'invités :
 * - Tolère fautes de frappe, inversions de lettres et ordre Nom/Prénom inversé
 * - Refuse de deviner sur un seul mot ou entre plusieurs personnes proches -> renvoie CHOOSE_GUEST (2..5 candidats)
 * - Regroupe les vrais homonymes 100 % identiques pour allocation par slots
 */
function matchGuest_(inputName, guestRecords) {
  const normIn = normStr_(inputName);
  if (!normIn || normIn.length < 2) {
    return { matched: false, message: 'Indiquez votre Prénom et Nom.' };
  }
  const inTokens = normIn.split(' ').filter(Boolean);
  if (!inTokens.length) {
    return { matched: false, message: 'Indiquez votre Prénom et Nom.' };
  }

  // Regrouper par nom normalisé pour gérer les vrais homonymes 100 % identiques
  const groupsMap = {};
  for (const rec of guestRecords) {
    const key = normStr_(rec.display);
    if (!key) continue;
    if (!groupsMap[key]) {
      groupsMap[key] = {
        display: rec.display,
        normKey: key,
        tokens: key.split(' ').filter(Boolean),
        records: []
      };
    }
    groupsMap[key].records.push(rec);
  }
  const groups = Object.values(groupsMap);

  const hits = [];
  for (const grp of groups) {
    const gt = grp.tokens;
    if (!gt.length) continue;

    // Cas 1 : saisie d'un seul mot (ex: "Koné" ou "Daniel")
    if (inTokens.length === 1) {
      if (gt.length === 1 && grp.normKey === normIn) {
        hits.push({ grp, score: 0, exact: true, singleWordOnMulti: false });
        continue;
      }
      let bestSingle = Infinity;
      for (const t of gt) bestSingle = Math.min(bestSingle, tokenDist_(inTokens[0], t));
      if (bestSingle < Infinity) {
        hits.push({ grp, score: bestSingle + 0.5, exact: false, singleWordOnMulti: gt.length > 1 });
      }
      continue;
    }

    // Cas 2 : saisie multi-mots (Prénom + Nom ou inverse)
    const used = new Array(gt.length).fill(false);
    let totalDist = 0;
    let matchedCount = 0;
    for (const it of inTokens) {
      let bestIdx = -1, bestD = Infinity;
      for (let j = 0; j < gt.length; j++) {
        if (used[j]) continue;
        const d = tokenDist_(it, gt[j]);
        if (d < bestD) { bestD = d; bestIdx = j; }
      }
      if (bestIdx !== -1) {
        used[bestIdx] = true;
        totalDist += bestD;
        matchedCount++;
      }
    }

    const needed = Math.min(inTokens.length, gt.length);
    if (matchedCount >= needed && totalDist <= 3) {
      const fullExact = (totalDist === 0 && inTokens.length === gt.length);
      hits.push({ grp, score: totalDist, exact: fullExact, singleWordOnMulti: false });
    }
  }

  if (!hits.length) {
    return {
      matched: false,
      message: 'Nom introuvable sur la liste des invités. Vérifiez l’orthographe ou demandez à l’organisation.'
    };
  }

  // Si correspondance exacte unique sur saisie multi-mots, valider directement
  const exactHits = hits.filter(h => h.exact);
  if (exactHits.length === 1) {
    return {
      matched: true,
      canonical: exactHits[0].grp.display,
      records: exactHits[0].grp.records
    };
  }

  hits.sort((a, b) => a.score - b.score);

  // Saisie d'un seul mot sur invité(s) multi-mots -> demander confirmation "Qui êtes-vous ?"
  if (inTokens.length === 1) {
    if (hits.length > 5) {
      return {
        matched: false,
        message: 'Plusieurs invités correspondent. Précisez votre Prénom et votre Nom.'
      };
    }
    return {
      matched: false,
      code: 'CHOOSE_GUEST',
      candidates: hits.map(h => h.grp.display),
      message: 'Qui êtes-vous ? Sélectionnez votre nom :'
    };
  }

  // Saisie multi-mots avec 1 seule correspondance floue -> valider directement
  if (hits.length === 1) {
    return {
      matched: true,
      canonical: hits[0].grp.display,
      records: hits[0].grp.records
    };
  }

  // Plusieurs candidats proches (2..5) -> demander confirmation explicite
  if (hits.length <= 5) {
    return {
      matched: false,
      code: 'CHOOSE_GUEST',
      candidates: hits.map(h => h.grp.display),
      message: 'Qui êtes-vous ? Sélectionnez votre nom :'
    };
  }

  const bestScore = hits[0].score;
  const close = hits.filter(h => h.score <= bestScore + 1);
  if (close.length >= 2 && close.length <= 5) {
    return {
      matched: false,
      code: 'CHOOSE_GUEST',
      candidates: close.map(h => h.grp.display),
      message: 'Qui êtes-vous ? Sélectionnez votre nom :'
    };
  }

  return {
    matched: false,
    message: 'Plusieurs invités correspondent. Précisez votre Prénom et votre Nom complet.'
  };
}

/**
 * Résout quel slot (ligne de Invités) utiliser pour cet invité & appareil.
 * Permet à N vrais homonymes 100 % identiques de commander chacun avec leur propre cooldown.
 */
function resolveGuestSlot_(cmdSheet, canonicalGuest, matchingRecords, clientId, cooldownMs) {
  const normTarget = normStr_(canonicalGuest);
  const slotMap = {};
  for (const rec of matchingRecords) {
    slotMap[rec.rowId] = { slotId: rec.rowId, clientId: '', lastOrderAt: 0, hasEntree: false };
  }

  const lastRow = cmdSheet.getLastRow();
  if (lastRow >= 2) {
    const numCols = Math.max(8, cmdSheet.getLastColumn());
    const rows = cmdSheet.getRange(2, 1, lastRow - 1, numCols).getValues();
    for (let i = 0; i < rows.length; i++) {
      const ts = rows[i][0];
      const guest = rows[i][2];
      const step = rows[i][3];
      const source = rows[i][7];
      const rSlot = numCols >= 9 ? String(rows[i][8] || '').trim() : '';
      const rClient = numCols >= 10 ? String(rows[i][9] || '').trim() : '';

      if (source === 'ADMIN') continue;
      if (normStr_(guest) !== normTarget) continue;

      const targetSlotId = (rSlot && slotMap[rSlot]) ? rSlot : matchingRecords[0].rowId;
      const s = slotMap[targetSlotId];
      if (!s) continue;
      if (rClient) s.clientId = rClient;
      if (String(step || '').indexOf('1') === 0) s.hasEntree = true;
      if (ts && typeof ts.getTime === 'function') s.lastOrderAt = Math.max(s.lastOrderAt, ts.getTime());
    }
  }

  const slots = Object.values(slotMap);

  // 1. Ce clientId a déjà un slot attribué
  if (clientId) {
    const owned = slots.find(s => s.clientId === clientId);
    if (owned) return { slot: owned };
  }

  // 2. Un slot libre existe (autre homonyme pas encore passé)
  const free = slots.find(s => !s.clientId && s.lastOrderAt === 0);
  if (free) return { slot: free };

  // 3. Tous les slots sont déjà réclamés : vérifier si le moins récent a expiré son cooldown
  const now = Date.now();
  const expired = slots
    .filter(s => cooldownMs <= 0 || (now - s.lastOrderAt) >= cooldownMs)
    .sort((a, b) => a.lastOrderAt - b.lastOrderAt);
  if (expired.length > 0) {
    return { slot: expired[0] };
  }

  // 4. Tous les slots d'homonymes sont actuellement en cooldown
  const minRemainingMs = Math.min(...slots.map(s => Math.max(0, cooldownMs - (now - s.lastOrderAt))));
  return {
    slot: null,
    remainingSec: Math.ceil(minRemainingMs / 1000)
  };
}

function readOrders_(ss) {
  const sheet = ss.getSheetByName('Commandes');
  if (!sheet || sheet.getLastRow() < 2) return [];
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 10).getValues();
  const orders = [];
  rows.forEach((r, idx) => {
    const guest = String(r[2] || '').trim();
    const dish = String(r[4] || '').trim();
    if (!guest && !dish) return;
    const ts = r[0];
    const parsedTs = ts && typeof ts.getTime === 'function'
      ? ts.getTime()
      : (Date.parse(String(ts || '')) || 0);
    const rawStatus = String(r[6] || '').trim();
    orders.push({
      row: idx + 2,
      timestamp: parsedTs,
      table: String(r[1] || '').trim(),
      guest: guest,
      step: String(r[3] || '').trim(),
      dish: dish,
      side: String(r[5] || '').trim(),
      status: VALID_STATUSES.includes(rawStatus) ? rawStatus : 'En attente',
      source: String(r[7] || '').trim() || 'INVITE'
    });
  });
  return orders;
}

function doGet(e) {
  const params = (e && e.parameter) || {};
  const action = params.action || 'config';
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cfg = readConfig_(ss);

  if (action === 'admin_check') {
    const k = String(params.k || '').trim();
    const isAdmin = Boolean(k && k === getAdminKey_());
    if (!isAdmin) return jsonOut_({ ok: true, admin: false, config: cfg });
    return jsonOut_({
      ok: true,
      admin: true,
      config: cfg,
      guests: readGuests_(ss)
    });
  }

  if (action === 'admin_orders') {
    const k = String(params.k || '').trim();
    const isAdmin = Boolean(k && k === getAdminKey_());
    if (!isAdmin) return jsonOut_({ ok: false, admin: false, message: 'Accès non autorisé.' });
    return jsonOut_({
      ok: true,
      admin: true,
      serverTime: Date.now(),
      config: cfg,
      orders: readOrders_(ss)
    });
  }

  return jsonOut_({ ok: true, config: cfg });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return jsonOut_({ ok: false, message: 'Serveur occupé, réessayez dans un instant.' });
  }

  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const action = body.action || 'order';
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const cfg = readConfig_(ss);
    const adminKey = getAdminKey_();
    const isAdmin = Boolean(body.k && String(body.k).trim() === adminKey);

    if (action === 'admin_update_config') {
      if (!isAdmin) return jsonOut_({ ok: false, message: 'Accès non autorisé.' });
      writeConfig_(ss, body.config || {});
      return jsonOut_({ ok: true, config: readConfig_(ss) });
    }

    if (action === 'admin_add_guest') {
      if (!isAdmin) return jsonOut_({ ok: false, message: 'Accès non autorisé.' });
      const name = String(body.name || '').trim();
      if (name.length < 2) return jsonOut_({ ok: false, message: 'Nom trop court.' });
      const sheet = ss.getSheetByName('Invités');
      const { schema, records } = readGuestRecords_(ss);
      if (!records.some(r => normStr_(r.display) === normStr_(name))) {
        if (schema.mode === 'split') {
          const row = new Array(Math.max(schema.width, schema.nomCol + 1, schema.prenomCol + 1)).fill('');
          const parts = name.split(/\s+/);
          const prenom = parts.length > 1 ? parts.slice(0, -1).join(' ') : name;
          const nom = parts.length > 1 ? parts[parts.length - 1] : '';
          row[schema.prenomCol] = prenom;
          row[schema.nomCol] = nom;
          sheet.appendRow(row);
        } else {
          const row = new Array(Math.max(schema.width, schema.col + 1)).fill('');
          row[schema.col] = name;
          sheet.appendRow(row);
        }
      }
      return jsonOut_({ ok: true, guests: readGuests_(ss) });
    }

    if (action === 'admin_remove_guest') {
      if (!isAdmin) return jsonOut_({ ok: false, message: 'Accès non autorisé.' });
      const target = normStr_(body.name || '');
      const sheet = ss.getSheetByName('Invités');
      const { records } = readGuestRecords_(ss);
      const found = records.find(r => normStr_(r.display) === target);
      if (found) sheet.deleteRow(found.rowNum);
      return jsonOut_({ ok: true, guests: readGuests_(ss) });
    }

    if (action === 'admin_set_status') {
      if (!isAdmin) return jsonOut_({ ok: false, message: 'Accès non autorisé.' });
      const rowNum = Number(body.row);
      const nextStatus = String(body.status || '').trim();
      if (!Number.isInteger(rowNum) || rowNum < 2 || !VALID_STATUSES.includes(nextStatus)) {
        return jsonOut_({ ok: false, message: 'Statut ou ligne invalide.' });
      }
      const sheet = ss.getSheetByName('Commandes');
      if (!sheet || rowNum > sheet.getLastRow()) {
        return jsonOut_({ ok: false, message: 'Commande introuvable.' });
      }
      sheet.getRange(rowNum, 7).setValue(nextStatus);
      return jsonOut_({
        ok: true,
        row: rowNum,
        status: nextStatus,
        serverTime: Date.now()
      });
    }

    if (action !== 'order') {
      return jsonOut_({ ok: false, message: 'Action inconnue.' });
    }

    // Validation de la commande
    const step = Number(body.step);
    const table = String(body.table || '').trim();
    const rawGuest = String(body.guest || '').trim();
    const clientId = String(body.clientId || '').trim().slice(0, 64);
    const plat = String(body.plat || '').trim();
    const acc = String(body.accompagnement || '').trim();

    if (!table) return jsonOut_({ ok: false, field: 'table', message: 'Sélectionnez votre numéro de table.' });
    if (!rawGuest || rawGuest.length < 2) {
      return jsonOut_({ ok: false, field: 'guest', message: 'Indiquez votre Prénom et Nom.' });
    }

    if (step === 1) {
      if (plat !== MENU_ENTREE) return jsonOut_({ ok: false, message: 'Entrée invalide.' });
    } else if (step === 2) {
      if (!MENU_PLATS.includes(plat) || !MENU_ACCOMPAGNEMENTS.includes(acc)) {
        return jsonOut_({ ok: false, message: 'Choix de plat ou d’accompagnement invalide.' });
      }
    } else {
      return jsonOut_({ ok: false, message: 'Étape de commande invalide.' });
    }

    const cleanPlat = plat.replace(/’/g, "'");
    const cleanAcc = step === 2 ? acc.replace(/’/g, "'") : '—';

    let canonicalGuest = rawGuest;
    let matchingRecords = [{ rowId: 'FREE-' + normStr_(rawGuest), display: rawGuest }];

    if (!isAdmin && cfg.verifInvites) {
      const { records } = readGuestRecords_(ss);
      if (!records.length) {
        return jsonOut_({
          ok: false,
          field: 'guest',
          message: "La liste des invités n'est pas encore configurée dans Google Sheets."
        });
      }
      const match = matchGuest_(rawGuest, records);
      if (!match.matched) {
        if (match.code === 'CHOOSE_GUEST') {
          return jsonOut_({
            ok: false,
            code: 'CHOOSE_GUEST',
            field: 'guest',
            candidates: match.candidates,
            message: match.message
          });
        }
        return jsonOut_({ ok: false, field: 'guest', message: match.message });
      }
      canonicalGuest = match.canonical;
      matchingRecords = match.records;
    }

    const cmdSheet = ss.getSheetByName('Commandes');
    const cooldownMs = (cfg.cooldownActif && cfg.cooldownMin > 0) ? cfg.cooldownMin * 60 * 1000 : 0;
    let slotId = 'ADMIN';

    if (!isAdmin) {
      const slotRes = resolveGuestSlot_(cmdSheet, canonicalGuest, matchingRecords, clientId, cooldownMs);
      if (!slotRes.slot) {
        return jsonOut_({
          ok: false,
          code: 'COOLDOWN',
          remainingSec: slotRes.remainingSec,
          message: 'Patientez encore avant votre prochaine commande.'
        });
      }
      slotId = slotRes.slot.slotId;

      if (step === 2 && !slotRes.slot.hasEntree) {
        return jsonOut_({
          ok: false,
          code: 'NEED_ENTREE',
          message: "Essayez de commencer par l'entrée d'abord."
        });
      }
      if (cooldownMs > 0 && slotRes.slot.lastOrderAt > 0) {
        const elapsed = Date.now() - slotRes.slot.lastOrderAt;
        if (elapsed < cooldownMs) {
          return jsonOut_({
            ok: false,
            code: 'COOLDOWN',
            remainingSec: Math.ceil((cooldownMs - elapsed) / 1000),
            message: 'Patientez encore avant votre prochaine commande.'
          });
        }
      }
    }

    const stepLabel = step === 1 ? '1 - Entrée' : '2 - Plat + Accompagnement';
    cmdSheet.appendRow([
      new Date(),
      table,
      canonicalGuest,
      stepLabel,
      cleanPlat,
      cleanAcc,
      'En attente',
      isAdmin ? 'ADMIN' : 'INVITE',
      slotId,
      isAdmin ? '' : clientId
    ]);

    return jsonOut_({
      ok: true,
      admin: isAdmin,
      guest: canonicalGuest,
      cooldownSec: isAdmin || !cfg.cooldownActif ? 0 : cfg.cooldownMin * 60,
      step
    });
  } catch (err) {
    return jsonOut_({ ok: false, message: 'Erreur serveur : ' + err.message });
  } finally {
    lock.releaseLock();
  }
}
