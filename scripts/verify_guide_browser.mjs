import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

// Run against a preview of the built site so Pagefind is available.
const origin = process.env.BETTERPASIG_PREVIEW_URL ?? "http://localhost:4321";
const output = process.env.BETTERPASIG_AUDIT_DIR;
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH });
const taskIds = [
  "senior-citizen-id",
  "aics",
  "certified-copy-civil-document",
  "scholarship-new",
];
const pageFamilies = [
  "/",
  "/serbisyo/",
  "/serbisyo/certified-copy-civil-document/",
  "/tulong/",
  "/barangay/kapitolyo/",
  "/pasyalan/",
  "/buhay/nag-aaral/",
  "/ngayong-linggo/",
  "/ngayong-linggo/arkibo/",
  "/emergency/",
  "/opisyal/",
  "/pondo/",
  "/tungkol/",
  "/larawan/",
];

async function assertClock(page, time, date) {
  const clock = page.locator("[data-ph-clock]");
  assert.equal((await clock.locator("[data-clock-time]").innerText()).replace(/\s+/g, " "), time);
  assert.equal(await clock.locator("[data-clock-date]").innerText(), date);
}

async function assertFits(page, label) {
  const overflow = await page.evaluate(() => {
    document.body.style.overflowX = "visible";
    const tooWide = document.documentElement.scrollWidth > document.documentElement.clientWidth;
    document.body.style.removeProperty("overflow-x");
    return tooWide;
  });
  assert.equal(overflow, false, label);
}

async function assertLightMode(page) {
  const scheme = await page.locator("html").evaluate((root) => getComputedStyle(root).colorScheme);
  assert.deepEqual(scheme.split(/\s+/).sort(), ["light", "only"]);
  assert.equal(await page.locator("html[data-theme], .bp-theme").count(), 0);
}

async function assertHotlines(page) {
  assert.deepEqual(
    await page.locator(".bp-urgent a[href^='tel:']").evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
    ["tel:0286430000", "tel:911"],
  );
  const directory = page.locator(".bp-urgent__all");
  assert.ok((await directory.getAttribute("href")).endsWith("/emergency/#hotlines"));
}

try {
  const layout = await browser.newPage({ viewport: { width: 320, height: 844 } });
  // Existing visitors may have a dark theme preference stored by previous releases.
  await layout.addInitScript(() => localStorage.setItem("bp-theme", "dark"));
  const runtimeErrors = [];
  layout.on("pageerror", (error) => runtimeErrors.push(error.message));

  for (const locale of ["", "/fil"]) {
    for (const colorScheme of ["light", "dark"]) {
      await layout.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      for (const width of [320, 390, 768, 1024, 1440]) {
        await layout.setViewportSize({ width, height: 900 });
        const routes = width === 320 || width === 1440 ? pageFamilies : pageFamilies.slice(0, 5);
        for (const route of routes) {
          const path = locale + route;
          const response = await layout.goto(origin + path, { waitUntil: "domcontentloaded" });
          assert.ok(response.ok(), path);
          await assertFits(layout, `${colorScheme} at ${width}px: ${path}`);
          await assertHotlines(layout);
          await assertLightMode(layout);
          if (route === "/" && colorScheme === "light" && width >= 768) {
            const heights = await layout.locator(".bp-ben__card").evaluateAll(async (cards) => {
              await document.fonts.ready;
              return cards.map((card) => card.getBoundingClientRect().height);
            });
            assert.ok(heights.length > 1 && Math.max(...heights) - Math.min(...heights) <= 1,
              `Benefit card heights at ${width}px on ${path}: ${heights.join(", ")}`);
          }
        }
      }
    }

    await layout.setViewportSize({ width: 390, height: 844 });
    await layout.emulateMedia({ colorScheme: "light" });
    await layout.goto(origin + locale + "/");
    assert.deepEqual(
      await layout.locator(".bp-quick li a").evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
      taskIds.map((id) => `${locale}/serbisyo/${id}/`),
    );
    const hasEnglish = locale === "";
    // On a phone, residents can search or open a common service before the map.
    const heroSearch = await layout.locator(".home-hero #q").boundingBox();
    const firstService = await layout.locator(".bp-quick li a").first().boundingBox();
    const heroMap = await layout.locator("#mapa [data-map3d]").boundingBox();
    assert.ok(heroSearch && firstService && heroMap && heroSearch.y + heroSearch.height <= firstService.y && firstService.y + firstService.height <= heroMap.y,
      "mobile search and shortcuts come before the map");
    assert.ok(firstService.height >= 48, "popular services have a touch-sized target");
    // every barangay on the map is a link to its page; the map follows the page language
    assert.equal(await layout.locator("#mapa [data-map3d] a[data-id]").count(), 30);
    assert.equal(await layout.locator("#mapa").getAttribute("lang"), null);
    assert.equal(await layout.locator(".home-hero__map-title").innerText(), hasEnglish ? "Find your barangay" : "Hanapin ang barangay mo");
    await layout.getByRole("navigation", { name: hasEnglish ? "Main menu" : "Pangunahing menu" })
      .getByRole("link", { name: hasEnglish ? "Places" : "Pasyalan" }).click();
    await layout.waitForURL(`**${locale}/pasyalan/`);
    const park = layout.locator("#pasyalan-maybunga-rainforest-park").locator("..");
    assert.match(await park.innerText(), hasEnglish ? /7:00 AM/ : /7:00 n\.u\./);
    await layout.goto(origin + locale + "/");

    const details = layout.locator(".bp-header__more");
    const summary = details.locator("summary");
    await summary.focus();
    await summary.press("Enter");
    assert.equal(await details.evaluate((element) => element.open), true);
    await summary.press("Escape");
    assert.equal(await details.evaluate((element) => element.open), false);

    await layout.goto(origin + locale + "/barangay/");
    await assertFits(layout, `mobile barangay finder: ${locale || "English"}`);
    const map = layout.locator("[data-map3d]");
    const district = map.locator("button[data-district='2']");
    const all = map.locator("button[data-district='']");
    const rows = layout.locator("[data-list] li");
    const visibleRows = rows.filter({ visible: true });
    assert.equal(await map.locator("button[data-view='3d']").isVisible(), false);
    assert.equal(await visibleRows.count(), 30);
    await map.locator("a[data-id='maybunga']").press("Enter");
    assert.equal(await layout.locator("[data-panel] h2").innerText(), "Maybunga");
    assert.equal(await all.getAttribute("aria-pressed"), "true");
    assert.equal(await visibleRows.count(), 30);
    assert.equal(await map.locator("a[aria-pressed]").count(), 0);
    await district.click();
    assert.equal(await district.getAttribute("aria-pressed"), "true");
    const inDistrict = await rows.and(layout.locator("[data-district='2']")).count();
    assert.ok(inDistrict > 0 && inDistrict < 30);
    assert.equal(await visibleRows.count(), inDistrict);
    await map.locator("a[data-district='2']").first().press("Enter");
    assert.equal(await district.getAttribute("aria-pressed"), "true");
    assert.equal(await visibleRows.count(), inDistrict);
    await all.click();
    await layout.locator(".bp-bi__jump").press("Enter");
    await layout.waitForURL("**/#az-h");
    const barangayQuery = layout.locator("[data-q]");
    const barangayStatus = layout.locator("[data-list-status][role='status']");
    await barangayQuery.fill("Kapitolyo");
    assert.equal(await visibleRows.count(), 1);
    assert.equal(await barangayStatus.innerText(), hasEnglish ? "1 match" : "1 resulta");
    await barangayQuery.fill("zzqqxnoresult");
    assert.equal(await visibleRows.count(), 0);
    assert.equal(await barangayStatus.innerText(), hasEnglish ? "No barangay matches." : "Walang tugmang barangay.");
    await barangayQuery.clear();
    assert.equal(await visibleRows.count(), 30);

    await layout.goto(origin + locale + "/barangay/maybunga/");
    // barangay pages and the officials' barangay section follow the page language (no Filipino pin)
    assert.equal(await layout.locator("main").getAttribute("lang"), null);
    assert.doesNotMatch(await layout.locator("main").innerText(), /Punong [Bb]arangay/);
    assert.doesNotMatch(await layout.locator("main").innerText(), /Directory source|Published numbers/);
    await layout.locator("[data-map3d] a[data-id='kapitolyo']").press("Enter");
    await layout.waitForURL(`**${locale}/barangay/kapitolyo/`);
    await layout.goto(origin + locale + "/opisyal/#opisyal-barangay");
    assert.equal(await layout.locator("#opisyal-barangay").getAttribute("lang"), null);

    await layout.goto(origin + locale + "/");
    await layout.locator(".bp-quick a[href$='/scholarship-new/']").click();
    await layout.waitForURL(`**${locale}/serbisyo/scholarship-new/`);
    assert.match(await layout.locator(".bp-svc__summary").innerText(), hasEnglish ? /Pasig residents/ : /taga-Pasig/);
    const requirementsJump = layout.locator(".bp-svc__jump a[href='#service-requirements']");
    await requirementsJump.focus();
    await requirementsJump.press("Enter");
    await layout.waitForURL("**/#service-requirements");
    assert.ok(await layout.locator("#service-requirements").evaluate((heading) => {
      const { top, bottom } = heading.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    }));
    await layout.goto(origin + locale + "/");
    await layout.locator(".bp-quick a[href$='/certified-copy-civil-document/']").click();
    await layout.waitForURL(`**${locale}/serbisyo/certified-copy-civil-document/`);
    assert.match(await layout.locator("#service-facts").innerText(), /City Civil Registry/);
    await layout.goto(origin + locale + "/");
    await layout.locator(".bp-quick a[href$='/aics/']").click();
    await layout.waitForURL(`**${locale}/serbisyo/aics/`);
    assert.match(await layout.locator(".bp-svc__summary").innerText(), hasEnglish ? /residents in crisis/ : /taga-Pasig.*krisis/);

    const searchPage = await browser.newPage();
    await searchPage.goto(origin + locale + "/serbisyo/");
    const search = searchPage.getByRole("combobox");
    await search.fill("Maybunga Rainforest Park");
    const first = searchPage.getByRole("option").first();
    await first.waitFor();
    const clearSearch = searchPage.getByRole("button", { name: hasEnglish ? "Clear search" : "Burahin ang hinahanap" });
    await clearSearch.focus();
    await clearSearch.press("Enter");
    assert.equal(await search.inputValue(), "");
    assert.equal(await search.getAttribute("aria-expanded"), "false");
    assert.equal(await search.evaluate((field) => field === document.activeElement), true);
    await clearSearch.waitFor({ state: "hidden" });
    await search.fill("Maybunga Rainforest Park");
    await first.waitFor();
    assert.equal(await first.getAttribute("href"), `${locale}/pasyalan/#pasyalan-maybunga-rainforest-park`);
    await search.press("Enter");
    assert.equal(searchPage.url(), origin + locale + "/serbisyo/");
    assert.equal(await first.isVisible(), true);
    await search.press("ArrowDown");
    assert.equal(await search.getAttribute("aria-activedescendant"), await first.getAttribute("id"));
    await searchPage.locator(".bp-search__submit").click();
    assert.equal(searchPage.url(), origin + locale + "/serbisyo/");
    assert.equal(await search.getAttribute("aria-activedescendant"), await first.getAttribute("id"));
    await search.press("Escape");
    assert.equal(await search.getAttribute("aria-expanded"), "false");
    await search.press("ArrowDown");
    await first.waitFor();
    await search.press("ArrowDown");
    await search.press("Enter");
    await searchPage.waitForURL(`**${locale}/pasyalan/#pasyalan-maybunga-rainforest-park`);
    await searchPage.close();
  }
  assert.deepEqual(runtimeErrors, []);

  const touch = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await touch.goto(origin + "/");
  await touch.locator(".bp-quick a[href$='/aics/']").tap();
  await touch.waitForURL("**/serbisyo/aics/");
  await touch.goto(origin + "/fil/barangay/");
  await touch.locator(".bp-bi__jump").tap();
  await touch.waitForURL("**/fil/barangay/#az-h");
  await touch.locator("[data-list] a[href='/fil/barangay/kapitolyo/']").tap();
  await touch.waitForURL("**/fil/barangay/kapitolyo/");
  await touch.close();

  await layout.setViewportSize({ width: 320, height: 844 });
  for (const locale of ["", "/fil", "/ceb", "/ilo", "/hil", "/war", "/bcl", "/pam"]) {
    await layout.goto(origin + locale + "/");
    await layout.evaluate(() => document.fonts.ready.then(() => undefined));
    await assertFits(layout, `320px: ${locale}/`);
    const path = locale + "/barangay/";
    await layout.goto(origin + path);
    await layout.evaluate(() => document.fonts.ready.then(() => undefined));
    await assertFits(layout, `320px: ${path}`);
    await layout.locator("[data-q]").fill("Kapitolyo");
    assert.equal(await layout.locator("[data-list] li:visible").count(), 1, path);
  }

  const noScript = await browser.newPage({ javaScriptEnabled: false, colorScheme: "dark", viewport: { width: 390, height: 844 } });
  await noScript.goto(origin + "/");
  await assertHotlines(noScript);
  await assertLightMode(noScript);
  assert.equal(await noScript.locator("[data-ph-clock]").isVisible(), false);
  assert.equal(await noScript.locator(".bp-urgent__clock").innerText(), "UTC+8");
  assert.equal(await noScript.locator("#mapa [data-map3d] a[data-id]").count(), 30);
  await noScript.locator(".bp-header__more summary").click();
  assert.equal(await noScript.locator(".bp-header__more").evaluate((element) => element.open), true);
  await noScript.locator(".bp-quick__all").click();
  assert.ok(await noScript.locator("#service-categories a").first().isVisible());
  await noScript.goto(origin + "/");
  const education = noScript.locator(".home-topics__list a[href='/serbisyo/#education']");
  await education.focus();
  await education.press("Enter");
  await noScript.waitForURL("**/serbisyo/#education");
  assert.match(await noScript.locator("#education").innerText(), /Education & scholarships/);
  await noScript.goto(origin + "/barangay/");
  await noScript.locator("[data-map3d] a[data-id='maybunga']").press("Enter");
  await noScript.waitForURL("**/barangay/maybunga/");
  await noScript.close();

  const searchStates = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  await searchStates.goto(origin + "/fil/serbisyo/");
  const input = searchStates.getByRole("combobox");
  await input.fill("zzqqxnoresult");
  const status = searchStates.locator(".bp-search__status");
  await searchStates.waitForFunction(() => document.querySelector(".bp-search__status").textContent.includes("Walang resulta"));
  assert.ok((await status.innerText()).includes("Walang resulta"));
  await searchStates.route("**/pagefind/pagefind.js", (route) => route.abort());
  await searchStates.reload();
  await input.fill("amilyar");
  assert.match(await status.innerText(), /Naghahanap/);
  await searchStates.waitForFunction(() => document.querySelector(".bp-search__status").textContent.includes("Hindi mabuksan"));
  await searchStates.locator(".bp-search__browse a[href='#service-categories']").click();
  await searchStates.waitForURL("**/fil/serbisyo/#service-categories");
  const topics = await searchStates.locator("#service-categories").boundingBox();
  const hotlines = await searchStates.locator(".bp-urgent").boundingBox();
  assert.ok(topics && hotlines && topics.y >= hotlines.y + hotlines.height, "categories start below the sticky hotlines");
  await searchStates.unroute("**/pagefind/pagefind.js");
  await searchStates.goto(origin + "/ceb/");
  await input.fill("zzqqxnoresult");
  const placesFallback = searchStates.locator(".bp-search__browse a[href='/ceb/pasyalan/']");
  await placesFallback.waitFor();
  await placesFallback.click();
  await searchStates.waitForURL("**/ceb/pasyalan/");
  await searchStates.close();

  const clock = await browser.newPage({ timezoneId: "America/Los_Angeles" });
  await clock.clock.install({ time: new Date("2026-11-18T11:59:50+08:00") });
  await clock.clock.pauseAt(new Date("2026-11-18T11:59:59+08:00"));
  await clock.goto(origin + "/");
  await clock.locator("[data-ph-clock]").waitFor();
  await assertClock(clock, "11:59 AM", "Wed, Nov 18, 2026");
  await clock.clock.runFor(1_100);
  await assertClock(clock, "12:00 PM", "Wed, Nov 18, 2026");
  await clock.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await clock.clock.setSystemTime(new Date("2026-11-19T00:00:00+08:00"));
  await clock.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await assertClock(clock, "12:00 AM", "Thu, Nov 19, 2026");
  await clock.goto(origin + "/fil/");
  await clock.locator("[data-ph-clock]").waitFor();
  await assertClock(clock, "12:00 AM", "Huw, Nob 19, 2026");
  await clock.close();

  await layout.setViewportSize({ width: 1440, height: 900 });
  await layout.goto(origin);
  await layout.evaluate(() => { document.documentElement.style.zoom = "2"; });
  await assertFits(layout, "200% CSS zoom");
  await layout.evaluate(() => { document.documentElement.style.zoom = ""; });
  await layout.goto(origin + "/barangay/");
  const flat = layout.locator("[data-map3d] button[data-view='flat']");
  const tilted = layout.locator("[data-map3d] button[data-view='3d']");
  assert.equal(await flat.getAttribute("aria-pressed"), "true");
  await tilted.click();
  assert.equal(await tilted.getAttribute("aria-pressed"), "true");
  await flat.click();
  assert.equal(await flat.getAttribute("aria-pressed"), "true");
  assert.equal(await layout.locator(".bp-map3d__tilt").evaluate((element) => getComputedStyle(element).transform), "none");

  if (output) {
    await mkdir(output, { recursive: true });
    for (const [name, width, height] of [["desktop", 1440, 900], ["mobile", 390, 844]]) {
      await layout.setViewportSize({ width, height });
      await layout.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await layout.goto(origin, { waitUntil: "networkidle" });
      await layout.screenshot({ path: join(output, `home-${name}.jpg`), quality: 84 });
      if (name === "mobile") {
        const park = layout.locator("#pasyalan-maybunga-rainforest-park").locator("../..");
        await park.scrollIntoViewIfNeeded();
        await park.locator("img").evaluate((image) => image.decode());
        await park.screenshot({ path: join(output, "explore-mobile.jpg"), quality: 84 });
      }
      await layout.goto(origin + (name === "desktop" ? "/serbisyo/certified-copy-civil-document/" : "/fil/serbisyo/aics/"), { waitUntil: "networkidle" });
      await layout.screenshot({ path: join(output, `service-${name}.jpg`), quality: 84 });
    }
  }
  console.log("Guide browser checks passed: 14 page families, English and Filipino layouts, Cebuano search fallback, barangay navigation, search states, hotline destinations, Manila clock, touch, zoom, and no JavaScript.");
} finally {
  await browser.close();
}
