/**
 * Serves the site, then runs axe-core over every tab in both themes.
 * Exits non-zero if anything fails, so it can gate a pull request.
 */
const { chromium } = require("playwright");
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = 8123;
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".csv": "text/csv" };

function serve(root) {
  return http.createServer((request, response) => {
    const relative = decodeURIComponent(request.url.split("?")[0]);
    const file = path.join(root, relative === "/" ? "index.html" : relative);
    if (!file.startsWith(root) || !fs.existsSync(file)) {
      response.writeHead(404).end("not found");
      return;
    }
    response.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(response);
  }).listen(PORT);
}

(async () => {
  const root = path.resolve(__dirname, "..");
  const server = serve(root);
  const axe = fs.readFileSync(require.resolve("axe-core"), "utf8");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });

  const failures = [];
  page.on("pageerror", (error) => failures.push("Page error: " + error.message));

  await page.goto(`http://localhost:${PORT}/index.html`);
  await page.waitForTimeout(400);

  // The page opens on the example numbers; bring in the sample file so the
  // audit also covers the "real data" state.
  await page.setInputFiles("#fileInput", path.join(root, "samples/sample-net-worth.csv"));
  await page.waitForSelector("#reviewDialog[open]");
  await page.waitForTimeout(1400);
  await page.click("#confirmImport");
  await page.waitForTimeout(1900);

  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
    for (const tab of ["tabForecast", "tabData", "tabHow"]) {
      await page.click("#" + tab);
      await page.waitForTimeout(400);
      await page.addScriptTag({ content: axe });
      const report = await page.evaluate(async () => await window.axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }
      }));
      console.log(`${theme}/${tab}: ${report.violations.length} violations`);
      report.violations.forEach((violation) => {
        failures.push(`${theme}/${tab} [${violation.impact}] ${violation.id}: ${violation.help}`);
      });
    }
  }

  await browser.close();
  server.close();

  if (failures.length) {
    console.error("\n" + failures.join("\n"));
    process.exit(1);
  }
  console.log("\nAll clear.");
})();
