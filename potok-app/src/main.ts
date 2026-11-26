import type { PotokConfigData } from './potok';

if (import.meta.env.DEV) {
  const { installDevPotok } = await import('./potok-dev');
  installDevPotok();
}

// Pod lupom as a potok app. It reads the procurement procedures that the
// collector (../sakupljac) publishes on GitHub Pages, shows the risk signals,
// upcoming deadlines, links into the official portal and letter drafts.
// The data source is kept in the app's config (`podLupom.url`), set by an
// editor; the app writes no values and starts no processes.
//
// No top-level await below this point: the build wrapper (vite.config.ts)
// runs this code inside a plain function.

type Lvl = 1 | 2 | 3;
type Sig = { k: string; l: Lvl; t: string; d: string };
type Raw = Record<string, unknown>;
type Row = {
  id: number | null; ca: number | null; buyer: string; name: string; ref: string; cpv: string; value: number | null;
  ct: 'W' | 'G' | 'S' | null; pt: number | null; ptxt: string; pub: Date | null; nuts: string; deadline: Date | null;
  st: number | null; complaint: boolean; legal: string; place: string;
  lot: string; no: string; cdate: Date | null; pib: string; supplier: string; final: number | null;
  sig: Sig[]; lvl: number; mine: boolean; fresh: boolean;
};
type Meta = {
  slug?: string; naziv?: string; oblast?: string; mesta?: string[]; od?: string; preuzeto?: string;
  url?: string; ukupnoNaPortalu?: number; zastarelo?: boolean; greska?: string;
};
type Dataset = { kind: 'p' | 'c'; rows: Row[]; meta: Meta; label: string; fromFile: boolean };
type IndexEntry = { slug: string; naziv: string; file: string; count: number; preuzeto: string | null; ok: boolean };
type Prefs = { kw: string[]; buyers: string[]; per: string; onlyMine: boolean; me: Record<string, string>; seen: Record<string, string> };

/* ---------- helpers ---------- */
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const $$ = <T extends HTMLElement = HTMLElement>(s: string) => [...document.querySelectorAll<T>(s)];
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const CY = 'АБВГДЂЕЖЗИЈКЛЉМНЊОПРСТЋУФХЦЧЏШабвгдђежзијклљмнњопрстћуфхцчџш';
const LA = 'A B V G D Đ E Ž Z I J K L Lj M N Nj O P R S T Ć U F H C Č Dž Š a b v g d đ e ž z i j k l lj m n nj o p r s t ć u f h c č dž š'.split(' ');
const TR: Record<string, string> = {};
[...CY].forEach((c, i) => { TR[c] = LA[i]; });
const isUp = (ch: string | undefined) => !!ch && ch !== ch.toLowerCase();
const lat = (s: unknown) => String(s ?? '').replace(/[\u0400-\u04FF]/g, (c, i: number, str: string) => {
  const t = TR[c];
  if (t === undefined) return c;
  if (t.length > 1 && isUp(c)) {
    const nx = str[i + 1], pv = str[i - 1];
    if (isUp(nx) || (!/\p{L}/u.test(nx || '') && isUp(pv))) return t.toUpperCase();
  }
  return t;
});
const norm = (s: unknown) => lat(s).toLowerCase().replace(/đ/g, 'dj').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/["„“”'«»]/g, '').replace(/\s+/g, ' ').trim();
const nkey = (s: string) => norm(s).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const nf = new Intl.NumberFormat('sr-Latn-RS', { maximumFractionDigits: 0 });
const din = (v: number | null) => (v == null ? '—' : nf.format(v) + ' din');
const big = (v: number) => (v >= 1e9 ? (v / 1e9).toFixed(2).replace('.', ',') + ' mlrd' : v >= 1e6 ? (v / 1e6).toFixed(1).replace('.', ',') + ' mil.' : nf.format(v));
const dd = (d: Date | null) => (d ? d.toLocaleDateString('sr-Latn-RS', { day: 'numeric', month: 'numeric', year: 'numeric' }) : '—');
const hm = (d: Date) => d.toLocaleTimeString('sr-Latn-RS', { hour: '2-digit', minute: '2-digit' });
const dt = (d: Date | null) => (d ? `${dd(d)} ${hm(d)}` : '—');
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const DAY = 864e5;

function toast(msg: string) {
  const t = $('#pl-toast');
  t.textContent = msg;
  t.classList.add('on');
  window.setTimeout(() => t.classList.remove('on'), 2200);
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Kopirano');
  } catch {
    const a = document.createElement('textarea');
    a.value = text;
    document.body.appendChild(a);
    a.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    a.remove();
    toast(ok ? 'Kopirano' : 'Označi tekst i kopiraj ga ručno');
  }
}

// The frame allows downloads, so a blob link is enough.
function saveFile(name: string, text: string, type = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/* ---------- preferences (this browser only) ---------- */
const LS = 'podlupom.potok.v1';
let P: Prefs = { kw: [], buyers: [], per: '90', onlyMine: true, me: {}, seen: {} };
try { P = { ...P, ...JSON.parse(localStorage.getItem(LS) || '{}') }; } catch { /* storage may be unavailable */ }
const savePrefs = () => { try { localStorage.setItem(LS, JSON.stringify(P)); } catch { /* ignore */ } };

/* ---------- portal vocabulary ---------- */
const PORTAL = 'https://jnportal.ujn.gov.rs/';
const PT: Record<number, string> = { 1: 'Otvoreni postupak', 2: 'Restriktivni postupak', 3: 'Konkurentni postupak sa pregovaranjem', 4: 'Konkurentni dijalog', 5: 'Partnerstvo za inovacije', 6: 'Pregovarački bez objavljivanja javnog poziva', 7: 'Pregovarački sa objavljivanjem javnog poziva', 11: 'Nabavka izuzeta od ZJN', 18: 'Restriktivni (informativno obaveštenje)', 19: 'Pregovarački (informativno obaveštenje)', 20: 'Otvoreni konkurs za dizajn', 21: 'Restriktivni konkurs za dizajn', 25: 'Sistem kvalifikacije', 26: 'Usluge iz Priloga 1.B', 27: 'Izmena ugovora po starom ZJN', 29: 'Ispod praga – mikro nabavke', 70: 'Istraživanje tržišta' };
const ST: Record<number, string> = { 1: 'U pripremi', 2: 'Objavljen', 3: 'Otvorene ponude', 4: 'Suspendovan (zaštita prava)', 5: 'Obustavljen', 6: 'Završen', 7: 'Poslati pozivi', 8: 'Poništen', 9: 'Odustanak' };
const CTN = { W: 'Radovi', G: 'Dobra', S: 'Usluge' } as const;
const ALIAS: Record<string, string[]> = {
  id: ['Id', 'TenderId'], ca: ['CAId'], buyer: ['BusinessEntityName', 'ContractingBody', 'OfficialName', 'Naručilac'],
  name: ['Name', 'TenderName', 'Naziv nabavke', 'Naziv predmeta'], ref: ['ReferenceNumber', 'Ref. broj'],
  ct: ['CODECOREContractTypeId', 'TypeContract', 'Vrsta predmeta'], pt: ['ProcedureTypeId', 'ProcedureType', 'Vrsta postupka'],
  ptx: ['ProcedureType', 'Vrsta postupka'], cpv: ['CPVExtended', 'CPV', 'ЦПВ'],
  value: ['EstimatedValue', 'EstimatedValueRaw', 'Proc. vrednost', 'LotContractedValue', 'Ug. vrednost'],
  pub: ['NoticePublishDate', 'Datum objave'], nuts: ['Nuts', 'НСТЈ', 'NSTJ'], deadline: ['SubmissionDeadline', 'Rok za podnošenje'],
  st: ['TenderStatusId', 'TenderStatus', 'Status'], complaint: ['ComplaintExists'], legal: ['NegotiatedProcedureLegalBaseArticle'],
  lot: ['LotInfo', 'Predmet / partija'], no: ['ContractNo', 'Ugovor br.'], cdate: ['ContractDate', 'Zaključen'],
  pib: ['ContractorIDs', 'PIB'], supplier: ['ContractorsNames', 'Ugovorna strana'], final: ['FinalValue', 'Ug. vred. sa izmenama'],
};
const AL: Record<string, string[]> = {};
for (const k in ALIAS) AL[k] = ALIAS[k].map(nkey);
const SIGLAB: Record<string, string> = { bez: 'Bez javnog poziva', rok: 'Rok za ponude', rep: 'Ponavljanje istog predmeta', prag: 'Tik ispod praga', praz: 'Rok preko praznika', zzp: 'Zahtev za zaštitu prava', obu: 'Obustavljen, poništen, odustanak', izm: 'Izmena ugovora', dom: 'Dominantan dobavljač' };
const SIGINFO: [string, string, string, string][] = [
  ['Bez javnog poziva', 'Vrsta postupka je pregovarački bez objavljivanja javnog poziva.', 'Nema otvorene konkurencije; naručilac poziva koga želi.', 'čl. 61 ZJN'],
  ['Rok ispod minimuma / kratak rok', 'Dani od objave do roka za ponude u otvorenom postupku, prema vrednosti i vrsti predmeta.', 'Kratak rok odgovara onome ko je unapred znao za nabavku.', 'čl. 52 ZJN'],
  ['Ponavljanje istog predmeta', 'Tri ili više postupaka istog naručioca sa istim CPV kodom (prvih 5 cifara) u 90 dana.', 'Moguće deljenje nabavke da bi se izbegli stroži postupci.', 'ZJN, zabrana deljenja nabavke'],
  ['Tik ispod praga', 'Procenjena vrednost do 5% ispod granice koja menja minimalni rok.', 'Vrednost je možda prilagođena pragu.', 'čl. 52 ZJN'],
  ['Rok preko praznika', 'Rok za ponude obuhvata period od 30. decembra do 8. januara.', 'Manje ponuđača stigne da pripremi ponudu.', 'dobra praksa'],
  ['Zahtev za zaštitu prava', 'Postupak je suspendovan ili postoji podnet zahtev.', 'Neko od ponuđača smatra da su prekršena pravila.', 'čl. 211–214 ZJN'],
  ['Obustavljen, poništen, odustanak', 'Status postupka.', 'Ponavljana neuspela nadmetanja otvaraju put pregovaranju.', 'čl. 147, čl. 61 st. 8 ZJN'],
  ['Izmena ugovora', 'Vrednost sa izmenama veća od ugovorene (izvoz tabele Ugovori).', 'Veliki aneksi povećavaju posao bez nadmetanja.', 'čl. 156–160 ZJN'],
  ['Dominantan dobavljač', 'Jedan dobavljač ima tri ili više ugovora i bar pola vrednosti kod istog naručioca.', 'Može ukazivati na slabu konkurenciju.', 'analitički pokazatelj'],
];
const EU_GS = 25897730, EU_W = 648966653;

/* ---------- parsing ---------- */
const isNull = (v: unknown) => v == null || v === '' || v === 'null' || v === 'undefined';
function num(v: unknown): number | null {
  if (isNull(v)) return null;
  if (typeof v === 'number') return v;
  let s = String(v).replace(/\s|din\.?|rsd|дин\.?/gi, '');
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}
function date(v: unknown): Date | null {
  if (isNull(v)) return null;
  const s = String(v).trim();
  const m = s.match(/^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})\.?(?:\s+(\d{1,2}):(\d{2}))?/);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}
function ptId(v: unknown): number | null {
  if (isNull(v)) return null;
  if (typeof v === 'number' || /^\d+$/.test(String(v))) return +v!;
  const s = norm(v);
  const hit = ([['bez objavljivanja', 6], ['sa objavljivanjem', 7], ['otvoreni postupak', 1], ['restriktivni postupak', 2], ['sa pregovaranjem', 3], ['konkurentni dijalog', 4], ['izuzet', 11], ['mikro', 29]] as const).find(([k]) => s.includes(k));
  return hit ? hit[1] : null;
}
function stId(v: unknown): number | null {
  if (isNull(v)) return null;
  if (typeof v === 'number' || /^\d+$/.test(String(v))) return +v!;
  const s = norm(v);
  const hit = ([['priprem', 1], ['objavljen', 2], ['otvorene', 3], ['suspend', 4], ['obustav', 5], ['zavrsen', 6], ['poslati', 7], ['ponist', 8], ['odustan', 9]] as const).find(([k]) => s.includes(k));
  return hit ? hit[1] : null;
}
function ctId(v: unknown): Row['ct'] {
  if (isNull(v)) return null;
  if (+v! === 1) return 'W';
  if (+v! === 2) return 'G';
  if (+v! === 3) return 'S';
  const s = norm(v);
  return s.includes('radov') ? 'W' : s.includes('dobr') ? 'G' : s.includes('uslug') ? 'S' : null;
}
function seat(b: string) {
  const parts = b.split(/,\s*(?:ПИБ|PIB)\s*:/i)[0].split(',').map((x) => x.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : '';
}
function shortB(b: string) {
  let s = b;
  const pib = /,\s*(?:ПИБ|PIB)/i.test(s);
  s = s.split(/,\s*(?:ПИБ|PIB)/i)[0];
  if (pib) {
    const p = s.split(/\s*,\s*/);
    while (p.length > 1 && p[p.length - 1].split(/\s+/).length <= 3 && !/["„“”]/.test(p[p.length - 1])) p.pop();
    s = p.join(', ');
  }
  return lat(s).trim().slice(0, 90);
}
function followTerm(b: string) {
  const s = shortB(b);
  const q = s.match(/["„“]([^"„“”]{3,})["“”]/);
  return (q ? q[1] : s).trim();
}

function normalize(raw: Raw[]): { kind: 'p' | 'c'; rows: Row[] } {
  if (!raw.length) return { kind: 'p', rows: [] };
  const keymap: Record<string, string> = {};
  raw.slice(0, 30).forEach((r) => Object.keys(r).forEach((k) => { const n = nkey(k); if (!(n in keymap)) keymap[n] = k; }));
  const has = (k: string) => AL[k].some((a) => a in keymap);
  if (!has('buyer') || !has('name')) throw new Error('Ne prepoznajem kolone. Izvezi tabelu „Postupci“ ili „Ugovori“ sa Portala.');
  const kind = has('supplier') || has('final') ? 'c' : 'p';
  const pick = (r: Raw, k: string): unknown => {
    for (const a of AL[k]) if (a in keymap && !isNull(r[keymap[a]])) return r[keymap[a]];
    return null;
  };
  const rows = raw.map((r): Row => {
    const buyer = String(pick(r, 'buyer') ?? '').trim();
    return {
      id: num(pick(r, 'id')), ca: num(pick(r, 'ca')), buyer, name: String(pick(r, 'name') ?? '').trim(),
      ref: String(pick(r, 'ref') ?? ''), cpv: String(pick(r, 'cpv') ?? ''), value: num(pick(r, 'value')),
      ct: ctId(pick(r, 'ct')), pt: ptId(pick(r, 'pt')), ptxt: String(pick(r, 'ptx') ?? ''), pub: date(pick(r, 'pub')),
      nuts: String(pick(r, 'nuts') ?? ''), deadline: date(pick(r, 'deadline')), st: stId(pick(r, 'st')),
      complaint: String(pick(r, 'complaint')) === 'true', legal: String(pick(r, 'legal') ?? ''), place: seat(buyer),
      lot: String(pick(r, 'lot') ?? ''), no: String(pick(r, 'no') ?? ''), cdate: date(pick(r, 'cdate')),
      pib: String(pick(r, 'pib') ?? ''), supplier: String(pick(r, 'supplier') ?? ''), final: num(pick(r, 'final')),
      sig: [], lvl: 0, mine: true, fresh: false,
    };
  });
  return { kind, rows };
}
function parseXML(t: string): Raw[] {
  return [...t.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const o: Raw = {};
    for (const f of m[1].matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)) o[f[1]] = f[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    return o;
  });
}

/* ---------- signals ---------- */
function minRok(r: Row): { floor: number; std?: number; why: string } {
  const v = r.value, W = r.ct === 'W';
  if (v == null) return { floor: 10, why: 'procenjena vrednost nije objavljena, pa je uzet najblaži minimum' };
  if (!r.ct) return v < 3e7 ? { floor: 10, why: 'vrsta predmeta nije poznata, pa je uzet najblaži minimum' } : { floor: 15, std: 20, why: 'vrsta predmeta nije poznata; najblaži redovni minimum je 25 dana, 20 uz elektronsko podnošenje' };
  if (W && v < 3e7) return { floor: 15, why: 'radovi ispod 30 mil. din' };
  if (!W && v < 1e7) return { floor: 10, why: 'dobra ili usluge ispod 10 mil. din' };
  return (W ? v >= EU_W : v >= EU_GS)
    ? { floor: 15, std: 30, why: 'iznad evropskog praga: 35 dana, 30 uz elektronsko podnošenje' }
    : { floor: 15, std: 20, why: 'ispod evropskog praga: 25 dana, 20 uz elektronsko podnošenje' };
}
function sigP(r: Row): Sig[] {
  const s: Sig[] = [];
  if (r.pt === 6) s.push({ k: 'bez', l: 3, t: 'Bez javnog poziva', d: 'Pregovarački postupak bez objavljivanja javnog poziva dozvoljen je samo u slučajevima iz čl. 61 ZJN (npr. samo jedan mogući dobavljač, krajnja hitnost).' + (r.legal ? ` Navedeni osnov: ${lat(r.legal)}.` : ' Osnov nije naveden u podacima.') });
  if (r.pt === 1 && r.pub && r.deadline) {
    const days = Math.round((day0(r.deadline).getTime() - day0(r.pub).getTime()) / DAY), m = minRok(r);
    if (days < m.floor - 1) s.push({ k: 'rok', l: 3, t: `Rok ${days} d, ispod minimuma`, d: `Od objave do roka za ponude prošlo je ${days} dana. Za ovu nabavku (${m.why}) zakon ne dozvoljava manje od ${m.floor} dana ni uz hitnost (čl. 52 ZJN). Proveri da li je rok produžen izmenom.` });
    else if (m.std && days < m.std - 1) s.push({ k: 'rok', l: 2, t: `Kratak rok: ${days} d`, d: `Redovan minimum je ${m.std} dana (${m.why}). Kraći rok, do 15 dana, dozvoljen je samo uz obrazloženu hitnost (čl. 52 ZJN).` });
  }
  if (r.pub && r.deadline) {
    const pub = r.pub, dl = r.deadline;
    if ([...new Set([pub.getFullYear() + 1, dl.getFullYear()])].some((Y) => pub <= new Date(Y, 0, 8, 23, 59) && dl >= new Date(Y - 1, 11, 30)))
      s.push({ k: 'praz', l: 1, t: 'Rok preko praznika', d: 'Rok za ponude obuhvata novogodišnje i božićne praznike, kada se teže priprema ponuda.' });
  }
  if (r.complaint || r.st === 4) s.push({ k: 'zzp', l: 1, t: 'Zahtev za zaštitu prava', d: 'Postupak je osporen. Ishod prati u odlukama Republičke komisije na Portalu.' });
  if (r.st === 5 || r.st === 8 || r.st === 9) s.push({ k: 'obu', l: 1, t: ST[r.st], d: 'Postupak nije doveo do ugovora. Ponavljana obustavljanja istog predmeta mogu da opravdaju pregovarački postupak (čl. 61 st. 8 ZJN).' });
  if (r.value != null) {
    const v = r.value;
    const T = r.ct === 'W' ? [3e7, EU_W] : [1e7, EU_GS];
    const t = T.find((x) => v >= x * 0.95 && v < x);
    if (t) s.push({ k: 'prag', l: 1, t: 'Tik ispod praga', d: `Procenjena vrednost je manje od 5% ispod granice od ${din(t)}, iznad koje važe duži rokovi. Može biti slučajno, ali vredi proveriti kako je vrednost procenjena.` });
  }
  return s;
}
function groupSignals(rows: Row[]) {
  const g: Record<string, Row[]> = {};
  rows.forEach((r) => {
    const c = (r.cpv.match(/\d{5}/) || [])[0];
    if (!c || !r.pub) return;
    (g[`${r.ca ?? norm(r.buyer)}|${c}`] ||= []).push(r);
  });
  Object.values(g).forEach((list) => {
    if (list.length < 3) return;
    list.sort((a, b) => a.pub!.getTime() - b.pub!.getTime());
    for (let i = 0; i < list.length; i++) {
      let j = i;
      while (j + 1 < list.length && list[j + 1].pub!.getTime() - list[i].pub!.getTime() <= 90 * DAY) j++;
      if (j - i + 1 < 3) continue;
      const n = j - i + 1, c = list[i].cpv.slice(0, 8);
      for (let x = i; x <= j; x++) if (!list[x].sig.some((s) => s.k === 'rep')) list[x].sig.push({ k: 'rep', l: 2, t: `Ponavljanje: ${n}× isti predmet`, d: `Isti naručilac je za 90 dana pokrenuo ${n} postupaka sa CPV ${c}. Zakon zabranjuje deljenje nabavke radi izbegavanja primene zakona ili pravila za veće vrednosti; proveri da li su nabavke mogle biti jedna.` });
    }
  });
}
function sigC(rows: Row[]) {
  const byBuyer: Record<string, Row[]> = {};
  rows.forEach((r) => {
    r.sig = [];
    (byBuyer[norm(r.buyer)] ||= []).push(r);
    if (r.value && r.final && r.final > r.value * 1.0001) {
      const p = (r.final - r.value) / r.value;
      r.sig.push({ k: 'izm', l: p > 0.15 ? 3 : p > 0.1 ? 2 : 1, t: `Izmena ugovora +${(p * 100).toFixed(1).replace('.', ',')}%`, d: `Vrednost je povećana sa ${din(r.value)} na ${din(r.final)}. Bez novog postupka izmena obima je dozvoljena do 10% (dobra i usluge) odnosno 15% (radovi) i ispod 15 / 50 mil. din (čl. 160 ZJN); dodatne isporuke i nepredviđene okolnosti do 50% uz posebne uslove (čl. 157–158).` });
    }
  });
  Object.values(byBuyer).forEach((list) => {
    const tot = list.reduce((a, r) => a + (r.final || r.value || 0), 0);
    if (!tot || list.length < 4) return;
    const bySup: Record<string, Row[]> = {};
    list.forEach((r) => { (bySup[norm(r.supplier)] ||= []).push(r); });
    Object.values(bySup).forEach((sl) => {
      const v = sl.reduce((a, r) => a + (r.final || r.value || 0), 0), share = Math.round((v / tot) * 100);
      if (sl.length >= 3 && v / tot >= 0.5) sl.forEach((r) => r.sig.push({ k: 'dom', l: 2, t: `Dominantan dobavljač ${share}%`, d: `${lat(r.supplier)} ima ${sl.length} ugovora i ${share}% ukupne vrednosti ugovora ovog naručioca u ovim podacima.` }));
    });
  });
}

/* ---------- state ---------- */
let CONFIG_DATA: PotokConfigData = {};
let CONFIG_REV = 0;
let CAN_MANAGE = false;
// Only members may read the app's config, so guests and non-members fall back
// to the source built into index.html (`data-izvor`).
const DEFAULT_URL = ($('#pl').dataset.izvor || '').trim();
let CONFIG_URL = ''; // the source saved in the config, '' when unset or unreadable
let CONFIG_ERR = '';
let SOURCE_URL = ''; // the source in use: CONFIG_URL || DEFAULT_URL
let SOURCE: Dataset | null = null; // from the collector
let FILE: Dataset | null = null; // a file the viewer dropped in
let VIEW: Row[] = [];
let SHOW = 100;
let SEL: Row | null = null;
let UP: Row[] = [];
let SETUP_OPEN = false;
const F = { q: '', sig: 'any', st: '', mine: P.onlyMine };
const current = () => FILE || SOURCE;
const places = () => SOURCE?.meta.mesta || [];

function matchMine(r: Row) {
  const pl = places();
  if (!pl.length && !P.buyers.length) return true;
  const p = norm(r.place), b = norm(r.buyer);
  return (!!p && pl.some((x) => norm(x) === p)) || P.buyers.some((x) => b.includes(norm(x))) || (!p && pl.some((x) => b.includes(norm(x))));
}

function prepare(kind: 'p' | 'c', rows: Row[], seenKey: string) {
  if (kind === 'p') { rows.forEach((r) => { r.sig = sigP(r); }); groupSignals(rows); } else sigC(rows);
  const seen = P.seen[seenKey] ? new Date(P.seen[seenKey]) : null;
  rows.forEach((r) => {
    r.sig.sort((a, b) => b.l - a.l);
    r.lvl = r.sig.reduce((m, s) => Math.max(m, s.l), 0);
    r.mine = matchMine(r);
    r.fresh = !!seen && !!r.pub && r.pub > seen;
  });
}

/* ---------- config and source ---------- */
type PlConf = { url?: string };
async function loadConfig() {
  SOURCE_URL = DEFAULT_URL;
  try {
    const reply = await window.potok.getConfig();
    if (!reply.ok) return reply.error === 'not_a_member' && DEFAULT_URL ? '' : reply.message ?? reply.error;
    CONFIG_DATA = reply.config?.data ?? {};
    CONFIG_REV = reply.config?.revision ?? 0;
    CAN_MANAGE = reply.manage;
    CONFIG_URL = ((CONFIG_DATA.podLupom as PlConf | undefined)?.url || '').trim();
    SOURCE_URL = CONFIG_URL || DEFAULT_URL;
    return '';
  } catch (err) {
    return String(err);
  }
}

async function saveSource(url: string) {
  const attempt = () => window.potok.saveConfig({ ...CONFIG_DATA, podLupom: { url } }, { revision: CONFIG_REV });
  let reply = await attempt();
  if (!reply.ok && reply.error === 'conflict') { await loadConfig(); reply = await attempt(); }
  if (!reply.ok) { toast(reply.message ?? `Čuvanje nije uspelo (${reply.error})`); return false; }
  CONFIG_DATA = reply.config.data;
  CONFIG_REV = reply.config.revision;
  CONFIG_URL = SOURCE_URL = url;
  return true;
}

async function fetchJson(url: string): Promise<unknown> {
  const stamp = new Date().toISOString().slice(0, 13); // refresh at most hourly
  const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'v=' + stamp, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Adresa je vratila ${res.status}`);
  return res.json();
}

async function loadSource() {
  if (!SOURCE_URL) { SOURCE = null; return; }
  try {
    const doc = await fetchJson(SOURCE_URL) as { meta?: Meta; rows?: Raw[] };
    if (!doc || !Array.isArray(doc.rows)) throw new Error('Na adresi nema podataka sakupljača.');
    const meta = doc.meta || {};
    const { kind, rows } = normalize(doc.rows);
    SOURCE = { kind, rows, meta, label: meta.naziv || 'Podaci', fromFile: false };
    const key = meta.slug || SOURCE_URL;
    prepare(kind, rows, key);
    // What was new on this visit stays marked until the next one.
    P.seen[key] = new Date().toISOString();
    savePrefs();
  } catch (err) {
    SOURCE = null;
    $('#pl-ares').innerHTML = `<div class="pl-banner err">Podaci nisu učitani sa ${esc(SOURCE_URL)}: ${esc((err as Error).message || err)}</div>`;
  }
}

function renderMeta() {
  const d = current();
  const m = SOURCE?.meta;
  $('#pl-meta').textContent = d?.fromFile
    ? `Uvezen fajl: ${d.label} · ${nf.format(d.rows.length)} redova`
    : m ? `${m.naziv || ''} · postupci objavljeni od ${m.od ? dd(new Date(m.od)) : '—'} · preuzeto ${m.preuzeto ? dt(new Date(m.preuzeto)) : '—'}`
      : SOURCE_URL ? 'Izvor podataka nije dostupan' : 'Izvor podataka nije podešen';
}

function renderSetup() {
  const box = $('#pl-setup');
  if (SOURCE_URL && !SETUP_OPEN) {
    const differs = CONFIG_URL && CONFIG_URL !== DEFAULT_URL;
    box.innerHTML = CAN_MANAGE ? `<div class="pl-row" style="margin:0 0 10px;justify-content:flex-end;align-items:center">${differs ? `<span class="pl-hint" style="flex:1">Gosti i nečlanovi grupe ne vide ovo podešavanje, pa za njih važi adresa ugrađena u aplikaciju: ${DEFAULT_URL ? `<code>${esc(DEFAULT_URL)}</code>` : 'nema je'}. Menja se u <code>data-izvor</code> u index.html i novim build-om.</span>` : ''}<button class="pl-ghost" type="button" id="pl-change">Promeni izvor podataka</button></div>` : '';
    return;
  }
  if (!CAN_MANAGE) {
    box.innerHTML = SOURCE_URL || CONFIG_ERR ? '' : '<div class="pl-empty">Urednik grupe još nije podesio izvor podataka. Do tada možeš da uvezeš fajl izvezen sa Portala (dole).</div>';
    return;
  }
  box.innerHTML = `<div class="pl-setup">
    <h3>Izvor podataka</h3>
    <p class="pl-hint">Adresa GitHub Pages sajta na kome sakupljač objavljuje podatke, na primer <code>https://ime.github.io/pod-lupom/</code>, ili direktna adresa jednog <code>data/*.json</code> fajla. Podešavanje važi za sve članove grupe.</p>
    <label class="pl-f">Adresa<input type="url" id="pl-base" value="${esc(SOURCE_URL.replace(/data\/[^/]+\.json$/, ''))}" placeholder="https://…github.io/pod-lupom/"></label>
    <div class="pl-row" style="margin:0"><button class="pl-btn" type="button" id="pl-list">Učitaj teritorije</button>${SOURCE_URL ? '<button class="pl-ghost" type="button" id="pl-cancel">Otkaži</button>' : ''}</div>
    <div id="pl-terr"></div>
  </div>`;
}

async function listTerritories() {
  const base = $<HTMLInputElement>('#pl-base').value.trim();
  const out = $('#pl-terr');
  if (!/^https:\/\//.test(base) && !(import.meta.env.DEV && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(base))) { out.innerHTML = '<p class="pl-hint">Adresa mora da počinje sa https://</p>'; return; }
  if (/\.json(\?|$)/.test(base)) {
    out.innerHTML = `<div class="pl-row"><button class="pl-btn" type="button" data-use="${esc(base)}">Koristi ovaj fajl</button></div>`;
    return;
  }
  const root = base.replace(/\/?$/, '/');
  out.innerHTML = '<p class="pl-hint">Učitavam…</p>';
  try {
    const idx = await fetchJson(root + 'data/index.json') as { teritorije?: IndexEntry[] };
    const list = idx.teritorije || [];
    out.innerHTML = list.length
      ? `<div class="pl-row">${list.map((t) => `<button class="pl-ghost" type="button" data-use="${esc(root + t.file)}">${esc(t.naziv)} · ${esc(t.count)}${t.ok ? '' : ' (stari podaci)'}</button>`).join('')}</div>`
      : '<p class="pl-hint">Spisak je prazan.</p>';
  } catch (err) {
    out.innerHTML = `<p class="pl-hint">Spisak nije učitan: ${esc((err as Error).message || err)}</p>`;
  }
}

/* ---------- analysis view ---------- */
function filtered(d: Dataset) {
  const q = norm(F.q);
  return d.rows
    .filter((r) => (!F.mine || r.mine)
      && (!q || norm(`${r.name} ${r.buyer} ${r.supplier} ${r.cpv}`).includes(q))
      && (F.sig === 'any' || (F.sig === 'some' ? r.lvl > 0 : F.sig === 'hi' ? r.lvl === 3 : F.sig === 'new' ? r.fresh : r.sig.some((s) => s.k === F.sig)))
      && (!F.st || String(r.st) === F.st))
    .sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.lvl - a.lvl || ((b.pub || b.cdate)?.getTime() ?? 0) - ((a.pub || a.cdate)?.getTime() ?? 0));
}
function top(rows: Row[], key: (r: Row) => string, val: (r: Row) => number) {
  const m: Record<string, [number, number]> = {};
  rows.forEach((r) => { const k = key(r); if (!k) return; m[k] ||= [0, 0]; m[k][0] += val(r) || 0; m[k][1]++; });
  return Object.entries(m).map(([k, [v, c]]) => [k, v, c] as [string, number, number]).sort((a, b) => b[1] - a[1]).slice(0, 7);
}
function bars(list: [string, number, number][], fmt: (v: number, c: number) => string) {
  const max = Math.max(...list.map((x) => x[1]), 1);
  return `<div class="pl-bars">${list.map(([n, v, c]) => `<div class="pl-bar"><span>${esc(n)}</span><span>${esc(fmt(v, c))}</span><i style="width:${Math.max(2, (v / max) * 100).toFixed(1)}%"></i></div>`).join('') || '<p class="pl-hint">Nema podataka.</p>'}</div>`;
}
const cell = (label: string, html: string, cls = '') => `<td data-l="${esc(label)}"${cls ? ` class="${cls}"` : ''}>${html}</td>`;

function renderAnalysis() {
  const box = $('#pl-ares');
  const d = current();
  renderMeta();
  if (!d) {
    if (!SOURCE_URL) box.innerHTML = CONFIG_ERR ? `<div class="pl-banner err">Podešavanje aplikacije nije učitano: ${esc(CONFIG_ERR)}</div>` : '';
    return;
  }
  VIEW = filtered(d);
  const isP = d.kind === 'p', all = d.rows.filter((r) => !F.mine || r.mine);
  const hi = all.filter((r) => r.lvl === 3).length, mid = all.filter((r) => r.lvl === 2).length, fresh = all.filter((r) => r.fresh).length;
  const now = Date.now(), soon = all.filter((r) => r.deadline && r.deadline.getTime() >= now && r.deadline.getTime() - now < 14 * DAY).length;
  const sum = all.reduce((a, r) => a + ((isP ? r.value : r.final || r.value) || 0), 0);
  const present = new Set(d.rows.flatMap((r) => r.sig.map((s) => s.k)));
  const m = SOURCE?.meta;
  const banner = d.fromFile
    ? `<div class="pl-banner"><span><b>${esc(d.label)}</b> · uvezen fajl, vidiš ga samo ti</span><button class="pl-ghost" type="button" id="pl-clr">Vrati podatke sakupljača</button></div>`
    : m?.zastarelo ? `<div class="pl-banner warn">Poslednje preuzimanje nije uspelo (${esc(m.greska || 'nepoznata greška')}), pa su prikazani podaci od ${esc(m.preuzeto ? dt(new Date(m.preuzeto)) : '—')}.</div>` : '';
  const head = isP
    ? '<th>Signali</th><th>Naručilac</th><th>Nabavka</th><th>Postupak</th><th class="n">Proc. vrednost</th><th>Objava</th><th>Rok</th><th>Status</th>'
    : '<th>Signali</th><th>Naručilac</th><th>Predmet</th><th>Dobavljač</th><th class="n">Ugovoreno</th><th class="n">Sa izmenama</th><th>Zaključen</th>';
  const rowHtml = (r: Row, i: number) => {
    const dots = r.sig.length ? r.sig.map((s) => `<span class="pl-dot l${s.l}" title="${esc(s.t)}"></span>`).join('') : '<span class="pl-hint">—</span>';
    const tags = (r.fresh ? '<br><span class="pl-sg nov">novo</span>' : r.sig.length ? '<br>' : '') + r.sig.map((s) => `<span class="pl-sg l${s.l}">${esc(s.t)}</span>`).join('');
    const common = cell('Signali', dots) + cell('Naručilac', esc(shortB(r.buyer))) + cell(isP ? 'Nabavka' : 'Predmet', esc(lat(r.name)) + tags);
    const rest = isP
      ? cell('Postupak', esc(PT[r.pt ?? 0] || lat(r.ptxt) || '—')) + cell('Proc. vrednost', esc(din(r.value)), 'n') + cell('Objava', esc(dd(r.pub)), 'd') + cell('Rok', esc(dt(r.deadline)), 'd') + cell('Status', esc(ST[r.st ?? 0] || '—'))
      : cell('Dobavljač', esc(lat(r.supplier))) + cell('Ugovoreno', esc(din(r.value)), 'n') + cell('Sa izmenama', esc(din(r.final)), 'n') + cell('Zaključen', esc(dd(r.cdate)), 'd');
    return `<tr data-i="${i}" tabindex="0">${common}${rest}</tr>`;
  };
  box.innerHTML = `${banner}
  <div class="pl-kpis">
    <div class="pl-kpi"><b>${nf.format(all.length)}</b><span>${isP ? 'postupaka' : 'ugovora'}${F.mine && places().length ? ' na teritoriji' : ''}</span></div>
    <div class="pl-kpi"><b>${big(sum)}</b><span>${isP ? 'procenjena vrednost (din)' : 'vrednost sa izmenama (din)'}</span></div>
    <div class="pl-kpi r"><b>${nf.format(hi)}</b><span>sa ozbiljnim signalom</span></div>
    <div class="pl-kpi o"><b>${nf.format(mid)}</b><span>sa signalom za proveru</span></div>
    ${isP ? `<div class="pl-kpi"><b>${nf.format(soon)}</b><span>rokova u narednih 14 dana</span></div>` : ''}
    ${fresh ? `<div class="pl-kpi"><b>${nf.format(fresh)}</b><span>novo od tvoje prošle posete</span></div>` : ''}
  </div>
  <div class="pl-two">
    <div><h3>Najveći naručioci</h3>${bars(top(all, (r) => shortB(r.buyer), (r) => (isP ? r.value : r.final || r.value) || 0), (v, c) => `${big(v)} · ${c}`)}</div>
    <div><h3>${isP ? 'Vrste postupaka' : 'Najveći dobavljači'}</h3>${isP ? bars(top(all, (r) => PT[r.pt ?? 0] || lat(r.ptxt) || 'Nepoznato', () => 1), (v) => `${v}`) : bars(top(all, (r) => lat(r.supplier).slice(0, 60), (r) => r.final || r.value || 0), (v, c) => `${big(v)} · ${c}`)}</div>
  </div>
  <div class="pl-filters">
    <label class="pl-f">Pretraga (latinica ili ćirilica)<input type="search" id="fq" value="${esc(F.q)}" placeholder="naziv, naručilac, CPV…"></label>
    <label class="pl-f">Signal<select id="fs"><option value="any">Svi redovi</option><option value="new">Novo od prošle posete</option><option value="some">Bilo koji signal</option><option value="hi">Samo ozbiljni</option>${Object.entries(SIGLAB).filter(([k]) => present.has(k)).map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join('')}</select></label>
    ${isP ? `<label class="pl-f">Status<select id="fst"><option value="">Svi statusi</option>${Object.entries(ST).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>` : ''}
    <label class="pl-chk"><input type="checkbox" id="fm"${F.mine ? ' checked' : ''}> Samo teritorija i moji naručioci</label>
  </div>
  <p class="pl-hint">${nf.format(VIEW.length)} prikazano${m?.ukupnoNaPortalu != null && !d.fromFile ? ` · na Portalu u trenutku preuzimanja: ${nf.format(m.ukupnoNaPortalu)}` : ''}</p>
  ${VIEW.length
    ? `<div class="pl-scroll"><table class="pl-table pl-stack"><thead><tr>${head}</tr></thead><tbody>${VIEW.slice(0, SHOW).map(rowHtml).join('')}</tbody></table></div>${VIEW.length > SHOW ? `<div class="pl-more"><button class="pl-ghost" type="button" id="pl-more">Prikaži još ${Math.min(100, VIEW.length - SHOW)}</button></div>` : ''}`
    : '<div class="pl-empty">Nijedan red ne odgovara filterima.</div>'}`;
  $<HTMLSelectElement>('#fs').value = F.sig;
  const st = document.querySelector<HTMLSelectElement>('#fst');
  if (st) st.value = F.st;
}

function openDetail(r: Row) {
  SEL = r;
  const d = current()!;
  const isP = d.kind === 'p';
  const url = r.id ? `${PORTAL}tender-eo/${r.id}` : '';
  const facts: [string, string][] = isP
    ? [['Naručilac', lat(r.buyer)], ['Ref. broj', lat(r.ref)], ['Predmet', r.ct ? CTN[r.ct] : ''], ['Postupak', PT[r.pt ?? 0] || lat(r.ptxt)], ['Osnov (čl. 61)', lat(r.legal)], ['CPV', lat(r.cpv)], ['Proc. vrednost', din(r.value)], ['Objavljeno', dd(r.pub)], ['Rok za ponude', dt(r.deadline)], ['NSTJ', lat(r.nuts)], ['Status', ST[r.st ?? 0] || '']]
    : [['Naručilac', lat(r.buyer)], ['Partija', lat(r.lot)], ['Ugovor br.', lat(r.no)], ['Zaključen', dd(r.cdate)], ['Dobavljač', lat(r.supplier)], ['PIB', r.pib], ['Ugovoreno', din(r.value)], ['Sa izmenama', din(r.final)]];
  $('#pl-sheet').innerHTML = `<div class="pl-row" style="justify-content:space-between;margin:0 0 10px"><span class="pl-k">${isP ? 'Postupak' : 'Ugovor'}${r.id ? ' · ID ' + esc(r.id) : ''}</span><button class="pl-ghost" type="button" id="pl-x">Zatvori</button></div>
    <h2 id="pl-dtitle">${esc(lat(r.name))}</h2>
    ${r.sig.length ? r.sig.map((s) => `<div class="pl-sig l${s.l}"><b>${esc(s.t)}</b>${esc(s.d)}</div>`).join('') : '<p class="pl-hint">Nema automatskih signala. To ne znači da je sve u redu, samo da u objavljenim poljima nema upadljivih obrazaca.</p>'}
    <dl>${facts.filter(([, v]) => v && v !== '—').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <div class="pl-row">${url ? `<a class="pl-btn" href="${esc(url)}" target="_blank" rel="noopener">Otvori na Portalu ↗</a>` : ''}<button class="pl-ghost" type="button" data-tpl="info">Zahtev za informacije</button><button class="pl-ghost" type="button" data-tpl="kjn">Obavesti Kancelariju</button><button class="pl-ghost" type="button" id="pl-follow">Prati naručioca</button></div>`;
  $('#pl-ov').hidden = false;
  $('#pl-x').focus();
}
const closeDetail = () => { $('#pl-ov').hidden = true; };

/* ---------- deadlines and calendar ---------- */
const icsEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const icsD = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}00`;
const icsDay = (d: Date) => iso(d).replace(/-/g, '');
function ics(list: Row[]) {
  const stamp = icsD(new Date());
  let o = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Pod lupom//SR\r\nCALSCALE:GREGORIAN\r\n';
  list.forEach((r) => {
    if (!r.deadline) return;
    const url = r.id ? `${PORTAL}tender-eo/${r.id}` : PORTAL, name = lat(r.name), b = shortB(r.buyer), uid = r.id ?? Math.random().toString(36).slice(2);
    o += `BEGIN:VEVENT\r\nUID:rok-${uid}@podlupom\r\nDTSTAMP:${stamp}\r\nDTSTART:${icsD(r.deadline)}\r\nDTEND:${icsD(new Date(r.deadline.getTime() + 36e5))}\r\nSUMMARY:${icsEsc('Rok za ponude: ' + name)}\r\nDESCRIPTION:${icsEsc(b + '\n' + url)}\r\nURL:${url}\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:${icsEsc('Rok za ponude: ' + name)}\r\nTRIGGER:-P2D\r\nEND:VALARM\r\nEND:VEVENT\r\n`;
    const z = new Date(r.deadline);
    z.setDate(z.getDate() - 3);
    if (z > new Date()) {
      const z2 = new Date(z);
      z2.setDate(z2.getDate() + 1);
      o += `BEGIN:VEVENT\r\nUID:zzp-${uid}@podlupom\r\nDTSTAMP:${stamp}\r\nDTSTART;VALUE=DATE:${icsDay(z)}\r\nDTEND;VALUE=DATE:${icsDay(z2)}\r\nSUMMARY:${icsEsc('Poslednji dan za ZZP na dokumentaciju: ' + name)}\r\nDESCRIPTION:${icsEsc(b + '\nZahtev za zaštitu prava na dokumentaciju mora stići najkasnije 3 dana pre roka za ponude (čl. 214 ZJN).\n' + url)}\r\nEND:VEVENT\r\n`;
    }
  });
  return o + 'END:VCALENDAR\r\n';
}
function renderDeadlines() {
  const box = $('#pl-dlist');
  const d = current();
  const now = new Date();
  UP = d && d.kind === 'p' ? d.rows.filter((r) => r.deadline && r.deadline > now && (!F.mine || r.mine) && ![5, 6, 8, 9].includes(r.st ?? 0)).sort((a, b) => a.deadline!.getTime() - b.deadline!.getTime()) : [];
  $('#pl-icsall').hidden = !UP.length;
  if (!UP.length) { box.innerHTML = `<div class="pl-empty">${d ? 'Nema rokova koji tek dolaze.' : 'Još nema podataka.'}</div>`; return; }
  box.innerHTML = UP.slice(0, 150).map((r, i) => {
    const z = new Date(r.deadline!);
    z.setDate(z.getDate() - 3);
    const left = Math.ceil((day0(r.deadline!).getTime() - day0(now).getTime()) / DAY);
    return `<div class="pl-dlr"><div class="when"><b>${esc(dd(r.deadline))}</b><span>${esc(hm(r.deadline!))} · za ${left} ${left === 1 ? 'dan' : 'dana'}</span></div>
      <div><b>${esc(lat(r.name))}</b><br><span class="pl-hint">${esc(shortB(r.buyer))} · ${z < day0(now) ? 'rok za ZZP na dokumentaciju je prošao' : 'ZZP na dokumentaciju do ' + esc(dd(z))}</span>${r.sig.length ? '<br>' + r.sig.map((s) => `<span class="pl-sg l${s.l}">${esc(s.t)}</span>`).join('') : ''}</div>
      <div class="pl-row" style="margin:0">${r.id ? `<a class="pl-ghost" href="${esc(PORTAL + 'tender-eo/' + r.id)}" target="_blank" rel="noopener">Portal ↗</a>` : ''}<button class="pl-ghost" type="button" data-ics="${i}">.ics</button></div></div>`;
  }).join('');
}

/* ---------- portal links ---------- */
type Cond = unknown[];
const flink = (page: string, f: Cond | null) => PORTAL + page + (f ? '?initFilter=' + encodeURIComponent(JSON.stringify(f)) : '');
const orC = (field: string, terms: (string | number)[], op = 'contains'): Cond => (terms.length === 1
  ? [field, op, terms[0]]
  : terms.slice(1).reduce<Cond>((a, t) => [...a, 'or', [field, op, t]], [[field, op, terms[0]]]));
const andC = (...conds: (Cond | null)[]): Cond => {
  const cs = conds.filter((c): c is Cond => !!c);
  return cs.length === 1 ? cs[0] : cs.reduce<Cond>((a, c, i) => (i ? [...a, 'and', c] : [c]), []);
};
const since = () => {
  const d = new Date();
  if (P.per === 'y') return `${d.getFullYear()}-01-01`;
  d.setDate(d.getDate() - Number(P.per));
  return iso(d);
};
const perTxt = () => ({ 30: 'poslednjih 30 dana', 90: 'poslednjih 90 dana', y: 'ova godina', 365: 'poslednjih 12 meseci' } as Record<string, string>)[P.per];

function renderChips(id: 'kw' | 'buyers') {
  const box = $('#' + id), inp = box.querySelector('input')!;
  box.querySelectorAll('.pl-chip').forEach((c) => c.remove());
  P[id].forEach((v, i) => {
    const c = document.createElement('span');
    c.className = 'pl-chip';
    c.innerHTML = '<span></span><button type="button" aria-label="Ukloni">×</button>';
    c.firstElementChild!.textContent = v;
    c.lastElementChild!.addEventListener('click', () => { P[id].splice(i, 1); prefsChanged(); });
    box.insertBefore(c, inp);
  });
}
function bindChips(id: 'kw' | 'buyers') {
  const inp = $<HTMLInputElement>(`#${id}-in`);
  const add = () => {
    const v = inp.value.replace(/,$/, '').trim();
    if (v && !P[id].some((x) => norm(x) === norm(v))) P[id].push(v);
    inp.value = '';
    prefsChanged();
  };
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); }
    else if (e.key === 'Backspace' && !inp.value && P[id].length) { P[id].pop(); prefsChanged(); }
  }, potok.eventListenerOptions);
  inp.addEventListener('blur', () => { if (inp.value.trim()) add(); }, potok.eventListenerOptions);
}

function renderCards() {
  const pl = places();
  const pc = pl.length ? orC('BusinessEntityName', pl.flatMap((p) => [`${p}, PIB`, `${p} , PIB`])) : null;
  const from = since(), today = iso(new Date());
  const pt = pl.length ? (pl.length > 3 ? `${pl.slice(0, 2).join(', ')} i još ${pl.length - 2} mesta` : pl.join(', ')) : 'cela Srbija';
  const obl = SOURCE?.meta.oblast || '';
  $('#pl-ptitle').textContent = SOURCE?.meta.naziv ? `Pretrage na Portalu: ${SOURCE.meta.naziv}` : 'Pretrage na Portalu';
  type Card = { t: string; d: string; f: Cond | null; x: string; hi?: boolean; k?: string; extra?: [string, string][] };
  const cards: Card[] = [
    { t: 'Otvoreno sada', d: 'Nabavke kojima rok za ponude još traje.', f: andC(pc, ['TenderStatusId', '=', 2], ['SubmissionDeadline', '>=', today]), x: `Sedište: ${pt} · status objavljen · rok od danas` },
    { t: 'Novo u periodu', d: 'Sve nabavke objavljene u izabranom periodu.', f: andC(pc, ['NoticePublishDate', '>=', from]), x: `Sedište: ${pt} · ${perTxt()}` },
    { t: 'Bez javnog poziva', hi: true, d: 'Pregovarački postupak bez objavljivanja, dozvoljen samo izuzetno (čl. 61 ZJN).', f: andC(pc, ['ProcedureTypeId', '=', 6], ['NoticePublishDate', '>=', from]), x: `Sedište: ${pt} · ${perTxt()}` },
    { t: 'Lokalna samouprava', d: 'Gradske i opštinske uprave, službe i uprave za investicije.', f: andC(pc, orC('BusinessEntityName', ['uprav', 'opštin', 'grada']), ['NoticePublishDate', '>=', from]), x: `Naziv sadrži „uprav“, „opštin“ ili „grada“ · ${perTxt()}` },
    { t: 'Komunalna preduzeća', d: 'Voda, grejanje, čistoća, parking, prevoz.', f: andC(pc, ['BusinessEntityName', 'contains', 'komunaln'], ['NoticePublishDate', '>=', from]), x: `Naziv sadrži „komunaln“ · ${perTxt()}` },
    { t: 'Mesne zajednice kao naručioci', d: 'U nekim gradovima MZ nisu samostalni naručioci, pa lista može biti prazna.', f: andC(pc, ['BusinessEntityName', 'contains', 'mesna zajednica']), x: `Sedište: ${pt} · svi periodi` },
    P.kw.length
      ? { t: 'Pominje moju MZ ili ulicu', hi: true, d: 'Nabavke u čijem nazivu se pominju tvoje lokacije.', f: andC(pc, orC('Name', P.kw), ['NoticePublishDate', '>=', from]), x: `Naziv sadrži: ${P.kw.join(', ')} · ${perTxt()}` }
      : { t: 'Pominje moju MZ ili ulicu', d: 'Dodaj gore naziv mesne zajednice, ulica, parkova ili škola.', f: null, x: 'Još nema ključnih reči' },
    { t: 'Zaustavljene zbog zahteva za zaštitu prava', d: 'Odluku donosi Republička komisija.', f: andC(pc, ['TenderStatusId', '=', 4]), x: `Sedište: ${pt} · status suspendovan` },
    { t: 'Obustavljene, poništene, odustanak', d: 'Ponovljena obustavljanja mogu da otvore put pregovaračkom postupku.', f: andC(pc, orC('TenderStatusId', [5, 8, 9], '='), ['NoticePublishDate', '>=', from]), x: `Sedište: ${pt} · ${perTxt()}` },
    { t: 'Velike nabavke', d: 'Procenjena vrednost od 50 miliona dinara naviše.', f: andC(pc, ['EstimatedValue', '>=', 50000000], ['NoticePublishDate', '>=', from]), x: `Sedište: ${pt} · ≥ 50 mil. din · ${perTxt()}` },
  ];
  if (obl) cards.push({ t: 'Cela oblast (NSTJ)', d: 'Otvorene nabavke prema mestu izvršenja, bez obzira na sedište naručioca.', f: andC(['Nuts', 'contains', obl], ['TenderStatusId', '=', 2], ['SubmissionDeadline', '>=', today]), x: `NSTJ ${obl} · rok od danas` });
  P.buyers.forEach((b) => cards.push({ t: b, k: 'Naručilac koji pratiš', d: 'Postupci, odluke o dodeli i ugovori ovog naručioca.', f: andC(pc, ['BusinessEntityName', 'contains', b]), x: `Naziv sadrži „${b}“ · odluke i ugovori bez filtera sedišta`, extra: [['Odluke o dodeli', flink('odluke-o-dodeli-ugovora', ['OfficialName', 'contains', b])], ['Ugovori', flink('ugovori', ['OfficialName', 'contains', b])]] }));
  $('#pl-cards').innerHTML = cards.map((c) => {
    const url = c.f ? flink('postupci-svi', c.f) : '';
    return `<article class="pl-card${c.hi ? ' hi' : ''}">${c.k ? `<span class="pl-k">${esc(c.k)}</span>` : ''}<h3>${esc(c.t)}</h3><p>${esc(c.d)}</p><p class="flt">${esc(c.x)}</p><div class="acts">${url ? `<a class="pl-btn" href="${esc(url)}" target="_blank" rel="noopener">Otvori na Portalu ↗</a><button class="pl-ghost" type="button" data-copy="${esc(url)}">Kopiraj link</button>` : ''}${(c.extra || []).map(([n, u]) => `<a class="pl-ghost" href="${esc(u)}" target="_blank" rel="noopener">${esc(n)} ↗</a>`).join('')}</div></article>`;
  }).join('');
}

function prefsChanged() {
  savePrefs();
  renderChips('kw');
  renderChips('buyers');
  renderCards();
  [SOURCE, FILE].forEach((d) => d?.rows.forEach((r) => { r.mine = matchMine(r); }));
  renderAnalysis();
  renderDeadlines();
}

/* ---------- letters ---------- */
const DOCS = ['Odluka o pokretanju postupka', 'Izveštaj o postupku javne nabavke', 'Sve pristigle ponude', 'Zapisnik o otvaranju ponuda', 'Ugovor sa svim aneksima', 'Fakture i zapisnici o izvršenju'];
function fillGen(r: Row | null, tpl?: string) {
  if (tpl) $<HTMLSelectElement>('#tpl').value = tpl;
  if (r) {
    const isP = current()?.kind === 'p';
    $<HTMLInputElement>('#g-buyer').value = shortB(r.buyer);
    $<HTMLInputElement>('#g-name').value = lat(r.name);
    $<HTMLInputElement>('#g-ref').value = [lat(r.ref), r.id ? 'ID ' + r.id : ''].filter(Boolean).join(', ');
    const facts = isP
      ? [`vrsta postupka: ${PT[r.pt ?? 0] || lat(r.ptxt) || '—'}`, `procenjena vrednost: ${din(r.value)}`, `objavljeno: ${dd(r.pub)}`, `rok za ponude: ${dt(r.deadline)}`]
      : [`dobavljač: ${lat(r.supplier)}`, `ugovoreno: ${din(r.value)}`, `sa izmenama: ${din(r.final)}`];
    $<HTMLTextAreaElement>('#g-sig').value = [...r.sig.map((s) => `– ${s.t}: ${s.d}`), 'Podaci sa Portala: ' + facts.join('; ') + (r.id ? `; ${PORTAL}tender-eo/${r.id}` : '')].join('\n');
  }
  gen();
}
function gen() {
  const t = $<HTMLSelectElement>('#tpl').value;
  const v = (id: string) => $<HTMLInputElement>('#' + id).value.trim();
  const today = dd(new Date());
  const buyer = v('g-buyer') || '[naziv naručioca]', name = v('g-name') || '[predmet nabavke]', ref = v('g-ref'), sig = v('g-sig');
  const me = v('g-me') || '[ime i prezime]', adr = v('g-adr') || '[adresa]', mail = v('g-mail') || '[e-pošta]', city = v('g-city') || '[mesto]';
  const docs = $$<HTMLInputElement>('#g-docs input:checked').map((x) => x.value);
  $('#g-docs').hidden = t !== 'info';
  const nab = `javnom nabavkom „${name}“${ref ? ` (${ref})` : ''}`;
  let o: string;
  if (t === 'info') o = `${buyer}\n\nPredmet: Zahtev za pristup informacijama od javnog značaja\n\nNa osnovu člana 15. stav 1. Zakona o slobodnom pristupu informacijama od javnog značaja, podnosim zahtev za pristup informacijama u vezi sa ${nab}.\n\nMolim da mi dostavite kopije sledećih dokumenata:\n${(docs.length ? docs : ['[dokument]']).map((d, i) => `${i + 1}. ${d}`).join('\n')}\n\nDokumente možete dostaviti elektronskom poštom na adresu ${mail}. Ukoliko se pojedini dokumenti ne mogu dostaviti u celosti, molim da mi dostavite delove koji nisu izuzeti od prava na pristup, uz obrazloženje.\n\nU ${city}, ${today}.\n\n${me}\n${adr}\n${mail}`;
  else if (t === 'kjn') o = `Kancelarija za javne nabavke\nBeograd\n\nPredmet: Obaveštenje o mogućim nepravilnostima u postupku javne nabavke (član 180. Zakona o javnim nabavkama)\n\nObaveštavam vas o okolnostima koje mogu ukazivati na nepravilnosti u postupku koji sprovodi ${buyer}, u vezi sa ${nab}.\n\nUočene okolnosti:\n${sig || '[opis]'}\n\nPredlažem da Kancelarija u okviru monitoringa proveri navedene okolnosti i, ukoliko oceni da je to u javnom interesu, razmotri podnošenje zahteva za zaštitu prava (član 211. Zakona o javnim nabavkama). Spreman/na sam da dostavim dodatne informacije.\n\nU ${city}, ${today}.\n\nPodnosilac:\n${me}\n${adr}\n${mail}`;
  else o = `Poštovani,\n\nobraćam vam se kao građanin/ka u vezi sa ${nab}, koju sprovodi ${buyer}.\n\n${sig || '[šta je uočeno]'}\n\nMolim da na sednici skupštine postavite odborničko pitanje: zašto je nabavka sprovedena na ovaj način, koliko je ponuda pristiglo i ko je izabran, kao i da zatražite da izveštaj o postupku i ugovor budu javno objavljeni.\n\nS poštovanjem,\n${me}\n${adr}\n${mail}`;
  $<HTMLTextAreaElement>('#g-out').value = o;
  $('#g-note').textContent = t === 'kjn'
    ? 'Kancelarija postupa samo po obaveštenju čiji je podnosilac poznat (čl. 180 ZJN). Aktuelnu adresu za prijem podnesaka proveri na sajtu ujn.gov.rs.'
    : t === 'info' ? 'Naručilac je dužan da odgovori u roku od 15 dana. Ako ne odgovori ili odbije, žalba ide Povereniku za informacije od javnog značaja.' : '';
}

/* ---------- views ---------- */
let viewName = 'pregled';
function show(view: string) {
  viewName = view;
  $$('.pl-view').forEach((s) => s.classList.toggle('on', s.id === 'v-' + view));
  $$<HTMLButtonElement>('.pl-tabs button').forEach((b) => (b.dataset.view === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
}

/* ---------- events ---------- */
const opts = potok.eventListenerOptions;
$('.pl-tabs').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-view]');
  if (b) show(b.dataset.view!);
}, opts);

const ares = $('#pl-ares');
let searchTimer = 0;
ares.addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id !== 'fq') return;
  F.q = el.value;
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    SHOW = 100;
    renderAnalysis();
    const q = $<HTMLInputElement>('#fq');
    q.focus();
    q.setSelectionRange(q.value.length, q.value.length);
  }, 250);
}, opts);
ares.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id === 'fs') F.sig = el.value;
  else if (el.id === 'fst') F.st = el.value;
  else if (el.id === 'fm') { F.mine = el.checked; P.onlyMine = el.checked; savePrefs(); renderDeadlines(); }
  else return;
  SHOW = 100;
  renderAnalysis();
}, opts);
ares.addEventListener('click', (e) => {
  const el = e.target as HTMLElement;
  if (el.id === 'pl-more') { SHOW += 100; renderAnalysis(); return; }
  if (el.id === 'pl-clr') { FILE = null; renderAnalysis(); renderDeadlines(); return; }
  const tr = el.closest<HTMLTableRowElement>('tr[data-i]');
  if (tr) openDetail(VIEW[Number(tr.dataset.i)]);
}, opts);
ares.addEventListener('keydown', (e) => {
  const tr = (e.target as HTMLElement).closest<HTMLTableRowElement>('tr[data-i]');
  if (tr && e.key === 'Enter') openDetail(VIEW[Number(tr.dataset.i)]);
}, opts);

$('#pl-ov').addEventListener('click', (e) => {
  const el = e.target as HTMLElement;
  if (el.id === 'pl-ov' || el.id === 'pl-x') { closeDetail(); return; }
  const tpl = el.closest<HTMLElement>('[data-tpl]');
  if (tpl) { fillGen(SEL, tpl.dataset.tpl); closeDetail(); show('reaguj'); return; }
  if (el.id === 'pl-follow' && SEL) {
    const b = followTerm(SEL.buyer);
    if (!P.buyers.some((x) => norm(x) === norm(b))) { P.buyers.push(b); prefsChanged(); }
    toast('Dodato u naručioce koje pratiš');
  }
}, opts);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#pl-ov').hidden) closeDetail(); }, opts);

$('#pl-setup').addEventListener('click', async (e) => {
  const el = e.target as HTMLElement;
  if (el.id === 'pl-change') { SETUP_OPEN = true; renderSetup(); return; }
  if (el.id === 'pl-cancel') { SETUP_OPEN = false; renderSetup(); return; }
  if (el.id === 'pl-list') { await listTerritories(); return; }
  const use = el.closest<HTMLElement>('[data-use]');
  if (use && await saveSource(use.dataset.use!)) {
    SETUP_OPEN = false;
    toast('Izvor sačuvan za celu grupu');
    await reloadSource();
  }
}, opts);

async function handleFile(f: File | undefined) {
  if (!f) return;
  const hint = $('#pl-drophint');
  hint.textContent = 'Učitavam…';
  try {
    const text = (await f.text()).replace(/^\uFEFF/, '').trim();
    let raw: Raw[];
    if (text.startsWith('<')) raw = parseXML(text);
    else {
      const j = JSON.parse(text) as unknown;
      raw = Array.isArray(j) ? j as Raw[] : ((j as { rows?: Raw[]; data?: Raw[] }).rows || (j as { data?: Raw[] }).data || []);
    }
    if (!raw.length) throw new Error('Fajl ne sadrži redove. Ovde rade JSON i XML izvoz sa Portala.');
    const { kind, rows } = normalize(raw);
    prepare(kind, rows, 'fajl');
    FILE = { kind, rows, meta: {}, label: f.name, fromFile: true };
    F.q = ''; F.sig = 'any'; F.st = ''; SHOW = 100;
    hint.textContent = '';
    renderAnalysis();
    renderDeadlines();
    show('pregled');
  } catch (err) {
    hint.textContent = 'Greška: ' + ((err as Error).message || err);
  }
}
$<HTMLInputElement>('#pl-file').addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  void handleFile(input.files?.[0]);
  input.value = '';
}, opts);
const drop = $('#pl-drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }, opts));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }, opts));
drop.addEventListener('drop', (e) => void handleFile((e as DragEvent).dataTransfer?.files[0]), opts);

$('#pl-dlist').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-ics]');
  if (!b) return;
  const r = UP[Number(b.dataset.ics)];
  saveFile(`rok-${r.id ?? 'nabavka'}.ics`, ics([r]), 'text/calendar');
}, opts);
$('#pl-icsall').addEventListener('click', () => saveFile('rokovi-nabavke.ics', ics(UP), 'text/calendar'), opts);

$('#pl-cards').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-copy]');
  if (b) void copy(b.dataset.copy!);
}, opts);
$<HTMLSelectElement>('#pl-per').value = P.per;
$('#pl-per').addEventListener('change', (e) => { P.per = (e.target as HTMLSelectElement).value; savePrefs(); renderCards(); }, opts);
bindChips('kw');
bindChips('buyers');

$('.pl-docs').innerHTML = DOCS.map((d, i) => `<label class="pl-chk"><input type="checkbox" value="${esc(d)}"${i === 1 || i === 4 ? ' checked' : ''}> ${esc(d)}</label>`).join('');
(['g-me', 'g-adr', 'g-mail', 'g-city'] as const).forEach((id) => {
  const el = $<HTMLInputElement>('#' + id);
  el.value = P.me[id] || '';
  el.addEventListener('input', () => { P.me[id] = el.value; savePrefs(); }, opts);
});
const genForm = $('#pl-gen');
genForm.addEventListener('input', (e) => { if ((e.target as HTMLElement).id !== 'g-out') gen(); }, opts);
genForm.addEventListener('change', (e) => { if ((e.target as HTMLElement).id !== 'g-out') gen(); }, opts);
genForm.addEventListener('submit', (e) => e.preventDefault(), opts);
$('#g-copy').addEventListener('click', () => void copy($<HTMLTextAreaElement>('#g-out').value), opts);
$('#g-dl').addEventListener('click', () => saveFile('dopis.txt', $<HTMLTextAreaElement>('#g-out').value), opts);

$('#pl-gtab tbody').innerHTML = SIGINFO.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');

/* ---------- start ---------- */
async function reloadSource() {
  $('#pl-meta').textContent = 'Učitavam podatke…';
  await loadSource();
  renderSetup();
  renderCards();
  renderAnalysis();
  renderDeadlines();
}

async function start() {
  show(viewName);
  renderChips('kw');
  renderChips('buyers');
  gen();
  CONFIG_ERR = await loadConfig();
  await reloadSource();
}

void start();
