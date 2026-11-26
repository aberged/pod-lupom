#!/usr/bin/env node
// Collects public procurement procedures from the Serbian Public Procurement
// Portal (jnportal.ujn.gov.rs) the way a person would: it opens the public
// "Postupci" search with a filter for each territory and presses the portal's
// own JSON export button. No login and no hidden tokens: the page makes its
// own requests. One export per territory per run, with a pause in between.
//
// Output (published to GitHub Pages by the workflow):
//   site/data/index.json      list of territories and when each was fetched
//   site/data/<slug>.json     {meta, rows} for one territory
//   site/index.html           a small human-readable index
//
// When a territory fails, the previously published file is kept (marked
// stale), so a bad day on the portal never wipes the data.

import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(here, '..', 'site');
const DATA = path.join(SITE, 'data');
const PORTAL = (process.env.PORTAL_URL || 'https://jnportal.ujn.gov.rs/').replace(/\/?$/, '/');
const KONTAKT = (process.env.SAKUPLJAC_KONTAKT || '').trim();
const PAGES_URL = (process.env.PAGES_URL || derivePagesUrl()).replace(/\/?$/, '/');
const CHROME_PATH = process.env.CHROME_PATH || undefined; // local testing only
const CONFIG = JSON.parse(await readFile(path.join(here, process.env.SAKUPLJAC_CONFIG || 'config.json'), 'utf8'));

// The fields the Pod lupom app reads; anything else is dropped to keep files small.
const KEEP = ['Id', 'CAId', 'BusinessEntityName', 'Name', 'ReferenceNumber', 'CODECOREContractTypeId', 'TypeContract',
  'ProcedureTypeId', 'ProcedureType', 'CPVExtended', 'EstimatedValue', 'NoticePublishDate', 'Nuts', 'SubmissionDeadline',
  'TenderStatusId', 'TenderStatus', 'ComplaintExists', 'NegotiatedProcedureLegalBaseArticle', 'InsertTimestamp'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function derivePagesUrl() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) return '';
  const [owner, name] = repo.split('/');
  const host = `https://${owner.toLowerCase()}.github.io/`;
  return name.toLowerCase() === `${owner.toLowerCase()}.github.io` ? host : `${host}${name}/`;
}

// DevExtreme filter arrays, the same ones the Pod lupom app puts in its links.
const orC = (field, terms, op = 'contains') => terms.length === 1
  ? [field, op, terms[0]]
  : terms.slice(1).reduce((acc, t) => [...acc, 'or', [field, op, t]], [[field, op, terms[0]]]);
const andC = (...conds) => {
  const cs = conds.filter(Boolean);
  return cs.length === 1 ? cs[0] : cs.reduce((acc, c, i) => (i ? [...acc, 'and', c] : [c]), []);
};
const isoDay = (d) => d.toISOString().slice(0, 10);

function filterFor(t, since) {
  // "<place>, PIB" matches the seat of the contracting authority exactly
  // (its name ends with ", <SEAT>, PIB: ..."); some names have a space before the comma.
  const places = (t.mesta || []).flatMap((p) => [`${p}, PIB`, `${p} , PIB`]);
  return andC(places.length ? orC('BusinessEntityName', places) : null, ['NoticePublishDate', '>=', isoDay(since)]);
}
const searchUrl = (filter) => `${PORTAL}postupci-svi?initFilter=${encodeURIComponent(JSON.stringify(filter))}`;

const compact = (row) => (KEEP.some((k) => k in row)
  ? Object.fromEntries(KEEP.filter((k) => row[k] !== undefined && row[k] !== null && row[k] !== '').map((k) => [k, row[k]]))
  : row);

async function previous(slug) {
  if (!PAGES_URL) return null;
  try {
    const res = await fetch(`${PAGES_URL}data/${slug}.json`, { headers: { 'cache-control': 'no-cache' } });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

class Blocked extends Error {}

// Waits until the page's grid has loaded its first page and returns the total.
async function gridTotal(page) {
  await page.waitForFunction(() => {
    const el = document.querySelector('.dx-datagrid');
    const dx = window.DevExpress;
    if (!el || !dx) return false;
    const inst = dx.ui.dxDataGrid.getInstance(el.closest('.dx-widget'));
    const ds = inst && inst.getDataSource();
    return !!ds && ds.isLoaded() && !ds.isLoading();
  }, null, { timeout: 90_000, polling: 500 });
  return page.evaluate(() => window.DevExpress.ui.dxDataGrid
    .getInstance(document.querySelector('.dx-datagrid').closest('.dx-widget')).getDataSource().totalCount());
}

// The portal's own "JSON" export button: one request for the whole filtered list.
async function exportJson(page) {
  const button = page.locator('.dx-datagrid-header-panel .dx-button[title="JSON"]').first();
  await button.waitFor({ state: 'visible', timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 180_000 }), button.click()]);
  const text = await readFile(await download.path(), 'utf8');
  const parsed = JSON.parse(text.replace(/^﻿/, ''));
  if (!Array.isArray(parsed)) throw new Error('Izvoz nije niz redova');
  return parsed;
}

// Fallback: page through the grid the way a person would, 50 rows at a time.
async function readGrid(page, maxPages) {
  return page.evaluate(async (max) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const inst = window.DevExpress.ui.dxDataGrid.getInstance(document.querySelector('.dx-datagrid').closest('.dx-widget'));
    const ds = inst.getDataSource();
    const idle = async () => { for (let i = 0; i < 120 && ds.isLoading(); i++) await wait(500); };
    inst.option('paging.pageSize', 50);
    await wait(1500); await idle();
    const pages = Math.min(Math.ceil(ds.totalCount() / 50), max);
    const rows = [];
    for (let i = 0; i < pages; i++) {
      if (i) { inst.pageIndex(i); await wait(1500); await idle(); }
      rows.push(...ds.items());
    }
    return rows;
  }, maxPages);
}

async function collect(browser, t, since) {
  const context = await browser.newContext({
    locale: 'sr-RS',
    timezoneId: 'Europe/Belgrade',
    acceptDownloads: true,
    extraHTTPHeaders: KONTAKT ? { From: KONTAKT } : {},
  });
  const page = await context.newPage();
  let blocked = 0;
  page.on('response', (res) => {
    if (res.url().startsWith(PORTAL) && [403, 429].includes(res.status())) blocked = res.status();
  });
  try {
    const url = searchUrl(filterFor(t, since));
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    if (res && [403, 429].includes(res.status())) throw new Blocked(`Portal je vratio ${res.status()}`);
    const total = await gridTotal(page);
    if (blocked) throw new Blocked(`Portal je vratio ${blocked}`);
    log(`${t.slug}: na portalu ${total} postupaka`);
    let rows, nacin = 'json-izvoz';
    if (total === 0) rows = [];
    else {
      try {
        rows = await exportJson(page);
      } catch (err) {
        if (blocked) throw new Blocked(`Portal je vratio ${blocked}`);
        log(`${t.slug}: izvoz nije uspeo (${String(err.message).split('\n')[0]}), čitam tabelu`);
        rows = await readGrid(page, 60);
        nacin = 'tabela';
      }
    }
    if (blocked) throw new Blocked(`Portal je vratio ${blocked}`);
    return { rows: rows.map(compact), total, url, nacin };
  } finally {
    await context.close();
  }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function indexHtml(index) {
  const rows = index.teritorije.map((t) => `<tr><td><a href="${esc(t.file)}">${esc(t.naziv)}</a></td><td>${esc(t.count)}</td><td>${esc(t.preuzeto || '—')}</td><td>${t.ok ? 'sveže' : esc('zadržani stari podaci: ' + (t.greska || ''))}</td></tr>`).join('');
  return `<!DOCTYPE html><html lang="sr-Latn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pod lupom: podaci</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:860px;padding:24px;color:#17141f}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left}code{background:#f2eefc;padding:2px 5px;border-radius:4px}</style></head>
<body><h1>Pod lupom: podaci sa Portala javnih nabavki</h1>
<p>Sakupljač jednom dnevno otvara javnu pretragu „Postupci“ na <a href="${esc(PORTAL)}">Portalu javnih nabavki</a> i preuzima njen JSON izvoz. Ovo nisu zvanični podaci Kancelarije za javne nabavke; uvek proveri na Portalu.</p>
<table><thead><tr><th>Teritorija</th><th>Postupaka</th><th>Preuzeto (UTC)</th><th>Stanje</th></tr></thead><tbody>${rows}</tbody></table>
<p>Spisak za aplikacije: <code>data/index.json</code>. Poslednje pokretanje: ${esc(index.generated)}.</p></body></html>`;
}

async function main() {
  await mkdir(DATA, { recursive: true });
  const dana = Number(CONFIG.dana) || 120;
  const pause = (Number(CONFIG.pauzaIzmeduTeritorijaSekundi) || 8) * 1000;
  const since = new Date(Date.now() - dana * 864e5);
  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const index = { generated: new Date().toISOString(), portal: PORTAL, dana, teritorije: [] };
  let stop = '';
  try {
    for (const [i, t] of CONFIG.teritorije.entries()) {
      if (i) await sleep(pause);
      let result = null, error = stop;
      for (let attempt = 1; attempt <= 3 && !stop && !result; attempt++) {
        try {
          result = await collect(browser, t, since);
        } catch (err) {
          error = String(err.message || err).split('\n')[0];
          log(`${t.slug}: pokušaj ${attempt} nije uspeo: ${error}`);
          if (err instanceof Blocked) { stop = error; break; }
          if (attempt < 3) await sleep(attempt * 30_000);
        }
      }
      const entry = { slug: t.slug, naziv: t.naziv, oblast: t.oblast || '', file: `data/${t.slug}.json` };
      if (result) {
        const doc = {
          meta: {
            slug: t.slug, naziv: t.naziv, oblast: t.oblast || '', mesta: t.mesta || [], od: isoDay(since),
            preuzeto: new Date().toISOString(), izvor: 'Portal javnih nabavki, javna pretraga „Postupci“',
            url: result.url, ukupnoNaPortalu: result.total, nacin: result.nacin, zastarelo: false,
          },
          rows: result.rows,
        };
        if (result.total && result.rows.length < result.total) log(`${t.slug}: upozorenje, preuzeto ${result.rows.length} od ${result.total}`);
        await writeFile(path.join(DATA, `${t.slug}.json`), JSON.stringify(doc));
        Object.assign(entry, { ok: true, count: doc.rows.length, preuzeto: doc.meta.preuzeto });
        log(`${t.slug}: sačuvano ${doc.rows.length} redova (${result.nacin})`);
      } else {
        const old = await previous(t.slug);
        if (old && Array.isArray(old.rows)) {
          old.meta = { ...old.meta, zastarelo: true, greska: error };
          await writeFile(path.join(DATA, `${t.slug}.json`), JSON.stringify(old));
          Object.assign(entry, { ok: false, count: old.rows.length, preuzeto: old.meta.preuzeto, greska: error });
          log(`${t.slug}: zadržani stari podaci (${old.rows.length} redova)`);
        } else {
          Object.assign(entry, { ok: false, count: 0, preuzeto: null, greska: error });
          log(`${t.slug}: nema ni novih ni starih podataka`);
        }
      }
      index.teritorije.push(entry);
    }
  } finally {
    await browser.close();
  }
  await writeFile(path.join(DATA, 'index.json'), JSON.stringify(index, null, 1));
  await writeFile(path.join(SITE, 'index.html'), indexHtml(index));
  await writeFile(path.join(SITE, '.nojekyll'), '');
  if (stop) log(`Portal je odbio pristup (${stop}); preostale teritorije nisu ni pokušane.`);
  // Publish only when there is something to publish.
  if (!index.teritorije.some((t) => t.count > 0 || t.ok)) process.exit(1);
}

await main();
