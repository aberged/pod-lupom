# Pod lupom: sakupljač i Potok aplikacija

Dva dela u jednom repozitorijumu:

- **`sakupljac/`**: jednom dnevno, preko GitHub Actions, otvara javnu pretragu „Postupci“ na [Portalu javnih nabavki](https://jnportal.ujn.gov.rs/) za svaku teritoriju iz `config.json` i pritisne dugme za JSON izvoz, kao čovek. Rezultat objavljuje na GitHub Pages kao `data/<teritorija>.json`.
- **`potok-app/`**: Potok aplikacija (šablon `potok-vite`) koja te podatke učita kad neko otvori grupu i prikaže signale rizika, rokove, linkove ka Portalu i nacrte dopisa. Ne upisuje vrednosti i ne pokreće procese.

Ovo je privremeno rešenje dok Kancelarija za javne nabavke ne objavi zvanični API ili otvoreni feed.

## Postavljanje

1. Napravi **javni** repozitorijum na GitHub-u (npr. `pod-lupom`) i u njega postavi sadržaj ovog foldera.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
3. **Settings → Secrets and variables → Actions → Variables:**
   - `SAKUPLJAC_KONTAKT`: tvoja e-pošta. Šalje se portalu u zaglavlju `From`, da bi mogli da te kontaktiraju pre nego što blokiraju saobraćaj.
   - `PAGES_URL` (nije obavezno): adresa sajta, ako nije `https://<ime>.github.io/<repo>/`.
4. **Actions → Sakupljač nabavki → Run workflow.** U logu treba da piše `novi-sad: na portalu N postupaka` i `sačuvano N redova (json-izvoz)`. Posle toga je spisak na `https://<ime>.github.io/pod-lupom/data/index.json`.
5. Teritorije se dodaju u `sakupljac/config.json`:
   ```json
   {"slug": "kula", "naziv": "Kula", "oblast": "RS121", "mesta": ["Kula", "Crvenka", "Sivac"]}
   ```
   `mesta` su sedišta naručilaca, a filter na portalu traži „<mesto>, PIB“, pa se poklapa baš sa sedištem. `oblast` je NSTJ kod (RS110 Beograd, RS123 Južnobačka…).

### Potok

Pre build-a upiši adresu svog `data/<teritorija>.json` u `data-izvor` na elementu `<div id="pl">` u `potok-app/index.html`. Podešavanje aplikacije u Potoku čitaju samo članovi grupe, pa gosti bez naloga i nečlanovi javne grupe vide podatke sa te ugrađene adrese.

```sh
cd potok-app
npm install
npm run build      # dist/potok-build.html
```

U Potoku: **Uredi grupu → Opis → Opis je aplikacija (API) → Otpremi ZIP**, izaberi `dist/potok-build.html` i sačuvaj. Ugrađena adresa odmah radi za sve. Urednik može da izabere drugi izvor za članove grupe: otvori grupu, klikne **Promeni izvor podataka**, u polje **Adresa** upiše adresu Pages sajta, klikne **Učitaj teritorije** i izabere teritoriju. Za goste i nečlanove i dalje važi ugrađena adresa, dok se ne promeni u `index.html` i ne otpremi novi build.

Lokalno: `npm run dev`, pa u podešavanju upiši `http://localhost:5173/test/` (lažni podaci iz `public/test/`).

## Kako sakupljač radi i zašto ovako

- Otvara javnu stranicu bez prijave i pritiska dugme za izvoz koje Portal nudi svima. Ne čita skrivene tokene i ne zove interni API mimo stranice. Zakon o javnim nabavkama (čl. 183) svim zainteresovanim licima garantuje besplatan, neograničen i direktan pristup objavljenim oglasima.
- Pravi jedan izvoz po teritoriji dnevno, sa pauzom između teritorija.
- Ako izvoz ne uspe, čita tabelu stranicu po stranicu (50 redova). Ako i to ne uspe, objavljuje juče preuzete podatke označene kao zastarele, pa loš dan na portalu ne briše podatke.
- Ako portal vrati 403 ili 429, odmah staje i ne pokušava ostale teritorije. Ako se to ponavlja, smanji broj teritorija ili javi Kancelariji šta radiš.

## Na šta paziti

- **Prvo pravo pokretanje je pravi test.** Sakupljač je proveren na lažnoj stranici koja oponaša portal, a na pravom portalu su provereni filteri, tabela i dugme za JSON izvoz. Ipak, iz GitHub-ove mreže (serveri u SAD) portal možda reaguje drugačije. Ako odbija pristup, isti workflow može da radi na sopstvenom računaru u Srbiji kao *self-hosted runner* (npr. Raspberry Pi).
- Ako portal promeni izgled stranice ili naziv dugmeta, sakupljač će javiti grešku u logu; potrebno je prilagoditi `exportJson` u `sakupi.mjs`.
- GitHub zna da zakasni sa zakazanim pokretanjem i do sat vremena, a u javnim repozitorijumima isključuje zakazane poslove posle 60 dana bez aktivnosti. Tada ih ponovo uključiš na kartici Actions.
- Podaci nisu zvanični. Pre svakog dopisa ili prijave proveri nabavku na Portalu.
