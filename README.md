# Net worth forecasting tool

Bring in a history of your net worth and watch five forecasting models run against it side by side, each with a plain English explanation of what it assumes and where it falls apart.

**[Try it here](https://YOUR-USERNAME.github.io/net-worth-forecast/)**

The page opens with a made up ten year history so you can see exactly what you are getting before handing over anything of your own. Everything runs in your browser. Your numbers are never uploaded, and there is no account, no server and no analytics.

---

## Why this exists

Most net worth projections show you one line. One line is a poor answer to a question with five defensible answers, and the spread between those answers tells you more than any single number inside it.

Run all five and they split into two camps. The models that treat your balance as a balance tend to cluster. The models that extrapolate your growth *rate* land far higher, because a fixed dollar contribution is a shrinking percentage of a growing balance. Seeing that gap, and understanding why it opens up, is the entire point.

---

## What it does

- **Starts with something on screen.** Example numbers load immediately so nothing is a blank page. A banner says clearly that they are invented, and one button swaps in your own.
- **Three ways in.** Drop a spreadsheet anywhere on the page, choose a file, or copy two columns out of Google Sheets and paste them. Pasting works anywhere on the page, no dialog needed.
- **Typing works too.** The paste box does not need columns or a delimiter. Lines like `October 2025  $100k` are read straight off, and the month name does not have to be spelled correctly. `Decemer`, `Januray` and `Feberuary` all land in the right month. A running count under the box tells you how many months it can already see, and if it cannot read a line it names that line rather than shrugging.
- **Reads real spreadsheets.** `.xlsx`, `.xlsm`, `.csv` and `.tsv`. It finds your header row even when it is not row one, works out which column holds the month and which holds the money, and copes with `$1,234.56`, `(1,234.56)`, `August 2013`, `Aug-13`, `2013-08`, `8/1/2018` and Excel's own internal date format.
- **Asks before it guesses wrong.** Ambiguous dates, duplicate months, gaps, rows it could not read, several sheets to choose from: each becomes a question with a one click answer, shown beside a preview of what it read, before anything is charted.
- **Five models, five explanations.** Linear trend, savings build up, Monte Carlo, trailing CAGR, log linear trend. Each card says what the model assumes and whether you should believe it.
- **Scenarios.** Keep saving the same, ramp your saving up by a set amount each month, or downshift to a lower figure from a month you pick.
- **Pick your horizon.** Forecast one, two, three, five, seven or ten years out. Everything on the page refits, including the odds targets.
- **Odds you set.** The two probability tiles take any amount you type, and default to targets read off your own simulated distribution so they always land near "likely" and "a stretch" rather than at round numbers that happen to mean nothing for your balance.
- **An editable data tab.** Change any figure and everything recalculates. Undo is one click.
- **Yours to keep.** Download your cleaned history as a spreadsheet, or download a single file copy of the whole tool with your numbers already inside it.

---

## Running it locally

No build step and no package manager.

```bash
git clone https://github.com/YOUR-USERNAME/net-worth-forecast.git
cd net-worth-forecast
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

Opening `index.html` straight off disk mostly works, but the offline copy download needs the page served over HTTP, so the local server is worth the extra ten seconds.

---

## How the project is put together

```
index.html            markup and the copy that rarely changes
assets/
  styles.css          design tokens, then layout, then components
  demo.js             the invented history the page opens with
  workbook.js         file bytes or pasted text to a grid of cells
  ingest.js           grid to clean monthly rows, plus everything worth asking about
  models.js           the five forecasts, all pure functions
  chart.js            SVG rendering
  views.js            cards, tables and the explanatory copy
  store.js            state, local storage, undo
  app.js              wiring
vendor/fflate.min.js  zip decoding, needed to open .xlsx
samples/              an example file you can feed back in
scripts/audit.js      the accessibility check that CI runs
```

Each file has one job. `models.js` never touches the DOM, `views.js` never does arithmetic, and `ingest.js` never assumes what the numbers mean. Scripts load in dependency order and hang off a single `NWF` namespace, which keeps everything working from a `file://` URL where ES modules would not.

### Adding a sixth model

1. Return a 60 element array from `models.js` under a new key in `series`.
2. Add an entry to `SERIES` in `chart.js` with a color token and a dash pattern.
3. Add a title, a tag and two sentences of copy in `views.js`.

The chart, legend, tooltip, table and card list all iterate `SERIES`, so nothing else needs touching.

---

## Reading .xlsx without a library

An `.xlsx` file is a zip of XML. `workbook.js` unzips it with fflate and reads four parts directly: the workbook index for sheet names, the relationship file for sheet paths, the shared string table, and the style table so it can tell a real date from a number that merely looks like one.

This is deliberate. The obvious library for the job is stuck on a version carrying a known prototype pollution advisory, and a tool that parses files handed to it by strangers is the wrong place to ship that. Writing the reader directly costs about two hundred lines, drops the dependency from 880KB to 32KB, and means nothing in the parse path does anything but read cell values.

Amounts get the same treatment. `$1,024,515.20`, `(12,500)`, `1.234.567,89`, `$210,500` and `$1.2m` all parse correctly, which needs more care than it sounds: whichever of the comma and the dot appears last is the decimal point, and a lone comma followed by three digits is a thousands separator rather than a decimal comma. Get that rule wrong and `$210,500` quietly becomes two hundred and ten dollars.

The trade off is that the old binary `.xls` format is not supported. Those files are detected and the person is told to save as `.xlsx` or `.csv`, which takes about five seconds.

---

## Design notes

**Color is never the only signal.** Each of the five forecasts carries its own dash pattern, a label at the end of its line, and a row in the table view. The palette clears the color vision deficiency separation threshold for protanopia, deuteranopia and tritanopia in both light and dark themes.

**Zero WCAG 2.1 and 2.2 AA violations**, measured with axe-core across all three tabs in both themes rather than assumed. The chart is reachable by keyboard and arrow keys walk it month by month with a screen reader readout. `scripts/audit.js` runs the same check, and CI fails the build on any violation.

**Money reads in the right unit.** Someone with eighty thousand dollars sees `$80k`, not `$0.08M`. Axis labels, headline figures and milestone targets all pick their unit from the number rather than the other way round.

**The page opens in light mode** regardless of the operating system setting, because a forecast someone is reading for the first time should look the way most people expect. Dark and Auto are one click away in the header.

**Two guardrails on the growth rate models.** When the starting balance in the window is tiny, CAGR produces a number nothing could sustain, so the tool says so rather than quietly charting it. And when one forecast's endpoint dwarfs the others, it is clipped to the top of the plot with its true value on an arrow, so the remaining four stay readable.

---

## Deploying your own copy

Fork it, then under **Settings → Pages** set the source to **GitHub Actions**. The workflow in `.github/workflows/deploy.yml` publishes on every push to `main`. There is nothing to build.

Update the live link at the top of this file to your own once it is up.

---

## Privacy

No numbers are ever transmitted. There is no server to receive them, no account, no analytics and no third party requests at runtime. Everything is calculated in the browser, and since the whole thing is open source you can verify that yourself rather than taking it on trust: `assets/store.js` is the only file that writes anything anywhere, and it writes to this browser's local storage and nowhere else.

Your spreadsheet is read in the browser and never leaves your device. If you tick the box on the Your data tab, a copy is kept in that browser's local storage on that device only, so your numbers are still there when you come back. Clearing your data removes it and drops the page back to the example numbers. On a shared computer, untick the box.

The site is entirely static, so it could not collect anything even if it wanted to.

---

## License

MIT. See [LICENSE](LICENSE).
