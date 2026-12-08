import { expect, test, type Page } from "@playwright/test";

const PHNOM_PENH = "#14/11.5700/104.9200";

async function openMap(page: Page, hash = PHNOM_PENH) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`/${hash}`);
  await expect(page.locator("body")).toHaveAttribute("data-map-ready", "true");
  return errors;
}

/** Click the map at a fraction of the map element's size. */
async function clickMap(page: Page, fx: number, fy: number) {
  const box = (await page.locator("#map").boundingBox())!;
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
}

test("loads the Cambodia map with tiles, glyphs and sprites, without errors", async ({ page }) => {
  const tiles: number[] = [];
  page.on("response", (r) => {
    if (/\/tiles\/cambodia\/\d+\/\d+\/\d+/.test(r.url())) tiles.push(r.status());
  });
  const errors = await openMap(page);
  expect(tiles.length).toBeGreaterThan(0);
  expect(tiles.every((s) => s === 200 || s === 204)).toBe(true);
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expect(page.locator(".maplibregl-ctrl-attrib")).toContainText("OpenStreetMap");
  expect(errors).toEqual([]);
});

test("searches all of Cambodia through the API, in English and Khmer", async ({ page, isMobile }) => {
  await openMap(page, "#13/11.5700/104.9200");
  if (isMobile) await page.locator("#search-input").scrollIntoViewIfNeeded();
  await expect(page.locator("#search-hint")).toContainText("all of Cambodia");
  // Far outside the visible map, and an unfinished word.
  await page.fill("#search-input", "Battamb");
  await expect(page.locator("#search-results li").first()).toContainText("Battambang");
  // Part of a Khmer name (no word spaces in Khmer).
  await page.fill("#search-input", "ផ្សារធំថ្មី");
  await expect(page.locator("#search-results li").first()).toContainText("Central Market");
  await page.locator("#search-results li").first().click();
  await expect(page.locator(".pin-pickup")).toHaveCount(1);
  await expect(page.locator("#stops li").first()).toContainText("Central Market");
});

test("builds a trip: pickup, two deliveries, distance and ETA, remove a stop", async ({ page, isMobile }) => {
  await openMap(page);
  // On phones the bottom sheet covers the lower map; click in the upper half.
  const y = isMobile ? [0.15, 0.25, 0.35] : [0.3, 0.5, 0.7];
  await clickMap(page, 0.3, y[0]); // pickup (default mode)
  await expect(page.locator(".pin-pickup")).toHaveCount(1);
  await expect(page.locator('[data-mode="delivery"]')).toHaveAttribute("aria-checked", "true");
  await clickMap(page, 0.6, y[1]);
  await clickMap(page, 0.45, y[2]);
  await expect(page.locator(".pin-delivery")).toHaveCount(2);
  await expect(page.locator("#stops li")).toHaveCount(3);
  await expect(page.locator("#summary")).toBeVisible();
  await expect(page.locator("#total-distance")).toHaveText(/\d+(\.\d+)? (m|km)/);
  await expect(page.locator("#total-duration")).toHaveText(/\d+ min/);
  // A road route (many points), not straight lines; no "approximate" note.
  await expect(page.locator("#route-note")).toBeHidden();
  await expect.poll(async () => Number(await page.locator("#map").getAttribute("data-route-points"))).toBeGreaterThan(10);
  // Pin badges are upright text, not rotated with the teardrop.
  const labelTransform = await page.locator(".pin-pickup .pin-label").evaluate((el) => getComputedStyle(el).transform);
  const pinTransform = await page.locator(".pin-pickup").evaluate((el) => getComputedStyle(el).transform);
  expect(pinTransform).toMatch(/^matrix\(0\.707\d*, -0\.707/); // rotate(-45deg)
  expect(labelTransform).toMatch(/^matrix\(0\.707\d*, 0\.707/); // rotate(45deg): cancels it

  // Optimise the delivery order (pickup → each delivery as a shipment).
  await expect(page.locator("#optimize-button")).toBeVisible();
  const optimized = page.waitForResponse((r) => r.url().includes("/api/v1/routing/optimize"));
  await page.click("#optimize-button");
  expect((await optimized).status()).toBe(200);
  await expect(page.locator(".pin-delivery")).toHaveCount(2);
  await expect(page.locator("#route-note")).toBeHidden();

  await page.locator("#stops li").nth(1).locator(".remove").click();
  await expect(page.locator(".pin-delivery")).toHaveCount(1);
  await expect(page.locator("#stops .badge-delivery")).toHaveText("1");
  await expect(page.locator("#optimize-button")).toBeHidden(); // needs two deliveries
});

test("switches label language and style", async ({ page }) => {
  await openMap(page);
  const styleReq = page.waitForRequest(/\/styles\/osm-bright-km\.json/);
  await page.click('[data-lang="km"]');
  await styleReq;
  const positron = page.waitForRequest(/\/styles\/positron-km\.json/);
  await page.selectOption("#style-select", "positron");
  await positron;
});

test("phone layout: bottom sheet that can be collapsed", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone only");
  await openMap(page);
  const panel = page.locator(".panel");
  const viewport = page.viewportSize()!;
  const box = (await panel.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(viewport.height - 2); // anchored to the bottom
  expect(box.height).toBeLessThanOrEqual(viewport.height * 0.56);
  // Map controls (scale, attribution) sit above the sheet, not under it.
  const attribution = (await page.locator(".maplibregl-ctrl-attrib").boundingBox())!;
  expect(attribution.y + attribution.height).toBeLessThanOrEqual(box.y + 1);
  await page.click(".panel-toggle");
  await expect(page.locator("#panel-body")).toBeHidden();
  await page.screenshot({ path: "test-results/mobile-collapsed.png" });
});

test("Khmer diagnostic page renders", async ({ page }) => {
  await page.goto("/khmer-labels.html");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  await expect(page.locator("#reference li")).toHaveCount(10);
});
