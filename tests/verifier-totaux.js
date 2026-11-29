// Test des totaux de l'app Budget.
//
// Usage :  node tests/verifier-totaux.js chemin/vers/depenses.json [chemin/vers/depenses.csv]
//
// Les fichiers de dépenses sont personnels : ils ne sont PAS dans ce dépôt public,
// on passe leur chemin en argument. Nécessite Playwright (npm i -D playwright).
//
// Vérifie, au 29/11/2026, en important le fichier comme le ferait l'utilisateur :
//   1. remboursements d'amis = 13,36 € (une seule ligne « Remboursement ami »)
//   2. mois du 25 nov. hors loyer et hors remboursements = 149,54 €
//   3. semaine du 23 au 29 nov. (avec Amazon) = 179,10 €
// et que l'import CSV ne transforme plus les dépenses positives en remboursements.

const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const files = process.argv.slice(2);
if (!files.length) {
  console.error('Usage : node tests/verifier-totaux.js depenses.json [depenses.csv]');
  process.exit(2);
}

const EXPECTED = {
  refunds: 13.36,       // somme des montants négatifs « Remboursement ami »
  nRefunds: 1,
  month: 149.54,        // 25 nov. → 24 déc., hors loyer, remboursement non déduit
  monthNet: 136.18,     // même mois, remboursement déduit (affiché à part, « net »)
  week: 179.10,         // 23 → 29 nov., Amazon (62,15 €) compris
};

const APP = 'file://' + path.resolve(__dirname, '..', 'index.html');
let failures = 0;
const check = (label, got, want) => {
  const ok = typeof want === 'number' ? Math.abs(got - want) < 0.005 : got === want;
  if (!ok) failures++;
  console.log(`${ok ? 'OK  ' : 'ÉCHEC'} ${label} : ${got}${ok ? '' : ` (attendu ${want})`}`);
};

(async () => {
  const browser = await chromium.launch();
  for (const file of files) {
    console.log(`\n— Import de ${path.basename(file)}`);
    const page = await browser.newPage();
    await page.clock.setFixedTime(new Date(2026, 10, 29, 12, 0, 0)); // 29 nov. 2026, midi
    page.on('dialog', d => d.accept());
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(APP);
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload();
    await page.waitForFunction(() => typeof periodTotals === 'function');

    // Import par le même sélecteur de fichier que dans l'app
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.evaluate(() => document.getElementById('fileAny').click()),
    ]);
    await chooser.setFiles(file);
    await page.waitForFunction(() => S.expenses.some(e => !e.demo), null, { timeout: 5000 });

    const r = await page.evaluate(() => {
      const m = periodTotals('2026-11-25', '2026-12-24');
      const w = periodTotals('2026-11-23', '2026-11-29');
      const all = periodTotals('0000-01-01', '9999-12-31');
      return {
        refunds: all.refunds, nRefunds: all.nRefunds,
        month: m.spent, monthNet: m.net, week: w.spent,
        amazonInWeek: S.expenses.some(e => e.date >= '2026-11-23' && e.date <= '2026-11-29' && /amazon/i.test(e.merchant) && e.amount === 62.15),
        gaugeMonth: gaugeData('m').spent, gaugeWeek: gaugeData('w').spent, gaugeRefunds: gaugeData('m').refunds,
      };
    });
    check('Remboursements d’amis (total)', r.refunds, EXPECTED.refunds);
    check('Remboursements d’amis (nombre)', r.nRefunds, EXPECTED.nRefunds);
    check('Mois du 25 nov. (hors loyer, hors remboursement)', r.month, EXPECTED.month);
    check('Mois du 25 nov. net des remboursements', r.monthNet, EXPECTED.monthNet);
    check('Semaine du 23 au 29 nov.', r.week, EXPECTED.week);
    check('Amazon présent dans la semaine', r.amazonInWeek, true);
    check('Jauge mois = total du mois', r.gaugeMonth, EXPECTED.month);
    check('Jauge semaine = total de la semaine', r.gaugeWeek, EXPECTED.week);
    check('Remboursements affichés sous la jauge mois', r.gaugeRefunds, EXPECTED.refunds);
    check('Aucune erreur JavaScript', errors.length, 0);
    await page.close();
  }

  // Régression du bug « 249 remboursements » : CSV sans en-tête reconnu (chemin d'import générique)
  if (files.some(f => /\.csv$/i.test(f))) {
    console.log('\n— Import CSV générique (en-têtes renommés)');
    const csv = fs.readFileSync(files.find(f => /\.csv$/i.test(f)), 'utf8')
      .replace(/^﻿?id;date;libelle;categorie;montant/, 'n;jour;intitulé;categorie;valeur');
    const page = await browser.newPage();
    await page.clock.setFixedTime(new Date(2026, 10, 29, 12, 0, 0));
    await page.goto(APP);
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload();
    await page.waitForFunction(() => typeof importCSV === 'function');
    const g = await page.evaluate(text => {
      importCSV(text);
      return { exp: P.filter(p => p.kind === 'exp').length, ref: P.filter(p => p.kind === 'ref').length,
               refAmount: P.filter(p => p.kind === 'ref').reduce((s, p) => s + p.amount, 0) };
    }, csv);
    check('Propositions « remboursement »', g.ref, 1);
    check('Montant proposé en remboursement', Math.round(g.refAmount * 100) / 100, 13.36);
    check('Propositions « dépense »', g.exp, 250);
    await page.close();
  }

  await browser.close();
  console.log(failures ? `\n${failures} vérification(s) en échec.` : '\nTout est bon.');
  process.exit(failures ? 1 : 0);
})();
