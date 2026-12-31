import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()
  );
});

test('the home banner stays clear of the calendar and moves inline on small screens', async ({ page }) => {
  await page.setViewportSize({ width: 1255, height: 636 });
  await page.goto('/');
  const banner = page.getByRole('link', { name: /대풀닷컴/ });
  await expect(banner).toHaveAttribute('href', 'https://daefull.com/');
  await expect(banner).toHaveAttribute('target', '_blank');
  await expect(banner).toHaveCSS('position', 'fixed');
  await banner.locator('img').evaluate((image) => image.decode());
  const initial = await banner.boundingBox();
  const calendar = page.locator('[data-bot-activity]');
  await calendar.scrollIntoViewIfNeeded();
  expect(await banner.boundingBox()).toEqual(initial);
  expect(initial.x + initial.width).toBeLessThan((await calendar.boundingBox()).x);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(banner).toHaveCSS('position', 'relative');
    await banner.scrollIntoViewIfNeeded();
    const box = await banner.boundingBox();
    expect(box.width).toBeGreaterThan(box.height);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const hero = await page.locator('main section').first().boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(hero.y + hero.height);
  }
});

test('banner breakpoints preserve full-width backgrounds and space for footer links', async ({ page }) => {
  await page.goto('/');
  const banner = page.getByRole('link', { name: /대풀닷컴/ });
  const calendar = page.locator('[data-bot-activity]');
  const footerLink = page.locator('footer a').first();
  const backgrounds = page.locator('main .bg-blue-50');
  const sections = page.locator('main > section.not-prose');

  for (const [width, height, position, rightPadding] of [
    [1023, 768, 'relative', 0],
    [1024, 399, 'relative', 0],
    [1024, 400, 'fixed', 0],
    [1255, 636, 'fixed', 71],
    [1280, 540, 'fixed', 96],
    [1440, 900, 'fixed', 160],
    [1536, 620, 'fixed', 160],
    [1536, 619, 'fixed', 160],
    [1600, 960, 'fixed', 160],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(banner).toHaveCSS('position', position);
    const viewport = await page.evaluate(() => document.documentElement.clientWidth);
    const edges = await backgrounds.evaluateAll((items) =>
      items.map((item) => {
        const { left, right } = item.getBoundingClientRect();
        return [left, right];
      })
    );
    expect(edges, `${width} × ${height}`).toHaveLength(5);
    for (const edge of edges) expect(edge, `${width} × ${height}`).toEqual([0, viewport]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport);

    const paddings = await sections.evaluateAll((items) =>
      items.map((section) => {
        const style = getComputedStyle(section);
        return [style.paddingLeft, style.paddingRight];
      })
    );
    expect(paddings.length).toBeGreaterThan(0);
    for (const padding of paddings) {
      expect(padding, `${width} × ${height}`).toEqual([position === 'fixed' ? '160px' : '0px', `${rightPadding}px`]);
    }

    if (position === 'fixed') {
      const ad = await banner.boundingBox();
      expect(ad.height).toBeGreaterThan(ad.width);
      expect(ad.y).toBeGreaterThanOrEqual(0);
      expect(ad.y + ad.height).toBeLessThanOrEqual(height);
      for (const content of [calendar, footerLink]) {
        await content.scrollIntoViewIfNeeded();
        expect((await content.boundingBox()).x).toBeGreaterThan(ad.x + ad.width);
      }
    } else {
      await expect(page.locator('main')).toHaveCSS('padding-left', '0px');
      await expect(page.locator('footer')).toHaveCSS('padding-left', '0px');
    }
  }
});
