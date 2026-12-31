import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verify } from './browser.mjs';
import { compareRenderers } from './renderers.mjs';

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

  // 장치를 빼면 마지막 프레임의 실제 작업량도 줄어야 한다.
  const renderCounts = () => page.locator('#render-info data').evaluateAll(items =>
    items.map(item => Number(item.textContent.replaceAll(',', ''))));
  const [triangles, calls] = await renderCounts();
  await compareRenderers(page, '.viewport', { sample: renderCounts });

  await page.click('[data-preset="1"]');
  await page.waitForFunction(previous => Number(document.querySelector('#triangles').value) < previous, triangles);
  const [dropTriangles, dropCalls] = await renderCounts();
  assert.ok(dropTriangles > 0 && dropTriangles < triangles, '장치 제거 후 삼각형 수');
  assert.ok(dropCalls > 0 && dropCalls < calls, '장치 제거 후 그리기 호출 수');

  // 투명한 효과 레이어에서 서로 떨어진 발광 구간을 센다.
  const flashes = async () => {
    return page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      const canvas = document.querySelector('#impacts');
      const { width, height } = canvas;
      const rgba = canvas.getContext('2d').getImageData(0, 0, width, height).data;
      const bands = [];
      let last = -2;
      for (let x = 0; x < width; x++) {
        for (let p = x * 4 + 3; p < rgba.length; p += width * 4) {
          if (rgba[p] < 40) continue;
          if (x > last + 1) bands.push([x, x]);
          bands.at(-1)[1] = last = x;
          break;
        }
      }
      return bands;
    });
  };

  const impactFrame = async frame => {
    await slide('#scrub', frame);
    // 시각은 입력과 함께 바뀌지만 캔버스는 다음 렌더링에서 갱신된다.
    // 해당 그리기를 마친 뒤 다음 프레임에서 픽셀을 읽고 원본 충돌 자료도 함께 비교한다.
    const sample = await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      const runtime = globalThis.getDotnetRuntime(0);
      const { Lab } = await runtime.getAssemblyExports(runtime.getConfig().mainAssemblyName);
      return { cursor: Lab.Info()[1], hits: Array.from(Lab.VisibleImpacts()) };
    });
    assert.equal(sample.cursor, frame, '기록 탐색 위치');
    return { hits: sample.hits, bands: await flashes() };
  };

  // 같은 높이에서 떨어뜨리면 질량과 상관없이 √(2h/g)에 닿는다.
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
  await page.click('[data-view="top"]');
  assert.deepEqual(await impactFrame(65), { hits: [], bands: [] }, '실제 접촉 전에 효과가 나타남');
  const simultaneous = await impactFrame(67);
  assert.equal(simultaneous.hits.length, 5 * 5, '접촉 다섯 곳의 좌표·충격량·진행률');
  assert.equal(simultaneous.bands.length, 5, '다섯 물체가 동시에 바닥에 닿으면 다섯 곳에서 빛남');
  assert.deepEqual(await impactFrame(110), { hits: [], bands: [] }, '효과가 사라지지 않음');
  assert.deepEqual(await impactFrame(67), simultaneous, '되감으면 같은 위치와 크기로 표시');
  await slide('#scrub', 150);
  const before = await page.textContent('#table tbody');
  await slide('#scrub', 40);
  near(await clock(), 40 / 120, .001, '되감은 시각');
  near(await cell(0, 1), 9.80665 / 3, .001, '되감은 속력');
  assert.equal(await page.textContent('#play'), '시작');
  for (let i = 40; i < 150; i++) await page.click('#step');
  assert.equal(await page.getAttribute('#scrub', 'max'), '150', '이후 기록이 새 결과로 바뀌지 않음');
  assert.equal(await page.textContent('#table tbody'), before, '되감기 후 재개 결과가 다름');
  assert.deepEqual(await impactFrame(67), simultaneous, '재개한 기록에 과거 효과가 중복되거나 누락됨');
  await slide('#scrub', 150);
  await page.click('[data-view="all"]');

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

  const field = key => `#editor input[data-key="${key}"]`;
  const position = async key => Number(await page.inputValue(field(key)));
  const toggle = key => page.locator(`[data-key="${key}"] input`);

  // 같은 자리에 물체를 포개지 않는다. 거부한 편집은 기록을 지우거나 다른 물체를 들어 올리지 않는다.
  await page.click('[data-preset="1"]');
  await page.click('[data-key="body0"] button');
  await page.click('#step');
  const time = await clock(), startX = await position('x');
  await slide(field('x'), .6);
  assert.equal(await position('x'), startX, '음료 캔과 겹치는 위치 거부');
  assert.equal(await clock(), time, '거부한 입력이 기록을 초기화함');
  assert.match(await page.textContent('#placement-error'), /음료 캔/);
  await toggle('body1').uncheck();
  await page.click('[data-key="body0"] button');
  await slide(field('x'), .6);
  assert.equal(await position('x'), .6, '비활성 물체가 이동을 막음');
  await toggle('body1').click();
  assert.equal(await toggle('body1').isChecked(), false, '겹친 상태로 다시 켜짐');
  await page.click('[data-key="body4"] button');
  await slide(field('x'), -.98);
  await slide(field('yaw'), 45);
  assert.equal(await position('x'), -.98);
  assert.equal(await position('yaw'), 0, '회전한 상자가 드럼에 겹침');

  // 실험 시계가 정지해 있어도 배치 접촉은 잠깐 빛나고 스스로 사라진다.
  const placementFlash = async pair => {
    const bands = await flashes();
    assert.ok(bands.length > 0, `${pair} 접촉 효과 누락`);
    await page.waitForFunction(() => {
      const c = document.querySelector('#impacts');
      return !c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v);
    });
    assert.equal(await clock(), 0, '배치 효과가 실험 시간을 진행시킴');
  };

  // 경사로와 말뚝 사이에 여유가 있을 때만 변경한다.
  await page.click('[data-preset="0"]');
  await page.click('[data-key="fixture1"] button');
  await slide(field('x'), -.45);
  assert.equal(await position('x'), -.45);
  assert.deepEqual(await flashes(), [], '빈 곳에 장치를 옮길 때 효과가 나타남');
  await slide(field('p1'), 2.2);
  await placementFlash('경사로·장애물');
  assert.equal(await position('p1'), 1.5, '경사로 길이 변경으로 말뚝 침범');
  await slide(field('x'), .75);
  assert.deepEqual(await flashes(), [], '같은 장치에 계속 밀어 붙일 때 효과가 반복됨');
  await slide(field('x'), -.5);
  await slide(field('x'), .75);
  await placementFlash('경사로·장애물 재접촉');
  assert.equal(await position('x'), -.5, '말뚝 위에 경사로가 배치됨');
  assert.match(await page.textContent('#placement-error'), /장애물/);
  await toggle('fixture3').uncheck();
  await page.click('[data-key="fixture2"] button');
  await slide(field('z'), -.48);
  await placementFlash('시소·경사로');
  assert.equal(await position('z'), .55, '받침이 떨어져 있어도 시소 판이 경사로에 겹침');
  await toggle('fixture3').check();
  await slide(field('z'), .55);
  await placementFlash('장애물·시소');
  assert.equal(await position('z'), -.55, '시소 위에 장애물이 배치됨');
  await toggle('fixture3').uncheck();
  await toggle('fixture2').uncheck();

  // 장치를 하나씩 놓고 레일 안쪽(좌우 2.16 m, 앞뒤 1.26 m)과의 간격을 검사한다.
  const atEdge = async (key, sign, halfSize) => {
    const gap = (key === 'x' ? 2.16 : 1.26) - sign * await position(key) - halfSize;
    assert.ok(gap >= -1e-6 && gap < .015, `${key} 방향 테두리와의 간격: ${gap} m`);
  };
  await page.click('[data-key="fixture1"] button');
  await page.press(field('x'), 'End');
  await page.press(field('z'), 'Home');
  await atEdge('x', 1, .75);
  await atEdge('z', -1, .45);
  await slide(field('p1'), 2.2);
  await atEdge('x', 1, 1.1);
  await slide(field('yaw'), 45);
  await atEdge('z', -1, (1.1 + .45) / Math.SQRT2);
  await page.focus('#view');
  await page.keyboard.press('ArrowUp');
  await atEdge('z', -1, (1.1 + .45) / Math.SQRT2);

  await toggle('fixture1').uncheck();
  await toggle('fixture2').check();
  await slide(field('yaw'), 90);
  await page.press(field('z'), 'End');
  await atEdge('z', 1, .8);
  await toggle('fixture2').uncheck();
  await toggle('fixture3').check();
  await page.selectOption('#editor select', '2');
  await page.press(field('x'), 'Home');
  await slide(field('p2'), 6);
  await atEdge('x', -1, .95);

  await page.click('[data-key="body4"] button');
  // 양동이가 있는 줄부터 벗어난 뒤 오른쪽 모서리로 옮긴다.
  await page.press(field('z'), 'Home');
  await page.press(field('x'), 'End');
  await slide(field('yaw'), 45);
  // 69.9 × 52.1 cm 상자의 대각 투영과 질량중심 오프셋(약 2 mm).
  near(await position('x'), 2.16 - .61 / Math.SQRT2, .015, '회전한 상자 옆면');
  near(await position('z'), -1.26 + .61 / Math.SQRT2, .015, '회전한 상자 앞면');

  // 3 m에서 경사로에 튕긴 공은 낮은 레일보다 높은 곳에서 오른쪽 벽에 부딪혀 돌아온다.
  await page.click('[data-preset="2"]');
  await page.uncheck('[data-key="body1"] input');
  await page.uncheck('[data-key="body2"] input');
  await slide('#h', 3);
  await slide('#mu', 0);
  await slide('#e', .9);
  await page.click('[data-view="top"]');
  await runUntil(1.9);
  const ballX = async frame => {
    await slide('#scrub', frame);
    return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
      const label = document.querySelector('#labels div').getBoundingClientRect();
      const view = document.querySelector('#view').getBoundingClientRect();
      resolve((label.x + label.width / 2 - view.x) / view.width);
    })));
  };
  // 위에서 보면 같은 바닥 위치의 공은 높이가 달라져도 옆으로 밀려 보이지 않는다.
  near(await ballX(60), await ballX(0), .001, '수직 낙하 중 평면도 위치');
  const outbound = await ballX(182), returning = await ballX(222);
  assert.ok(outbound > .75 && returning < outbound - .08, `오른쪽 벽 반사: ${outbound} → ${returning}`);
  await page.click('[data-view="all"]');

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
