// What a page tells its server it was used for (wwwroot/tally.js), on the real page and the real
// server: that a visit that does most things says each of them once, that the server knows every
// name it is told, and that nothing of what was looked up is among them.
const { test, expect } = require('@playwright/test');

// Every /api/tally a page sends, as the names in it, and the server's answers.
function listen(page) {
  const heard = { names: [], answers: [] };
  page.on('request', (request) => { if (request.url().endsWith('/api/tally')) heard.names.push(...request.postData().split(' ')); });
  page.on('response', (response) => { if (response.url().endsWith('/api/tally')) heard.answers.push(response.status()); });
  return heard;
}

// As when its tab is left for another.
const leave = (page) => page.evaluate(() => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  document.dispatchEvent(new Event('visibilitychange'));
  delete document.hidden;
});

test('a visit is counted as what was done in it, and nothing of whom it was about', async ({ page }) => {
  const heard = listen(page);
  await page.goto('/');
  await expect.poll(() => heard.names).toEqual(['visit.computer', 'from.none']);

  await page.locator('#textbox').fill('ak-47 fire serpent');
  await page.locator('#textbox').press('Enter');
  await page.locator('#textbox').fill('fixture');
  await page.locator('#textbox').press('Enter');
  await expect(page.locator('#inventory-grid > *').first()).toBeVisible();
  await page.locator('#search-input').fill('a');
  await page.locator('#sort-select').selectOption('name');
  await page.locator('.attr-chip[data-attr=stattrak]').click();
  await page.locator('.attr-chip[data-attr=stattrak]').click();
  await page.locator('#show-prices').click();
  await page.locator('#inventory-grid a[data-field=name][href]').first().click();
  await expect(page.locator('.card-copy')).toBeVisible();
  await page.locator('.card-copy').click();
  await leave(page);

  await expect.poll(() => heard.names.filter((name) => !/^(3d|visit|from)\b|\.in_/.test(name)).sort()).toEqual([
    'search.name', 'search.unreadable.words', 'use.copy_link', 'use.filter_name', 'use.filter_stattrak', 'use.open_item', 'use.prices', 'use.sort']);
  expect(heard.names.filter((name) => /^profile\.in_/.test(name))).toHaveLength(1);
  expect(new Set(heard.names).size, 'each thing once').toBe(heard.names.length);
  expect(heard.names.join(' ')).not.toMatch(/fixture|7656|serpent/i);
  await expect.poll(() => heard.answers).toEqual([204, 204]);
});

test('an error that nothing caught is counted by the script it was in', async ({ page }) => {
  const heard = listen(page);
  await page.goto('/');
  await expect.poll(() => heard.names.length).toBe(2);
  await page.evaluate(() => {
    const fail = (filename) => window.dispatchEvent(new ErrorEvent('error', { message: 'x', filename }));
    fail(document.querySelector('script[src*="inventory-item"]').src);
    fail(document.querySelector('script[src*="post"]').src);
    fail(location.href);   // what is written in the page itself
    Promise.reject(new Error('unheard'));
  });
  await page.waitForTimeout(100);
  await leave(page);
  await expect.poll(() => heard.names.slice(2).sort()).toEqual(['error.inventory_item', 'error.page', 'error.post', 'error.promise']);
  await expect.poll(() => heard.answers).toEqual([204, 204]);
});
