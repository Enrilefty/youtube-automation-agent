// Run only from dashboard-suite in its throwaway Setup Mode server.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');

async function exportSrt(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#sub-export-srt')]);
  return readFile(await download.path(), 'utf8');
}

async function checkLayerHistory(page) {
  const text = 'lyr_text_1', shape = 'lyr_shape_1';
  const layers = () => page.locator('[data-layer-select]').evaluateAll(items => items.map(el => el.dataset.layerSelect));
  const pixels = () => page.locator('#thumb-canvas').evaluate(el => el.toDataURL());
  const check = async (order, selected, image) => {
    assert.deepEqual(await layers(), order);
    assert.deepEqual(await page.locator('[data-layer-select].active').evaluateAll(items => items.map(el => el.dataset.layerSelect)), selected ? [selected] : []);
    if (image) assert.ok(await pixels() === image, 'canvas should match the layer order');
  };
  const undo = () => page.click('#thm-undo');
  const redo = () => page.click('#thm-redo');
  const initial = await pixels();
  await check([text, shape], text);
  await page.click('#lyr-down');
  const behind = await pixels();
  assert.ok(behind !== initial, 'the overlapping layers should paint in reverse order');
  await check([shape, text], text);
  assert.ok(await page.isDisabled('#lyr-down'));
  await page.dispatchEvent('#lyr-down', 'click');
  await undo();
  await check([text, shape], text, initial);
  await redo();
  await check([shape, text], text, behind);
  await page.click('#lyr-up');
  await check([text, shape], text, initial);
  assert.ok(await page.isDisabled('#lyr-up'));
  await page.dispatchEvent('#lyr-up', 'click');
  await undo();
  await check([shape, text], text, behind);
  await redo();
  await check([text, shape], text, initial);

  await page.click('#lyr-del');
  await check([shape], shape);
  await undo();
  await check([text, shape], text, initial);
  await redo();
  await check([shape], shape);
  await page.click('#lyr-del');
  await check([], null);
  await undo();
  await check([shape], shape);
  await redo();
  await check([], null);
  await undo();
  await undo();
  await page.click(`[data-layer-select="${shape}"]`);
  await page.click('#lyr-del');
  await check([text], text);
  await undo();
  await check([text, shape], shape, initial);
  await page.click('#thm-add-rect');
  const [added] = await layers();
  await check([added, text, shape], added);
  await undo();
  await check([text, shape], shape, initial);
  await redo();
  await check([added, text, shape], added);
}

async function checkThumbnailDrag(page) {
  const canvas = page.locator('#thumb-canvas');
  const snapshot = () => canvas.evaluate(el => el.toDataURL());
  for (const end of ['pointercancel', 'lostpointercapture', 'pointerup']) {
    await canvas.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await canvas.boundingBox();
    const before = await snapshot();
    await page.mouse.move(x + width / 3, y + height / 3);
    await page.mouse.down();
    await page.mouse.move(x + width / 2, y + height / 2);
    const moved = await snapshot();
    assert.ok(moved !== before, 'the selected layer should move');
    if (end !== 'pointerup') await canvas.dispatchEvent(end, { pointerId: 1 });
    else await page.mouse.up();
    await page.mouse.move(x + width * 0.6, y + height * 0.6);
    assert.ok(await snapshot() === moved, `movement after ${end} changed the layer`);
    if (end !== 'pointerup') await page.mouse.up();
    await canvas.dispatchEvent('lostpointercapture', { pointerId: 1 });
    await page.click('#thm-undo');
    assert.ok(await snapshot() === before, `one undo should reverse the drag after ${end}`);
  }
}

async function checkLiveSubtitleStyle(page) {
  await page.click('#sub-add');
  const audio = await page.locator('#studio-audio-el').elementHandle();
  // A silent stream keeps the player running without an audio asset or device.
  await audio.evaluate(async el => {
    const context = new window.AudioContext();
    el.srcObject = context.createMediaStreamDestination().stream;
    el.muted = true;
    await context.resume();
    await el.play();
  });
  const preview = page.locator('#studio-sub-live');
  await page.fill('#sub-style-color', '#ff0000');
  assert.equal(await preview.evaluate(el => el.style.color), 'rgb(255, 0, 0)');
  await page.fill('#sub-style-bg', '#123456');
  assert.equal(await preview.evaluate(el => el.style.backgroundColor), 'rgba(18, 52, 86, 0.8)');
  await page.fill('#sub-style-size', '36');
  assert.equal(await preview.evaluate(el => el.style.fontSize), '36px');
  assert.ok(await audio.evaluate(el => el === document.querySelector('#studio-audio-el') && !el.paused));

  const [vtt] = await Promise.all([page.waitForEvent('download'), page.click('#sub-export-vtt')]);
  const styled = await readFile(await vtt.path(), 'utf8');
  assert.match(styled, /font-size: 36px;/);
  assert.match(styled, /color: #ff0000;/i);
  assert.match(styled, /background-color: #123456;/i);
  assert.equal(await exportSrt(page), '1\n00:00:00,000 --> 00:00:03,000\nNew subtitle line\n');
}

async function checkCueSplit(page) {
  await page.click('#sub-add');
  const cue = page.locator('[data-cue-text]');
  const split = page.locator('[data-cue-split]');
  for (const text of ['Hello', '電車が出発しました。', '  Hello  ', '   ']) {
    await cue.fill(text);
    await split.click();
    assert.equal(await cue.count(), 1);
    assert.equal(await cue.inputValue(), text);
    assert.match(await page.locator('#toast').innerText(), /two words/i);
    assert.equal(await exportSrt(page), `1\n00:00:00,000 --> 00:00:03,000\n${text.trim()}\n`);
  }
  await cue.fill('The last train left');
  await split.click();
  assert.equal(await exportSrt(page),
    '1\n00:00:00,000 --> 00:00:01,500\nThe last\n\n2\n00:00:01,500 --> 00:00:03,000\ntrain left\n');
}

async function checkCueImport(page) {
  const picker = page.locator('#sub-import-file');
  const cue = page.locator('[data-cue-text]').first();
  const upload = (name, text) => picker.setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
  const selection = () => cue.evaluate(el => [el.selectionStart, el.selectionEnd]);

  const draft = '1\n00:00:00,000 --> 00:00:02,000\nFirst\n\n2\n00:00:02,000 --> 00:00:04,000\nSecond\n';
  await upload('draft.srt', draft);
  await page.locator('#toast').filter({ hasText: 'Imported 2 subtitle' }).waitFor();
  await cue.fill('Unsaved line');
  const before = draft.replace('First', 'Unsaved line');
  await cue.focus();
  await cue.evaluate(el => el.setSelectionRange(2, 6));
  await upload('notes.txt', 'No timestamps here');
  await page.locator('#toast').filter({ hasText: /no subtitle cues/i }).waitFor();
  assert.equal(await page.locator('[data-cue-text]').count(), 2);
  assert.equal(await cue.inputValue(), 'Unsaved line');
  assert.deepEqual(await selection(), [2, 6]);
  assert.equal(await page.locator('[data-cue-end]').last().inputValue(), '00:00:04.000');

  const prefix = '1\n00:00:00,000 --> 00:00:01,000\nHi';
  await upload('captions.srt', Buffer.concat([Buffer.from(prefix), Buffer.from([0xff])]));
  await page.locator('#toast').filter({ hasText: /UTF-8|Imported 1 subtitle/ }).waitFor();
  assert.equal(await cue.inputValue(), 'Unsaved line');
  assert.match(await page.locator('#toast').innerText(), /UTF-8/);
  assert.equal(await picker.inputValue(), '');
  assert.equal(await page.locator('[data-cue-text]').count(), 2);
  assert.deepEqual(await selection(), [2, 6]);
  assert.equal(await exportSrt(page), before);

  const srt = `${prefix}\uFFFD\n`;
  await upload('captions.srt', srt);
  await page.locator('#toast').filter({ hasText: 'Imported 1 subtitle' }).waitFor();
  assert.equal(await exportSrt(page), srt);

  await upload('empty.vtt', 'WEBVTT\n\nNOTE no cues\n');
  await page.locator('#toast').filter({ hasText: /no subtitle cues/i }).waitFor();
  assert.equal(await exportSrt(page), srt);
  await upload('valid.vtt', 'WEBVTT\n\n00:00:07.125 --> 00:00:08.500\n日本語\n');
  await page.locator('#toast').filter({ hasText: 'Imported 1 subtitle' }).waitFor();
  assert.equal(await exportSrt(page), '1\n00:00:07,125 --> 00:00:08,500\n日本語\n');
}

async function checkCueOffsets(page) {
  const load = async (text, count) => {
    await page.locator('#sub-import-file').setInputFiles({ name: 'times.srt', mimeType: 'text/plain', buffer: Buffer.from(text) });
    await page.locator('#toast').filter({ hasText: `Imported ${count} subtitle` }).waitFor();
  };
  const times = () => page.locator('[data-cue-start], [data-cue-end]').evaluateAll(fields => fields.map(field => field.value));

  // The second cue blocks the entire shift, including the safe first cue.
  await load('1\n00:00:02,000 --> 00:00:03,000\nLater\n\n2\n00:00:00,100 --> 00:00:00,200\nEarly\n', 2);
  await page.click('#sub-offset-neg');
  assert.deepEqual(await times(), ['00:00:02.000', '00:00:03.000', '00:00:00.100', '00:00:00.200']);
  assert.match(await page.locator('#toast').innerText(), /Cue 2.*before zero/);

  await page.click('#sub-offset-btn');
  assert.deepEqual(await times(), ['00:00:02.500', '00:00:03.500', '00:00:00.600', '00:00:00.700']);

  // An exact move to zero must preserve the 100 ms duration.
  await load('1\n00:00:00,500 --> 00:00:00,600\nShort\n', 1);
  await page.click('#sub-offset-neg');
  assert.equal(await exportSrt(page), '1\n00:00:00,000 --> 00:00:00,100\nShort\n');
}

async function checkCuePlayback(page) {
  const draft = '1\n00:00:00,000 --> 00:00:01,000\nA\n\n2\n00:00:01,000 --> 00:00:02,000\nB\n\n3\n00:00:03,000 --> 00:00:04,000\nC\n';
  const preview = page.locator('#studio-sub-live');
  const seek = time => page.locator('#studio-audio-el').evaluate((audio, seconds) => {
    audio.currentTime = seconds;
    audio.dispatchEvent(new window.Event('timeupdate'));
  }, time);

  await seek(1);
  await page.locator('#sub-import-file').setInputFiles({ name: 'adjacent.srt', mimeType: 'text/plain', buffer: Buffer.from(draft) });
  await page.locator('#toast').filter({ hasText: 'Imported 3 subtitle' }).waitFor();
  assert.equal(await preview.textContent(), 'B');

  const empty = 'Live subtitle preview synced to playback';
  for (const [time, expected] of [[0.999, 'A'], [1, 'B'], [2, empty], [2.5, empty], [3, 'C'], [0.5, 'A']]) {
    await seek(time);
    assert.equal(await preview.textContent(), expected);
  }
  assert.equal(await exportSrt(page), draft);
}

async function checkScriptImport(page) {
  const body = page.locator('#scr-body');
  const count = page.locator('#scr-chars');
  const text = 'First\n\nSecond\n日本語';
  await page.locator('#scr-import-file').setInputFiles({
    name: 'paragraphs.txt', mimeType: 'text/plain', buffer: Buffer.from('First\r\n\r\nSecond\r日本語')
  });
  await page.locator('#toast').filter({ hasText: 'Imported paragraphs.txt' }).waitFor();
  assert.equal(await body.inputValue(), text);
  assert.equal(await count.textContent(), String([...text].length));

  const saved = page.waitForResponse(r => r.url().endsWith('/scripts') && r.request().method() === 'POST');
  await page.click('#scr-save-rev');
  const response = await saved;
  assert.ok(response.ok());
  assert.equal(response.request().postDataJSON().body, text);

  await page.locator('#toast').filter({ hasText: 'Saved script revision' }).waitFor();
  await body.fill(text + '!');
  assert.equal(await count.textContent(), String([...text].length + 1));
}

async function checkAutosave(page) {
  const key = 'yaa_script_draft_local_workspace';
  const drafts = '**/api/studio/drafts/**';
  const status = page.locator('#studio-save-status');
  const blockStorage = blocked => page.evaluate(block => {
    const storage = window.Storage.prototype;
    window.realSetItem ||= storage.setItem;
    storage.setItem = block ? () => { throw new window.DOMException('Blocked', 'SecurityError'); } : window.realSetItem;
  }, blocked);
  const original = await page.locator('#scr-body').inputValue();

  for (const [local, server, message, wizardMessage] of [
    [true, true, /^Draft autosaved /, 'Incomplete video draft saved.'],
    [true, false, /^Saved locally in browser$/, 'Saved draft locally in browser.'],
    [false, true, /^Saved on the server, not in this browser$/, 'Incomplete video draft saved.'],
    [false, false, /^Not saved\. Copy or download the script\.$/, 'Draft not saved.']
  ]) {
    await page.evaluate(name => window.localStorage.removeItem(name), key);
    await blockStorage(!local);
    if (!server) await page.route(drafts, route => route.abort());
    const text = `Draft with local ${local} and server ${server}`;
    await page.locator('#scr-body').fill(text);
    await status.filter({ hasText: message }).waitFor();
    assert.equal(await page.locator('#scr-body').inputValue(), text);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await status.evaluate(el => el.getBoundingClientRect().right <= window.innerWidth), 'the status should fit on a phone');
    await page.setViewportSize({ width: 1280, height: 720 });
    // The browser still asks before the tab is closed.
    assert.equal(await page.evaluate(() => window.dispatchEvent(new window.Event('beforeunload', { cancelable: true }))), false);

    await page.evaluate(() => document.querySelector('#wizard-save-draft').click());
    await page.locator('#toast').filter({ hasText: wizardMessage }).waitFor();

    await page.unroute(drafts);
    await blockStorage(false);
    const stored = await page.evaluate(name => JSON.parse(window.localStorage.getItem(name)), key);
    assert.equal(stored?.body, local ? text : undefined);
  }
  // The draft is still editable after the double failure, and a successful retry clears the message.
  await page.locator('#scr-body').fill(original);
  await status.filter({ hasText: /^Draft autosaved / }).waitFor();
  assert.doesNotMatch(await status.innerText(), /Not saved/);
}

async function checkCueTimingRefresh(page) {
  const badge = page.locator('#studio-panel-audio .panel').nth(1).locator('.panel-heading .status');
  const fixture = '1\n00:00:00,000 --> 00:00:03,000\nHello\n';
  await page.locator('#sub-import-file').setInputFiles({ name: 'timing.srt', mimeType: 'text/plain', buffer: Buffer.from(fixture) });
  await page.locator('#toast').filter({ hasText: 'Imported 1 subtitle' }).waitFor();
  assert.match(await badge.textContent(), /^Valid timing$/);

  const end = page.locator('[data-cue-end]');
  const text = page.locator('[data-cue-text]');
  await end.evaluate(el => { el.dataset.kept = 'yes'; });
  await end.fill('00:00:00.000');
  await end.blur();
  assert.equal(await end.getAttribute('data-kept'), 'yes');
  assert.match(await badge.textContent(), /timing issue/);
  assert.match(await page.locator('#studio-panel-audio .callout').innerText(), /invalid timestamps/);

  await end.fill('00:00:03.000');
  await end.blur();
  assert.match(await badge.textContent(), /^Valid timing$/);
  assert.equal(await page.locator('#studio-panel-audio .callout').count(), 0);

  await end.fill('00:00:00.100');
  await end.blur();
  await text.evaluate(el => { el.dataset.kept = 'yes'; el.focus(); });
  await text.fill('This caption is far too long for a tenth of a second');
  assert.equal(await text.getAttribute('data-kept'), 'yes');
  assert.equal(await text.evaluate(el => el === document.activeElement), true);
  assert.match(await badge.textContent(), /timing issue/);
  assert.match(await page.locator('#studio-panel-audio .callout').innerText(), /cps/);
  await text.fill('Hi');
  assert.equal(await text.getAttribute('data-kept'), 'yes');
  assert.equal(await text.evaluate(el => el === document.activeElement), true);
  assert.match(await badge.textContent(), /^Valid timing$/);
  assert.equal(await page.locator('#studio-panel-audio .callout').count(), 0);
}

async function check() {
  const origin = process.env.STUDIO_ACCEPTANCE_URL;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin + '/#studio');
    const text = 'Example مثال 日本語';
    await page.locator('#scr-body').fill(text);
    const saved = page.waitForResponse(r => r.url().endsWith('/scripts') && r.request().method() === 'POST');
    await page.click('#scr-save-rev');
    assert.ok((await saved).ok());
    await page.reload();
    await page.waitForFunction(value => document.querySelector('#scr-body')?.value === value, text);
    await checkScriptImport(page);
    await checkAutosave(page);
    for (const tab of ['script','thumbnails','assets','audio','exports','free']) {
      await page.click('[data-studio-tab="' + tab + '"]');
      await page.waitForSelector('#studio-panel-' + tab + '.active > *:visible');
      if (tab === 'thumbnails') {
        await checkThumbnailDrag(page);
        await checkLayerHistory(page);
      }
      if (tab === 'audio') {
        await checkCueSplit(page);
        await checkCueImport(page);
        await checkCueOffsets(page);
        await checkCueTimingRefresh(page);
      }
    }
    // Start playback with a seekable clock and a fresh page after the earlier export checks.
    for (const checkPreview of [checkCuePlayback, checkLiveSubtitleStyle]) {
      const previewPage = await browser.newPage();
      previewPage.on('pageerror', e => errors.push(e.message));
      await previewPage.goto(origin + '/#studio');
      await previewPage.click('[data-studio-tab="audio"]');
      await checkPreview(previewPage);
      await previewPage.close();
    }
    assert.deepEqual(errors, []);
    console.log('Creator Tools direct entry, Unicode revision reload and six tabs passed');
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
