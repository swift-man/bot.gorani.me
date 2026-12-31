import { expect, test } from '@playwright/test';

test('the home banner stays clear of the calendar and moves inline on small screens', async ({ page, baseURL }) => {
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()
  );
  await page.setViewportSize({ width: 1600, height: 960 });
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
