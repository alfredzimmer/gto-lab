import { expect, type Page, test } from "@playwright/test";

/** Pages log nothing at error level and throw nothing. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

async function openSpot(page: Page, spotId: string) {
  await page.goto("/study");
  await page.getByLabel("Spot").selectOption(spotId);
  await expect(page.getByText("Deal the flop")).toBeVisible();
}

async function buildFlop(page: Page, cards: string[]) {
  await page.getByRole("button", { name: "Build a flop" }).click();
  const dialog = page.getByRole("dialog", { name: "Build a flop" });
  for (const c of cards)
    await dialog
      .getByRole("button", { name: `Deal ${c}`, exact: true })
      .click();
  await dialog.getByRole("button", { name: "Deal flop" }).click();
  await expect(dialog).toBeHidden();
}

/** The decision slot shows everything without scrolling. */
async function expectSlotFits(page: Page) {
  const r = await page.evaluate(() => {
    const ol = document.querySelector('ol[aria-label="Action line"]');
    const slot =
      ol &&
      [...ol.children].find((li) => li.className.includes("border-accent"));
    return slot ? { need: slot.scrollHeight, have: slot.clientHeight } : null;
  });
  expect(r).not.toBeNull();
  expect(r?.need).toBeLessThanOrEqual(r?.have ?? 0);
}

const exploitability = (page: Page) =>
  page.getByText(/^Exploitability/i).locator("..");

test("study page is cross-origin isolated and lists every heads-up pot", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const res = await page.goto("/study");
  expect(res?.headers()["cross-origin-opener-policy"]).toBe("same-origin");
  expect(res?.headers()["cross-origin-embedder-policy"]).toBe("require-corp");
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  // 85 pots, grouped by the 15 position pairs.
  await expect(
    page.getByLabel("Spot").locator("option[value]:not([value=''])"),
  ).toHaveCount(85);
  await expect(page.getByLabel("Spot").locator("optgroup")).toHaveCount(15);
  expect(errors).toEqual([]);
});

test("a built flop is solved in the browser, then a turn is re-solved", async ({
  page,
}) => {
  const errors = watchErrors(page);
  await openSpot(page, "UTG-r2.5_BB-r10_UTG-r23_BB-c"); // 4-bet pot: solves in seconds
  await buildFlop(page, ["9s", "8s", "4d"]);
  await expect(page.getByText(/Solving flop/i)).toBeVisible();
  await expect(page.getByText(/thread/)).toBeVisible(); // the plan line
  await expect(exploitability(page)).toContainText(/solved here/i, {
    timeout: 120_000,
  });
  const pct = Number(
    (await exploitability(page).innerText()).match(/([\d.]+)% pot/)?.[1],
  );
  expect(pct).toBeLessThanOrEqual(0.5);
  await expect(page.getByText(/to act/i)).toBeVisible();

  // Check it through, deal a turn: re-solved in the browser.
  for (let i = 0; i < 2; i++)
    await page
      .locator("button", { hasText: /^Check/ })
      .first()
      .click();
  await expect(page.getByText(/Deal the turn/i)).toBeVisible();
  await expectSlotFits(page); // the 52-card picker fits the fixed-height line
  await page.getByRole("button", { name: "Deal 2c", exact: true }).click();
  await expect(exploitability(page)).toContainText(/re-solved/i, {
    timeout: 120_000,
  });
  expect(errors).toEqual([]);
});

test("a flop solved once loads instantly after a reload, in any suits", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const spot = "UTG-r2.5_BB-r10_UTG-r23_BB-c"; // 4-bet pot: solves in seconds
  await openSpot(page, spot);
  await buildFlop(page, ["9s", "8s", "4d"]);
  await expect(exploitability(page)).toContainText(/solved here/i, {
    timeout: 120_000,
  });
  // The solve is saved in IndexedDB. Mark it with an exploitability no
  // real solve reports, so the next check proves it came from storage.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const open = indexedDB.open("gto-lab");
            open.onsuccess = () => {
              const store = open.result
                .transaction("flop-solves", "readwrite")
                .objectStore("flop-solves");
              const all = store.getAll();
              all.onsuccess = () => {
                for (const e of all.result)
                  store.put({
                    ...e,
                    sol: { ...e.sol, exploitability_pct_pot: 0.0123 },
                  });
                resolve(all.result.length);
              };
            };
            open.onerror = () => resolve(0);
          }),
      ),
    )
    .toBe(1);

  // New page load; the same flop in other suits comes from storage.
  await page.reload();
  await openSpot(page, spot);
  await buildFlop(page, ["9h", "8h", "4c"]);
  await expect(exploitability(page)).toContainText("0.01% pot");
  await expect(page.getByText(/Solving flop/i)).toHaveCount(0);
  await expect(page.getByText(/to act/i)).toBeVisible();
  expect(errors).toEqual([]);
});

test("the strategy shows while solving; stop & show returns it", async ({
  page,
}) => {
  await openSpot(page, "BTN-r2.5_BB-r10_BTN-c"); // 3-bet pot
  await buildFlop(page, ["Ks", "Qd", "5c"]);
  // Within seconds the grid shows BB's strategy so far, with its actions.
  await expect(page.getByText("BB strategy so far")).toBeVisible({
    timeout: 60_000,
  });
  // The strategy panel (its title, not the grid's "Strategy" toggle).
  const strategy = page.locator("section").filter({
    has: page.locator("header > :first-child", { hasText: /^Strategy$/ }),
  });
  await expect(strategy.getByText("Check", { exact: true })).toBeVisible();
  // The range toggle still works, and goes back to the strategy.
  const toggle = page.locator("section").filter({
    has: page.getByRole("button", { name: "Strategy", exact: true }),
  });
  await toggle.getByRole("button", { name: "BTN", exact: true }).click();
  await expect(page.getByText(/BTN range/)).toBeVisible();
  await toggle.getByRole("button", { name: "Strategy", exact: true }).click();
  await expect(page.getByText("BB strategy so far")).toBeVisible();
  const stop = page.getByRole("button", { name: /Stop & show/i });
  await stop.click({ timeout: 120_000 });
  await expect(exploitability(page)).toContainText(/solved here/i);
  await expect(page.getByText(/to act/i)).toBeVisible();
});

test("common flops: precomputed flops load instantly, others solve", async ({
  page,
}) => {
  await openSpot(page, "BTN-r2.5_BB-c"); // has the precomputed library
  await page.getByRole("button", { name: "Common flops" }).click();
  const dialog = page.getByRole("dialog", { name: "Common flops" });
  for (const g of ["Rainbow", "Two-tone", "Monotone", "Paired"])
    await expect(dialog.getByText(new RegExp(`^${g} · \\d+`))).toBeVisible();
  await dialog
    .getByRole("button", { name: /, precomputed$/ })
    .first()
    .click();
  await expect(dialog).toBeHidden();
  // Library flop: no solve, plain "Exploitability".
  await expect(exploitability(page)).toBeVisible({ timeout: 10_000 });
  await expect(exploitability(page)).not.toContainText(/solved here/i);
  await expect(page.getByText(/Solving flop/i)).toHaveCount(0);

  // Escape closes the dialog without dealing.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByRole("button", { name: "Common flops" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("other pages load cleanly under cross-origin isolation", async ({
  page,
}) => {
  const errors = watchErrors(page);
  for (const path of ["/", "/preflop"]) {
    const res = await page.goto(path);
    expect(res?.ok()).toBe(true);
    await page.waitForLoadState("networkidle");
  }
  expect(errors).toEqual([]);
});

test("a pot the solver never flats into uses a labelled typical range", async ({
  page,
}) => {
  // BTN opens, SB flats: the solved SB range is ~5 combos (KJo).
  await openSpot(page, "BTN-r2.5_SB-c");
  await expect(
    page.getByRole("alert").filter({ hasText: /typical range/ }),
  ).toContainText(/SB uses a typical range: 22-99/);
  await expect(
    page.getByText(/SB range to the flop · \d+ combos · typical/),
  ).toBeVisible();
  const combos = Number(
    (await page.getByText(/SB range to the flop/).innerText()).match(
      /(\d+) combos/i,
    )?.[1],
  );
  expect(combos).toBeGreaterThan(50);
  await expect(
    page.getByLabel("Spot").locator("option", { hasText: "(typical range)" }),
  ).not.toHaveCount(0);
  await buildFlop(page, ["Ks", "8s", "4d"]);
  await page
    .getByRole("button", { name: /Stop & show/i })
    .click({ timeout: 120_000 });
  await expect(page.getByText(/SB range · \d+ combos/i)).toBeVisible();
  const solved = Number(
    (await page.getByText(/SB range · \d+ combos/i).innerText()).match(
      /(\d+) combos/i,
    )?.[1],
  );
  expect(solved).toBeGreaterThan(50);
  await expect(
    page.getByRole("alert").filter({ hasText: /typical range/ }),
  ).toContainText(/typical range/); // stays up
});

test("going back keeps the rest of the line until a different action or Undo", async ({
  page,
}) => {
  await openSpot(page, "UTG-r2.5_BB-r10_UTG-c"); // UTG opens, BB 3-bets, UTG calls
  const line = page.getByRole("list", { name: "Action line" });
  const forward = line.getByRole("button", { name: /Jump forward to here/ });
  const shownItems = line.getByRole("button", {
    name: /Go back to this decision/,
  });
  const total = await shownItems.count();
  expect(total).toBeGreaterThan(5);
  const height = async () => (await line.boundingBox())?.height;
  const h0 = await height();

  // Back to UTG's open: nothing is removed, the rest is kept (dimmed).
  await line.getByRole("button", { name: /^UTG Raise 2.5\. Go back/ }).click();
  await expect(forward).toHaveCount(total);
  await expect(page.getByText(/UTG to act/i)).toBeVisible();

  // Taking the same action steps along the kept line.
  await page
    .locator("button", { hasText: /^Raise to 2.5 BB/ })
    .first()
    .click();
  await expect(forward).toHaveCount(total - 1);

  // A dimmed item jumps forward through it: back at the end of the line.
  await forward.last().click();
  await expect(forward).toHaveCount(0);
  await expect(shownItems).toHaveCount(total);

  // Back again, then a different action replaces the rest.
  await line.getByRole("button", { name: /^HJ Fold\. Go back/ }).click();
  await expect(forward).toHaveCount(total - 1);
  await page
    .locator("button", { hasText: /^Raise to 7.5 BB/ })
    .first()
    .click();
  await expect(forward).toHaveCount(0);
  await expect(shownItems).toHaveCount(2);

  // Undo removes the last action.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(shownItems).toHaveCount(1);
  // The line keeps one height whatever the decision on screen.
  expect(await height()).toBe(h0);
});

test("Random deals a new flop each time, also after going back", async ({
  page,
}) => {
  await openSpot(page, "UTG-r2.5_BB-r10_UTG-r23_BB-c");
  await expectSlotFits(page);
  const flopItem = page
    .getByRole("list", { name: "Action line" })
    .getByRole("button", { name: /^Flop .*Choose another/ });
  const seen = new Set<string>();
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "Random", exact: true }).click();
    // The old flop leaves the line at once, not when the new solve ends.
    await expect(flopItem).toHaveCount(0);
    await expect(page.getByText(/to act/i)).toBeVisible({ timeout: 60_000 });
    await expectSlotFits(page);
    seen.add((await flopItem.getAttribute("aria-label")) ?? "");
    await flopItem.click(); // back to the flop; the line is kept
  }
  expect(seen.size).toBe(3);
});
