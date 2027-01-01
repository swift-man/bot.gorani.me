import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page, baseURL }) => {
  // Keep the production build offline except for the local preview.
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()
  );
  await page.goto('/');
  await page.locator('[data-bot-activity][data-ready]').waitFor();
  await page.evaluate(() => document.fonts.ready);
});

// Focus can trigger a later scroll event that restores or clears the label.
async function waitForFocusScroll(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test('keyboard navigation keeps the focused date visible after horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const panel = page.locator('[data-bot-activity]');
  const calendar = panel.locator('.calendar');
  const label = panel.locator('output');
  const buttons = calendar.locator('button');
  const latest = buttons.last();
  const weeks = 12;
  const previousIndex = (await buttons.count()) - 1 - weeks * 7;
  expect(previousIndex, 'Calendar must include the date 12 weeks ago').toBeGreaterThanOrEqual(0);
  const previous = buttons.nth(previousIndex);
  const latestLabel = await latest.getAttribute('aria-label');
  const previousLabel = await previous.getAttribute('aria-label');
  expect(previousLabel).not.toBe(latestLabel);

  async function expectOnlyTabStop(date) {
    await expect(date).toHaveJSProperty('tabIndex', 0);
    expect(await buttons.evaluateAll((days) => days.filter((day) => day.tabIndex >= 0).length)).toBe(1);
  }

  async function expectFocusedDate(date, expectedLabel) {
    await waitForFocusScroll(page);
    await expect(date).toBeFocused();
    await expect(date).toBeInViewport({ ratio: 1 });
    await expectOnlyTabStop(date);
    await expect(label).toHaveText(expectedLabel);
  }

  await expectOnlyTabStop(latest);
  await latest.focus();
  for (let i = 0; i < weeks; i++) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => calendar.evaluate((el) => el.scrollLeft)).toBeLessThan(0);
  await expectFocusedDate(previous, previousLabel);

  for (let i = 0; i < weeks; i++) await page.keyboard.press('ArrowRight');
  await expectFocusedDate(latest, latestLabel);
  await page.keyboard.press('Tab');
  await expect(label).toBeEmpty();
});

test('large date labels fit the reserved header throughout keyboard navigation', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await page.addStyleTag({ content: '[data-bot-activity] .legend { font-size: 20px }' });
  const panel = page.locator('[data-bot-activity]');
  const header = panel.locator('.activity-header');
  const buttons = panel.locator('.calendar button');
  const output = panel.locator('output');
  const height = await header.evaluate((el) => el.getBoundingClientRect().height);
  const labels = await buttons.evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')));
  const counts = labels.map((label) => Number(label.match(/(\d+)회$/)[1]));
  const maximum = Math.max(...counts);
  const reserved = await panel.locator('.legend').getAttribute('data-label');
  expect(counts[labels.indexOf(reserved)]).toBe(maximum);

  async function checkLabel(expected) {
    await waitForFocusScroll(page);
    await expect(output).toBeVisible();
    await expect(output).toHaveText(expected);
    const bounds = await header.evaluate((el) => {
      // Measure text fragments, not the grid cell stretched by the hidden placeholder.
      const range = document.createRange();
      const label = el.querySelector('output');
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      // A Range includes text hidden by overflow, even when it fits inside the header.
      for (let node = label; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        if (style.overflowY !== 'visible' && (text.top < rect.top || text.bottom > rect.bottom))
          throw new Error('Date clipped vertically by ' + node.tagName);
        if (style.overflowX !== 'visible' && (text.left < rect.left || text.right > rect.right))
          throw new Error('Date clipped horizontally by ' + node.tagName);
      }
      const box = el.getBoundingClientRect();
      const title = el.querySelector('h3').getBoundingClientRect();
      return {
        height: box.height,
        wrapped: new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size > 1,
        inside: text.top >= box.top && text.bottom <= box.bottom && text.left >= title.right && text.right <= box.right,
      };
    });
    expect(bounds, expected).toEqual({ height, wrapped: true, inside: true });
  }

  await buttons.last().focus();
  await checkLabel(labels.at(-1));
  for (let week = 1; week <= 12; week++) {
    await page.keyboard.press('ArrowLeft');
    await checkLabel(labels.at(-1 - week * 7));
  }
  await buttons.nth(labels.indexOf(reserved)).focus();
  await checkLabel(reserved);
  await page.keyboard.press('Tab');
  await expect(output).toBeEmpty();
  expect(await header.evaluate((el) => el.getBoundingClientRect().height)).toBe(height);
});

test('desktop shows every week and shrinking keeps the latest week in view', async ({ page }) => {
  const calendar = page.locator('[data-bot-activity] .calendar');
  for (const [width, height] of [
    [1280, 800],
    [1255, 636],
  ]) {
    await page.setViewportSize({ width, height });
    const [content, viewport] = await calendar.evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(content, `${width} × ${height}`).toBeLessThanOrEqual(viewport);
  }

  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: 800 });
    if (width === 390) expect(await calendar.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(calendar.locator('button').last()).toBeVisible();
    const latestVisible = await calendar.evaluate((el) => {
      // Dates are rendered chronologically, independently of keyboard focus.
      const latest = Array.from(el.querySelectorAll('button')).at(-1).getBoundingClientRect();
      const viewport = el.getBoundingClientRect();
      return latest.width > 0 && latest.left >= viewport.left && latest.right <= viewport.right;
    });
    expect(latestVisible, `${width}px`).toBe(true);
  }
});

test('both counters replay and stop at the final labels when reduced motion is enabled', async ({ page }) => {
  const stats = page.locator('[data-usage-stats]');
  const counters = stats.locator('[data-usage-count]');
  const labels = await stats.locator('.sr-only').allTextContents();
  expect(labels).toHaveLength(2);
  await expect(counters).toHaveCount(2);
  const number = (text) => Number(text.replace(/\D/g, ''));
  const enter = async () => {
    await stats.scrollIntoViewIfNeeded();
    await expect
      .poll(async () =>
        (await counters.allTextContents()).every((value, i) => number(value) > 0 && number(value) < number(labels[i]))
      )
      .toBe(true);
  };
  await enter();
  await page.locator('h1').first().scrollIntoViewIfNeeded();
  await expect(counters).toHaveText(labels);
  await enter();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(counters).toHaveText(labels, { timeout: 1000 });
});
