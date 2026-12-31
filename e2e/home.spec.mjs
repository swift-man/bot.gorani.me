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

test('keyboard navigation keeps the focused date visible after horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const panel = page.locator('[data-bot-activity]');
  const calendar = panel.locator('.calendar');
  const label = panel.locator('output');
  const current = calendar.locator('button[tabindex="0"]');
  const latest = await current.getAttribute('aria-label');
  await current.focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => calendar.evaluate((el) => el.scrollLeft)).toBeLessThan(0);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(current).toBeFocused();
  const previous = await current.getAttribute('aria-label');
  expect(previous).not.toBe(latest);
  await expect(label).toHaveText(previous);

  // Exercise multi-line labels even when the machine uses a different Korean font.
  await page.addStyleTag({ content: '[data-bot-activity] .legend { font-size: 20px }' });
  const bounds = await panel.evaluate((el) => {
    const output = el.querySelector('output');
    const rect = output.getBoundingClientRect();
    const header = el.querySelector('.activity-header').getBoundingClientRect();
    return {
      height: header.height,
      lines: rect.height / parseFloat(getComputedStyle(output).lineHeight),
      inside:
        rect.top >= header.top &&
        rect.bottom <= header.bottom &&
        rect.right <= header.right &&
        rect.left >= el.querySelector('h3').getBoundingClientRect().right &&
        output.scrollWidth <= output.clientWidth,
    };
  });
  expect(bounds.lines).toBeGreaterThanOrEqual(2);
  expect(bounds.inside).toBe(true);
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
  await expect(label).toHaveText(latest);
  await page.keyboard.press('Tab');
  await expect(label).toBeEmpty();
  expect(await panel.locator('.activity-header').evaluate((el) => el.getBoundingClientRect().height)).toBe(
    bounds.height
  );
});

test('desktop shows every week and shrinking keeps the latest week in view', async ({ page }) => {
  const calendar = page.locator('[data-bot-activity] .calendar');
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await calendar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await calendar.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(
    await calendar.evaluate((el) => {
      const latest = el.querySelector('button[tabindex="0"]').getBoundingClientRect();
      const viewport = el.getBoundingClientRect();
      return latest.left >= viewport.left && latest.right <= viewport.right;
    })
  ).toBe(true);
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
