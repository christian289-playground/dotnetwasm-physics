import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verify } from './browser.mjs';

const near = (actual, expected, tolerance, what) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} (기대 ${expected} ± ${tolerance})`);

await verify(async (page, checkPage) => {
  const clock = async () => parseFloat(await page.textContent('#clock'));
  const cell = async (row, n) => Number(await page.evaluate(([r, c]) => document.querySelectorAll('#table tbody tr')[r].cells[c].firstChild.data, [row, n]));
  const slide = (selector, value) => page.locator(selector).evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, String(value));
  const runUntil = async time => {
    await page.click('#play');
    await page.waitForFunction(t => parseFloat(document.querySelector('#clock').textContent) >= t, time, { timeout: 90000 });
    await page.click('#play');
  };
  const save = async selector => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
    return readFile(await file.path());
  };

  // 같은 높이에서 떨어뜨리면 질량과 상관없이 √(2h/g)에 닿는다.
  await page.click('[data-preset="1"]');
  await page.click('[data-speed="1"]');
  await runUntil(1);
  for (let i = 0; i < 5; i++) {
    near(await cell(i, 5), Math.sqrt(2 * 1.5 / 9.80665), .003, `지구 낙하 시간 ${i}`);
    assert.ok(await cell(i, 3) > 0, '충격량이 기록되지 않음');
  }

  // 기록을 되감아 다시 계산하면 같은 시각에 같은 값이 나온다.
  await page.click('#play');
  await page.waitForFunction(() => +document.querySelector('#scrub').max >= 150, null, { timeout: 60000 });
  await page.click('#play');
  await slide('#scrub', 150);
  const before = await page.textContent('#table tbody');
  await slide('#scrub', 40);
  near(await clock(), 40 / 120, .001, '되감은 시각');
  near(await cell(0, 1), 9.80665 / 3, .001, '되감은 속력');
  assert.equal(await page.textContent('#play'), '시작');
  for (let i = 40; i < 150; i++) await page.click('#step');
  assert.equal(await page.getAttribute('#scrub', 'max'), '150', '이후 기록이 새 결과로 바뀌지 않음');
  assert.equal(await page.textContent('#table tbody'), before, '되감기 후 재개 결과가 다름');

  // 기준 기록과 다른 중력 비교
  await page.click('#pin');
  await page.click('[data-planet="moon"]');
  await page.click('#reset');
  await runUntil(1.6);
  near(await cell(0, 5), Math.sqrt(2 * 1.5 / 1.62), .003, '달 낙하 시간');
  assert.match(await page.locator('#table tbody tr').first().textContent(), /기준 0\.55/);
  await page.click('#compare');
  const bars = await page.locator('.bar').evaluateAll(all => all.map(b => ({ ...b.dataset })));
  assert.equal(bars.length, 15);
  for (const { planet, time, theory } of bars) {
    near(+time, Math.sqrt(3 / { earth: 9.80665, moon: 1.62, mars: 3.72076 }[planet]), .003, planet);
    near(+time, +theory, .001, `${planet} 이론값`);
  }
  const csv = (await save('#csv')).toString('utf8').trim().split('\n');
  assert.equal(csv[0].split(',').length, 27);
  assert.equal(csv.length, Number(await page.getAttribute('#scrub', 'max')) + 2);

  // 느린 재생은 실제 시간보다 천천히 흐른다.
  await page.click('#reset');
  await page.click('[data-speed="0.1"]');
  const started = Date.now();
  await page.click('#play');
  await page.waitForTimeout(2500);
  await page.click('#play');
  const slow = await clock();
  assert.ok(slow > .01 && slow <= (Date.now() - started) / 1000 * .1 + .02, `느린 재생 ${slow}`);

  // 마찰이 없으면 경사로에서 빨라지고, 치수를 바꾸면 Sculta가 새 형상을 만든다.
  await page.click('[data-planet="earth"]');
  await page.click('[data-preset="2"]');
  await page.click('[data-key="fixture1"] button');
  await page.waitForFunction(() => /차이 최대 \d/.test(document.querySelector('#fit').textContent));
  const ramp = await save('[data-format="glb"]');
  assert.equal(ramp.toString('ascii', 0, 4), 'glTF');
  const outcome = async () => { await page.click('#reset'); await runUntil(1.1); return cell(0, 1); };
  await slide('#e', 0);
  const rough = await outcome();
  await slide('#mu', 0);
  const smooth = await outcome();
  assert.ok(smooth > rough * 1.1, `마찰 비교 ${rough} → ${smooth}`);
  await slide('#editor input[data-key="p2"]', 30);
  await page.waitForFunction(() => document.querySelector('#clock').textContent.startsWith('0.000'));
  const steep = await save('[data-format="glb"]');
  assert.notDeepEqual(steep, ramp);
  assert.ok((await save('[data-format="stl"]')).length > 500);

  await page.click('[data-preset="0"]');
  for (const kind of [1, 2, 3]) {
    await page.click(`[data-key="fixture${kind}"] button`);
    const gap = parseFloat((await page.textContent('#fit')).split('최대')[1]);
    assert.ok(gap < 1.5, `장치 ${kind} 형상과 충돌체 차이 ${gap} mm`);
  }

  // 장면에서 물체를 끌면 배치가 바뀌고 시각 0에서 다시 시작한다.
  await page.click('[data-key="body4"] button');
  const from = Number(await page.inputValue('#editor input[data-key="x"]'));
  const grab = await page.evaluate(() => {
    scrollTo(0, 0);
    const box = document.querySelectorAll('#labels div')[4].getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.bottom + 40 };
  });
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x - 40, grab.y, { steps: 4 });
  await page.mouse.up();
  assert.ok(Number(await page.inputValue('#editor input[data-key="x"]')) < from - .05, '끌어 옮긴 위치가 반영되지 않음');

  // 무거운 양동이 쪽으로 시소가 기운다.
  await page.click('[data-preset="3"]');
  await page.click('[data-speed="1"]');
  await runUntil(1.5);
  const tilt = Number((await page.textContent('#gravity-badge')).match(/시소 ([\d.]+)/)[1]);
  assert.ok(tilt > 5, `시소 각도 ${tilt}`);

  // 휴대폰 폭에서도 처음부터 실험할 수 있다.
  await page.setViewportSize({ width: 390, height: 820 });
  await page.reload();
  await checkPage();
  await page.setViewportSize({ width: 390, height: 820 });
  await runUntil(.4);
  assert.ok(await cell(4, 1) > 0);
});
