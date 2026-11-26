# AGENTS.md

Uputstvo za AI agente koji rade u ovom repou. Detalji API-ja, limiti i dev mock su u [README.md](README.md).

## Šta je ovo

Šablon za potok aplikaciju: Vite, TypeScript i Tailwind. `npm run build` pravi jedan fajl, `dist/potok-build.html`, koji se otprema u opis potok grupe (Uredi grupu, Opis, **Otpremi ZIP**). potok ga pokreće u sandboxed iframe-u, bez `allow-same-origin`.

## Komande

```sh
npm install
npm run dev      # lokalno, uz dev mock API-ja (src/potok-dev.ts)
npm run build    # tsc + vite build → dist/potok-build.html
```

Nema testova ni lintera. `npm run build` je jedina automatska provera: `tsc` hvata greške u tipovima i nekorišćene promenljive.

## Šta se menja

- `index.html`: u build ulazi samo sadržaj `<body>`.
- `src/main.ts`: kod aplikacije.
- `src/style.css`: ulaz za Tailwind.

`src/potok.ts`, `src/potok-dev.ts` i `vite.config.ts` prate API potok-ide-a i wrapper. Ne menjaj ih, osim ako zadatak to izričito traži.

Ovaj šablon je nacrtan na strani pomoći `/pomoc/arhitektura-aplikacije` u potok-ide-u (prvi dijagram u `page_html/help_app_architecture.html.heex`): fajlovi iz spiska gore, `potokBuildPlugin`, `npm run build` i izlaz `dist/potok-build.html`. Kad se nešto od toga promeni, promeni i taj dijagram: nijedan test u potok-ide-u to ne vidi.

Iz ovog repoa je napisan i priručnik za programere potok aplikacija (https://potok-prirucnik.pages.dev, zaseban repo `potok-prirucnik`, pored ovog). Njegove oznake izvora vode na linije `src/potok.ts`, `README.md`, `AGENTS.md` i ostalih fajlova na jednom commit-u. Kad se promeni API ili pravila, tamo pomeri zakucan commit i pokreni `node alati/napravi-indeks.js` i `node alati/proveri-primere.js`: prvi javlja nove metode i kodove grešaka koji nisu opisani, a drugi primere koji više ne prolaze `tsc` (koraci su u `ODRZAVANJE.md` tog repoa).

## Pravila

Kršenje ovih pravila obično prolazi `npm run dev`, pa i `npm run build`, a aplikacija pukne tek u potok-u.

- **Bez top-level `await`.** Wrapper ubacuje bundle u običnu funkciju. Jedini izuzetak je `if (import.meta.env.DEV)` blok na vrhu `src/main.ts`, jer ga build izbacuje.
- **Ceo JS u jednom fajlu.** Bez dinamičkog `import()` i bez chunk-ova.
- **Slike i fontovi inline** (data URL ili SVG u HTML-u) ili sa apsolutnog URL-a. `public/` i `dist/assets` se ne objavljuju.
- **`potok` se ne uvozi.** U build-u ga daje wrapper kao lokalnu promenljivu, a u dev-u ga postavlja mock. Iz `src/potok.ts` se uvoze samo tipovi (`import type`).
- **`potok` i `window.potok` su dva API-ja.** `potok` je legacy (`insertGroupValue`, `getGroupDataValues`...), a `window.potok` noviji SDK (`insertValue`, `listValues`...). U dev mock-u su isti objekat, a u potok-u nisu, pa ne zovi metodu jednog API-ja na drugom.
- **Listener-i dobijaju `potok.eventListenerOptions`** (`{signal}`), da se uklone kad se aplikacija ponovo učita.
- **`data` je uvek JSON objekat.** Niz, broj ili tekst server odbija sa `invalid_value`.
- **Vrednosti se uglavnom samo dodaju.** Legacy `potok` nema izmenu ni brisanje, pa stanje računaj iz svih vrednosti. U `window.potok` autor menja svoju vrednost (`updateValue`) samo kad pravilo kolekcije ima `edit_own`, a brišu samo urednici.
- **`updateGroupDescription` menja i ponovo pokreće samu aplikaciju.** Ne koristi ga za čuvanje stanja.
- **daisyUI klase** (`btn`, `table`...) rade u potok-u, ali u dev-u nisu stilizovane.

## Konvencije

- Komentari u kodu na engleskom, tekst u UI-ju na srpskom.
- Oblik podataka zadaj generikom: `potok.getGroupDataValues<Item>()`, `PotokValue<Item>`.
- Pozivi koji vraćaju `ok` mogu da ne uspeju: proveri `if (!reply.ok)` pre korišćenja odgovora.

## Provera

1. `npm run build` prolazi.
2. `dist/potok-build.html` nema `import(`, `<link` ni `<script src`, jer CSS i JS moraju biti inline.
3. Ako se menja ponašanje aplikacije, proveri ga u `npm run dev`.

## Aplikacija

Pod lupom: građanski pregled javnih nabavki. Čita JSON koji sakupljač (`../sakupljac`) objavljuje na GitHub Pages, postupke i ugovore iz Registra ugovora, i prikazuje signale rizika, rokove, linkove ka Portalu javnih nabavki i nacrte dopisa.

- Izvor podataka je u konfiguraciji aplikacije: `config.data.podLupom = {url}`, adresa jednog `data/<slug>.json`. Postavlja ga urednik (`saveConfig`). `getConfig` radi samo za članove grupe: gost i nečlan dobijaju `not_a_member`, pa za njih važi adresa iz `data-izvor` na `#pl` u `index.html`. Ona važi i za članove dok konfiguracija nema adresu.
- Aplikacija ne upisuje vrednosti i ne pokreće procese.
- Praćeni naručioci, filter „Samo naručioci koje pratim“ (`onlyFollowed`) i podaci za dopise stoje u `localStorage` (`podlupom.potok.v1`), samo za tog gledaoca. Filter se vidi tek kad se prati bar jedan naručilac. Redovi sakupljača su već teritorija, pa teritoriju dodatno sužava samo uvezen fajl („Samo teritorija i naručioci koje pratim“).
- Uvoz fajla izvezenog sa Portala vidi samo urednik aplikacije (`manage` iz `getConfig`).
- Pregled ima prekidač Postupci / Ugovori (`KIND`). Ugovori se učitavaju tek kad ih neko otvori, preko indeksa koji postupci navode u `meta.ugovori` (putanja relativna prema fajlu postupaka). Prekidač se ne vidi ako `meta.ugovori` nema ili je uvezen fajl.
- Filter „Period“ (`#fper`, `P.meseci`, podrazumevano 3, najviše 12) važi za oba prikaza, a ne za Rokove.
  - Postupci se učitavaju celi, a `filtered()` ih seče po datumu objave.
  - Kod ugovora se preuzimaju samo mesečni fajlovi za izabrane mesece. Kešira ih `MONTH_CACHE`, a ponovni `prepare` računa signale nad izabranim skupom.
  - Ponuđeni meseci kreću od `meta.od`.
- Pretraga i filteri na Pregledu važe za sve iz istih redova (`filtered`): zbirne vrednosti, dva spiska „Najveći…“ i tabelu. Postupci i ugovori imaju odvojene filtere (`FP`, `FC`; `F` je trenutni), a kartica „Rokovi“ uvek koristi postupke i `FP`.
- Polje „CPV“ (`#fcpv`, `F.cpv`) filtrira po prefiksu šifre kad počinje ciframa, a inače po tekstu u nazivu CPV-a. Pun kod gubi nule sa kraja (`45200000` je grupa `452`, `cpvPrefix`). Izabran predlog upisuje šifru i naziv („45 – Građevinski radovi“), pa se šifra čita iz početka polja.
  - Predlozi broje redove koji prolaze ostale filtere (`cpvIndex`, kešira se dok se oni i podaci ne promene). Prazno polje nudi odeljke, cifre nude nivoe ispod prefiksa i najčešće pune kodove, a slova kodove i odeljke po nazivu.
  - Nazivi odeljaka su u `CPV_DIV`, a ostali nazivi dolaze iz redova. Za nivo bez sopstvenog koda u podacima prikazuje se najčešći kod ispod njega kao primer.
  - Dugme „Svi sa ovim CPV“ u detaljima reda upisuje prvih 5 cifara, isti ključ kao signali „Ponavljanje“ i „Deljenje kroz izuzeća“.
- Fajl postupaka: `{meta: {slug, naziv, oblast, mesta[], od, preuzeto, url, ukupnoNaPortalu, zastarelo, greska, ugovori}, rows: [polja tabele „Postupci“ sa Portala]}`.
- Indeks ugovora (`<slug>-ugovori.json`): `{meta: {slug, naziv, oblast, mesta[], od, preuzeto, sinhronizovano, popunjeno, narucilaca, count, zastarelo, greska, meseci: [{mesec: "GGGG-MM", file, count}]}}`, bez redova.
- Mesečni fajl ugovora (`<slug>-ugovori-GGGG-MM.json`) ima ugovore čiji je `LastPublishedAt` u tom mesecu, u sažetom obliku: `{meta: {slug, mesec, count, osnovi: {id: tekst}}, cols: [polja], rows: [[vrednosti po cols]], narucioci: {ContractCAId: [CAName, CAIdentificationNumber]}, dobavljaci: {PIB: ContractorName}}`. `unpack` ga vraća u redove sa poljima Registra (par funkciji `pack` u `../sakupljac/sakupi.mjs`).
- Raniji sakupljač je pisao jedan fajl `{meta, rows}`. Aplikacija ga i dalje čita, ali tada nema izbora meseci za ugovore. U Registru je `Id` ugovor, a postupak je `TenderId` (0 kod izuzeća); izuzeće ima `ExemptionLegalBaseId`. Pragovi za izuzeća ispod praga su u `BELOW`, po id-u pravnog osnova sa Portala (142 = čl. 27 tač. 1, 162 = čl. 27 tač. 3).
- U dev-u `public/test/data/` služi kao lažni izvor: u podešavanju upiši `http://localhost:5173/test/`. Mesečni fajlovi `novi-sad-ugovori-2026-08` … `-11` imaju po jedan izmišljen primer za svaki signal ugovora. Indeks ima `popunjeno: false`, da se vidi baner.
