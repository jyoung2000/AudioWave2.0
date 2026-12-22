import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { boot, seed, SEED, watchErrors } from './_shell';

test('Developer Mode meters a track and exports only anonymous measurements', async ({ page }) => {
  const errors = watchErrors(page);
  await boot(page, '#settings/player');
  await expect(page.locator('#labValues')).toBeEmpty();
  const [song] = await seed(page, SEED.slice(0, 1));
  const result = await page.evaluate(id => window.NP_PLAYER!.play(id), song!.id);
  expect(result.ok).toBe(true);
  const toggle = page.locator('#audioLab summary');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#labValues')).toContainText('dBFS');
  await expect(page.locator('#labValues')).toContainText('LUFS-M');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Diagnostics' }).click();
  const file = await download;
  const content = await readFile(await file.path(), 'utf8');
  for (const secret of [song!.title, song!.artist, song!.id, 'blob:', 'http:', '.wav']) expect(content).not.toContain(secret);
  const report = JSON.parse(content);
  expect(report.status).toBe('playing');
  expect(report.outputDb).toBeLessThan(0);
  expect(report.outputDb).toBeGreaterThan(-80);
  expect(report.overloadWindows).toBe(0);
  expect(report.contextHz).toBeGreaterThan(0);
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(toggle).toBeVisible();
  await page.locator('#labExport').scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('diagnostics.png') });
  expect(await page.locator('#audioLab').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await toggle.click();
  await expect(page.locator('#labValues')).toBeHidden();
  expect(await page.evaluate(() => window.NP_PLAYER!.playing())).toBe(true);
  expect(errors).toEqual([]);
});

test('stress real track changes with seek and pause', async ({ page }) => {
  const count = Number(process.env.AIRWAVE_SKIPS ?? 12);
  const seconds = Number(process.env.AIRWAVE_SOAK_SECONDS ?? 0);
  expect(Number.isInteger(count) && count > 0 && Number.isFinite(seconds) && seconds >= 0).toBe(true);
  test.setTimeout(60000 + count * 2000 + seconds * 1000);
  const errors = watchErrors(page);
  await boot(page);
  const tracks = await seed(page, SEED.slice(0, 3));
  const completed = await page.evaluate(async ({ ids, count, seconds }) => {
    const player = window.NP_PLAYER!;
    const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    let status = '';
    const unsubscribe = player.onState(state => { status = state.status; });
    async function until(check: () => boolean, action: string) {
      const deadline = performance.now() + 3000;
      while (!check()) {
        if (performance.now() >= deadline) throw Error(action + ' timed out at switch ' + i + ' (' + status + ', ' + player.position() + 's)');
        await delay(20);
      }
    }
    let i = 0;
    for (; i < count; i++) {
      const id = ids[i % ids.length]!;
      const r = await player.play(id);
      if (!r.ok || id !== player.trackId()) throw Error('Failed switch ' + i + ' ' + r.reason);
      if (i % 4 === 0) {
        player.seek(1);
        player.pause();
        // Observe the browser's pause event before sending the next user action.
        await until(() => status === 'paused', 'Pause');
        const resumed = await player.resume();
        if (!resumed.ok) throw Error('Resume failed ' + i + ': ' + (resumed.reason ?? 'interrupted'));
        await until(() => player.playing(), 'Resume');
      }
      if (i % 100 === 0) {
        const start = player.position();
        await until(() => player.playing() && player.position() > start, 'Playback progress');
      }
    }
    const end = performance.now() + seconds * 1000;
    while (performance.now() < end) {
      if (player.position() > 100) player.seek(0);
      const start = player.position();
      await new Promise(resolve => setTimeout(resolve, 2000));
      if (!player.playing() || player.position() <= start) throw Error('Playback stalled during soak');
    }
    player.pause();
    unsubscribe();
    return i;
  }, { ids: tracks.map(t => t.id), count, seconds });
  expect(completed).toBe(count);
  expect(errors).toEqual([]);
});

test('live log follows playback, copies and exports identical private text, and clears', async ({ page, context }) => {
  const errors = watchErrors(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 360, height: 780 });
  await boot(page, '#settings/player');
  const [song] = await seed(page, SEED.slice(0, 1));
  await page.evaluate(id => window.NP_PLAYER!.play(id), song!.id);
  await page.locator('#audioLab summary').click();
  const box = page.getByLabel('Live log entries');
  await expect(box).toHaveValue(/started/);
  await page.evaluate(() => {
    window.NP_PLAYER!.seek(2);
    window.NP_PLAYER!.pause();
    window.dispatchEvent(new ErrorEvent('error', { message: 'private-token https://private.invalid/secret' }));
  });
  await expect(box).toHaveValue(/paused/);
  await expect(box).toHaveValue(/script error/);
  const expected = await box.inputValue();
  expect(expected).toContain('seek');
  for (const key of [song!.id, song!.title, song!.artist, 'private', '.wav', 'blob:', 'http']) expect(expected).not.toContain(key);
  await page.getByRole('button', { name: 'Copy Logs' }).click();
  await expect(page.locator('#labNotice')).toHaveText('Logs copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Logs' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^airwave-logs-.*\.txt$/);
  expect(await readFile(await file.path(), 'utf8')).toBe(expected);
  await page.screenshot({ path: test.info().outputPath('logs.png') });
  await page.getByRole('button', { name: 'Clear Logs' }).click();
  await expect(box).toHaveValue('');
  await expect(page.locator('#labCopy')).toBeDisabled();
  await page.evaluate(() => {
    for (let i = 0; i < 300; i++) window.dispatchEvent(new Event('offline'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = () => false;
  });
  expect((await box.inputValue()).split('\n')).toHaveLength(250);
  await page.locator('#labCopy').click();
  await expect(page.locator('#labNotice')).toContainText('Logs selected');
  expect(errors).toEqual([]);
});

test.describe('Developer Mode on touch screens', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('each action has a full 44px tap area even when the buttons wrap', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await boot(page, '#settings/player');
    await page.locator('#audioLab summary').tap();
    const log = page.getByLabel('Live log entries');
    await expect(log).toHaveCSS('font-size', '16px');
    await expect(log).not.toHaveValue('');
    const buttons = page.locator('#audioLab button');
    await expect(buttons).toHaveCount(4);
    for (const button of await buttons.all()) {
      await button.evaluate(el => el.scrollIntoView({ block: 'center' }));
      expect(await button.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        return rect.width >= 44 && [-21, 21].every(dy =>
          document.elementFromPoint(x, rect.top + rect.height / 2 + dy) === el);
      }), await button.innerText()).toBe(true);
    }
    await page.getByRole('button', { name: 'Clear Logs' }).tap();
    await expect(log).toHaveValue('');
  });
});
