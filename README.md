# Pod lupom: sakupljač i Potok aplikacija

Dva dela u jednom repozitorijumu:

- **`sakupljac/`**: jednom dnevno, preko GitHub Actions, otvara javne pretrage „Postupci“ i „Registar ugovora“ na [Portalu javnih nabavki](https://jnportal.ujn.gov.rs/) i pritisne dugme za JSON izvoz, kao čovek. Rezultat objavljuje na GitHub Pages kao `data/<teritorija>.json` (postupci) i `data/<teritorija>-ugovori.json` (spisak mesečnih fajlova ugovora `data/<teritorija>-ugovori-GGGG-MM.json`).
- **`potok-app/`**: Potok aplikacija (šablon `potok-vite`) koja te podatke učita kad neko otvori grupu i prikaže signale rizika, rokove, linkove ka Portalu i nacrte dopisa. Ne upisuje vrednosti i ne pokreće procese.

Ovo je privremeno rešenje dok Kancelarija za javne nabavke ne objavi zvanični API ili otvoreni feed.

## Postavljanje

1. Napravi **javni** repozitorijum na GitHub-u (npr. `pod-lupom`) i u njega postavi sadržaj ovog foldera.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
3. **Settings → Secrets and variables → Actions:**
   - **Secrets** → `SAKUPLJAC_KONTAKT`: tvoja e-pošta. Šalje se portalu u zaglavlju `From`, da bi mogli da te kontaktiraju pre nego što blokiraju saobraćaj. Mora da bude secret, a ne variable: logovi javnog repozitorijuma su javni, a variable se u njima ne skrivaju.
   - **Variables** → `PAGES_URL` (nije obavezno): adresa sajta, ako nije `https://<ime>.github.io/<repo>/`.
4. **Actions → Sakupljač nabavki → Run workflow.** U logu treba da piše `novi-sad: sačuvano N postupaka (json-izvoz)` i `novi-sad: sačuvano N ugovora u M meseci`. Prvo pokretanje preuzima ugovore za poslednja tri meseca, a svako sledeće dodaje po dva meseca istorije unazad, dok ne stigne do 12. Posle toga je spisak na `https://<ime>.github.io/pod-lupom/data/index.json`.
5. Teritorije se dodaju u `sakupljac/config.json`:
   ```json
   {"slug": "kula", "naziv": "Kula", "oblast": "RS121", "mesta": ["Kula", "Crvenka", "Sivac"]}
   ```
   `mesta` su sedišta naručilaca. Za postupke filter na portalu traži „<mesto>, PIB“, pa se poklapa baš sa sedištem. Za ugovore se mesta porede sa sedištem iz spiska naručilaca, bez obzira na pismo i velika slova. `oblast` je NSTJ kod (RS110 Beograd, RS123 Južnobačka…) i samo se upisuje u podatke.

   Ostala podešavanja u `config.json`:
   - `meseci` (12): koliko kalendarskih meseci unazad, zajedno sa tekućim. Postupci se računaju po datumu objave, a ugovori po mesecu kad su objavljeni ili poslednji put izmenjeni u Registru. U aplikaciji se bira koliko od tih meseci se prikazuje (podrazumevano 3).
   - `pauzaIzmeduZahtevaSekundi` (60): pauza između dva učitavanja stranice Portala.
   - `ugovori` (`true`): `false` isključuje ugovore.
   - `popunjavanjaPoPokretanju` (2): koliko mesečnih prozora istorije ugovora se preuzima u jednom pokretanju, za sve teritorije zajedno. Jedan prozor je jedan izvoz na 80 naručilaca.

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
- **Postupci:** jedan izvoz po teritoriji dnevno. Ako izvoz ne uspe, čita tabelu stranicu po stranicu (50 redova).
- **Ugovori:** jedan izvoz Registra ugovora za celu zemlju dnevno, za sve teritorije zajedno: ono što je objavljeno ili izmenjeno od prethodnog preuzimanja, uz dan preklapanja (oko 5.000 ugovora, nekoliko MB). Sakupljač ih razvrsta po sedištu naručioca i spoji sa prethodnim podacima.
  - Teritorija koja još nema istoriju, ili joj je pauza duža od 7 dana, prvo dobije poslednja tri meseca. Posle toga se istorija svakog dana produžava unazad po mesec, izvozima po 80 naručilaca, dok ne pokrije `meseci`.
  - Ugovori se objavljuju po mesecima, u sažetom obliku: kolone umesto ponovljenih imena polja, a svaki naručilac i dobavljač samo jednom. Izmenjen ugovor prelazi u mesec izmene.
  - Aplikacija preuzima samo mesece koje gledalac izabere.
- **Šifarnici:** spisak naručilaca sa sedištem i pravni osnovi izuzeća preuzimaju se jednom nedeljno i čuvaju u `data/sifarnici.json`.
- Portal odgovara sa 429 već posle nekoliko učitavanja za par minuta, pa između svaka dva učitavanja čeka `pauzaIzmeduZahtevaSekundi`. Ako portal vrati 403 ili 429, sakupljač odmah staje i ne pokušava ostalo. Ako se to ponavlja, povećaj pauzu, smanji broj teritorija ili javi Kancelariji šta radiš.
- Ako preuzimanje ne uspe, objavljuje ranije preuzete podatke označene kao zastarele, pa loš dan na portalu ne briše podatke.

## Na šta paziti

- **Prvo pravo pokretanje je pravi test.** Sakupljač je proveren na lažnoj stranici koja oponaša portal, a na pravom portalu su provereni filteri, tabela i dugme za JSON izvoz. Ipak, iz GitHub-ove mreže (serveri u SAD) portal možda reaguje drugačije. Ako odbija pristup, isti workflow može da radi na sopstvenom računaru u Srbiji kao *self-hosted runner* (npr. Raspberry Pi).
- Ako portal promeni izgled stranice ili naziv dugmeta, sakupljač će javiti grešku u logu; potrebno je prilagoditi `exportJson` u `sakupi.mjs`.
- Workflow ima ograničenje od 40 minuta. Sa pauzom od 60 s to je dovoljno za oko 25 teritorija; za više povećaj `timeout-minutes` u `.github/workflows/sakupljac.yml`.
- Veliki grad ima oko 60 hiljada ugovora za 12 meseci: na Pages-u oko 15 MB, a jedan mesec je preko mreže 300–500 KB. Aplikacija učitava ugovore tek kad ih neko otvori, i to samo izabrane mesece. GitHub Pages dozvoljava sajt do 1 GB, što je dovoljno za pedesetak takvih teritorija.
- Ako sakupljač ne može da pročita prethodne podatke sa Pages-a (a nije reč o fajlu koji ne postoji), staje sa greškom pre objavljivanja. Tako ostaje objavljeno ono što je bilo, umesto da nestanu meseci koje nije uspeo da pročita.
- GitHub zna da zakasni sa zakazanim pokretanjem i do sat vremena, a u javnim repozitorijumima isključuje zakazane poslove posle 60 dana bez aktivnosti. Tada ih ponovo uključiš na kartici Actions.
- Podaci nisu zvanični. Pre svakog dopisa ili prijave proveri nabavku na Portalu.
