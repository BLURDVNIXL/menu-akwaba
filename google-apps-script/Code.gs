/**
 * La Carte — Backend Google Apps Script pour Google Sheets
 *
 * Fonctionnalités :
 * - Initialisation automatique des 4 onglets (Commandes, Invités, Config, Cuisine)
 * - Vérification tolérante aux fautes de frappe sur la liste des invités (Levenshtein + ordre libre)
 * - Enchaînement storyboardé (Étape 1 Entrée -> Cooldown -> Étape 2 Plat + Accompagnement)
 * - Cooldown serveur par invité officiel + verrouillage LockService contre les doublons
 * - Accès caché Admin via clé secrète stockée dans PropertiesService (sans cooldown + gestion à chaud)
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
  if (cmdSheet.getLastRow() === 0) {
    cmdSheet.appendRow([
      'Date / Heure',
      'Table',
      'Invité',
      'Étape',
      'Plat',
      'Accompagnement',
      'Statut',
      'Source'
    ]);
  }
  cmdSheet.setFrozenRows(1);
  cmdSheet.getRange(1, 1, 1, 8)
    .setBackground('#1c1917')
    .setFontColor('#ffffff')
    .setFontWeight('bold');

  const statusRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['En attente', 'En préparation', 'Servi'], true)
    .setAllowInvalid(false)
    .build();
  cmdSheet.getRange(2, 7, 500, 1).setDataValidation(statusRule);

  // 2. Onglet Invités
  let guestSheet = ss.getSheetByName('Invités');
  if (!guestSheet) guestSheet = ss.insertSheet('Invités');
  if (guestSheet.getLastRow() === 0) {
    guestSheet.appendRow(['Nom complet']);
  }
  guestSheet.setFrozenRows(1);
  guestSheet.getRange(1, 1, 1, 1)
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
    // Normalise apostrophes en vérifiant les deux variantes ou exact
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

function readGuests_(ss) {
  const sheet = ss.getSheetByName('Invités');
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 1)
    .getValues()
    .map(r => String(r[0] || '').trim())
    .filter(Boolean);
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
 * Compare le nom saisi contre la liste d'invités avec tolérance aux fautes et ordre libre.
 */
function matchGuest_(inputName, guests) {
  const normIn = normStr_(inputName);
  if (!normIn || normIn.length < 2) {
    return { matched: false, message: 'Indiquez votre Prénom et Nom.' };
  }
  const inTokens = normIn.split(' ').filter(t => t.length >= 2);
  if (!inTokens.length) {
    return { matched: false, message: 'Indiquez votre Prénom et Nom complet.' };
  }

  // Correspondance exacte d'abord (même après normalisation)
  for (const g of guests) {
    if (normStr_(g) === normIn) {
      return { matched: true, canonical: g, score: 0 };
    }
  }

  const hits = [];
  for (const g of guests) {
    const gTokens = normStr_(g).split(' ').filter(t => t.length >= 2);
    if (!gTokens.length) continue;

    // Si l'invité saisi n'a qu'un seul mot mais l'invité officiel a Prénom + Nom,
    // on tolère seulement s'il n'y a aucune ambiguïté
    if (inTokens.length === 1 && gTokens.length > 1) {
      let bestSingle = Infinity;
      for (const gt of gTokens) bestSingle = Math.min(bestSingle, tokenDist_(inTokens[0], gt));
      if (bestSingle <= 1) hits.push({ canonical: g, score: bestSingle + 0.5, partial: true });
      continue;
    }

    // Matching glouton mot-à-mot (ordre libre : "Nom Prénom" == "Prénom Nom")
    const used = new Array(gTokens.length).fill(false);
    let totalDist = 0;
    let matchedCount = 0;
    for (const it of inTokens) {
      let bestIdx = -1, bestD = Infinity;
      for (let j = 0; j < gTokens.length; j++) {
        if (used[j]) continue;
        const d = tokenDist_(it, gTokens[j]);
        if (d < bestD) { bestD = d; bestIdx = j; }
      }
      if (bestIdx !== -1) {
        used[bestIdx] = true;
        totalDist += bestD;
        matchedCount++;
      }
    }

    const needed = Math.min(inTokens.length, gTokens.length);
    if (matchedCount >= needed && totalDist <= 3) {
      hits.push({ canonical: g, score: totalDist, partial: false });
    }
  }

  if (!hits.length) {
    return {
      matched: false,
      message: 'Nom introuvable sur la liste des invités. Vérifiez l’orthographe ou demandez à l’organisation.'
    };
  }

  hits.sort((a, b) => a.score - b.score);
  const best = hits[0];
  const tied = hits.filter(h => h.score === best.score && h.canonical !== best.canonical);
  if (tied.length > 0 || best.partial && hits.length > 1) {
    return {
      matched: false,
      message: 'Plusieurs invités correspondent. Précisez votre Prénom et votre Nom complet.'
    };
  }
  return { matched: true, canonical: best.canonical, score: best.score };
}

function getGuestHistory_(cmdSheet, canonicalGuest) {
  const normTarget = normStr_(canonicalGuest);
  const lastRow = cmdSheet.getLastRow();
  let lastOrderAt = 0;
  let hasEntree = false;
  if (lastRow < 2) return { lastOrderAt, hasEntree };

  const rows = cmdSheet.getRange(2, 1, lastRow - 1, 8).getValues();
  for (let i = 0; i < rows.length; i++) {
    const [ts, , guest, step, , , , source] = rows[i];
    if (normStr_(guest) !== normTarget) continue;
    if (String(step || '').indexOf('1') === 0) hasEntree = true;
    if (source !== 'ADMIN' && ts instanceof Date) {
      lastOrderAt = Math.max(lastOrderAt, ts.getTime());
    }
  }
  return { lastOrderAt, hasEntree };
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
      const existing = readGuests_(ss);
      if (!existing.some(g => normStr_(g) === normStr_(name))) {
        sheet.appendRow([name]);
      }
      return jsonOut_({ ok: true, guests: readGuests_(ss) });
    }

    if (action === 'admin_remove_guest') {
      if (!isAdmin) return jsonOut_({ ok: false, message: 'Accès non autorisé.' });
      const target = normStr_(body.name || '');
      const sheet = ss.getSheetByName('Invités');
      const last = sheet.getLastRow();
      if (last >= 2) {
        const vals = sheet.getRange(2, 1, last - 1, 1).getValues();
        for (let i = vals.length - 1; i >= 0; i--) {
          if (normStr_(vals[i][0]) === target) {
            sheet.deleteRow(i + 2);
            break;
          }
        }
      }
      return jsonOut_({ ok: true, guests: readGuests_(ss) });
    }

    if (action !== 'order') {
      return jsonOut_({ ok: false, message: 'Action inconnue.' });
    }

    // Validation de la commande
    const step = Number(body.step);
    const table = String(body.table || '').trim();
    const rawGuest = String(body.guest || '').trim();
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

    // Normalisation apostrophes pour uniformiser Cuisine!COUNTIF
    const cleanPlat = plat.replace(/’/g, "'");
    const cleanAcc = step === 2 ? acc.replace(/’/g, "'") : '—';

    let canonicalGuest = rawGuest;
    if (!isAdmin && cfg.verifInvites) {
      const guests = readGuests_(ss);
      if (!guests.length) {
        return jsonOut_({
          ok: false,
          field: 'guest',
          message: "La liste des invités n'est pas encore configurée dans Google Sheets."
        });
      }
      const match = matchGuest_(rawGuest, guests);
      if (!match.matched) {
        return jsonOut_({ ok: false, field: 'guest', message: match.message });
      }
      canonicalGuest = match.canonical;
    }

    const cmdSheet = ss.getSheetByName('Commandes');
    if (!isAdmin) {
      const hist = getGuestHistory_(cmdSheet, canonicalGuest);
      if (step === 2 && !hist.hasEntree) {
        return jsonOut_({
          ok: false,
          code: 'NEED_ENTREE',
          message: "Essayez de commencer par l'entrée d'abord."
        });
      }
      if (cfg.cooldownActif && cfg.cooldownMin > 0 && hist.lastOrderAt > 0) {
        const cooldownMs = cfg.cooldownMin * 60 * 1000;
        const elapsed = Date.now() - hist.lastOrderAt;
        if (elapsed < cooldownMs) {
          const remainingSec = Math.ceil((cooldownMs - elapsed) / 1000);
          return jsonOut_({
            ok: false,
            code: 'COOLDOWN',
            remainingSec,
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
      isAdmin ? 'ADMIN' : 'INVITE'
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
