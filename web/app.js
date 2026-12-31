import * as THREE from 'three';
import { boot, ready, fail, model, part, generate } from './lab.js';
import { bodies, fixtures, planets, presets } from './setup.js';
import { createScene } from './scene.js';
import { createChart } from './chart.js';
import { createImpactLayer } from './impacts.js';

const $ = s => document.querySelector(s);
const metrics = [['속력', 'm/s'], ['운동에너지(병진+회전)', 'J'], ['1/120초 동안 받은 충격량', 'N·s'], ['질량중심 높이', 'm']];
const width = 1 + bodies.length * 5;
const DECK = 0, SEESAW = 2, PLANK = 4;
const fixed = (v, n) => Number.isFinite(v) ? v.toFixed(n) : '–';

let lab, view, chart, effects, state, selected = null;
let playing = false, speed = 1, metric = 0, last = 0, still = 0, chartAt = 0, chartDirty = true;
let rows = [], pinned = [], pinnedTable = null, pinnedGravity = 0;
const objects = [], ghosts = [], arrows = [], labels = [], specs = [];
const plank = new THREE.Group();
const groups = {}, sources = {}, shapes = { [PLANK]: plank };   // groups는 배치, shapes는 Sculta 형상

/* ---------- 자료 읽기 ---------- */

async function loadBody(info, index) {
  const gltf = await model(info.id);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const points = [], attachments = [], motions = [], v = new THREE.Vector3();
  root.traverse(o => {
    const node = gltf.parser.associations.get(o)?.nodes;
    const motion = gltf.parser.json.nodes[node]?.extensions?.KHR_physics_rigid_bodies?.motion;
    if (motion) motions.push(motion.mass, ...v.fromArray(motion.centerOfMass).applyMatrix4(o.matrixWorld), ...motion.inertiaDiagonal);
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = true;
    let target = points;
    for (let p = o; p; p = p.parent) if (p.name.startsWith('sm_handle')) target = attachments;
    const position = o.geometry.attributes.position;
    for (let i = 0; i < position.count; i++) target.push(...v.fromBufferAttribute(position, i).applyMatrix4(o.matrixWorld));
  });
  return { index, info, root, points, motions, attachments };
}

function addBody({ index, info, root, points, motions, attachments }) {
  const [mass, x, y, z, r0, r1, error] = lab.AddModel(info.name, info.kind, points, motions, attachments);
  specs[index] = { mass, size: [x, y, z], r0, r1, error };
  const object = new THREE.Group();
  object.add(root);
  object.userData.item = { type: 'body', id: index };
  const ghost = root.clone();
  ghost.traverse(o => {
    if (o.isMesh) { o.castShadow = false; o.material = new THREE.MeshBasicMaterial({ color: info.color, transparent: true, opacity: .2, depthWrite: false }); }
  });
  const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, -1, 0), new THREE.Vector3(), 1, info.color, .07, .045);
  for (const o of arrow.children) { o.material.depthTest = false; o.renderOrder = 1; }   // 물체에 가려도 보인다
  ghost.visible = arrow.visible = false;
  objects[index] = object; ghosts[index] = ghost; arrows[index] = arrow;
  view.scene.add(object, ghost, arrow);
  view.targets.push(object);
  const label = document.createElement('div');
  label.style.setProperty('--c', info.color);
  label.innerHTML = `<b>${info.name}</b><span></span>`;
  $('#labels').append(label);
  labels[index] = label;
}

/* ---------- Sculta 장치 ---------- */

let building = Promise.resolve();
// 치수가 바뀐 장치만 Sculta로 다시 만든다. 배치는 변환만 바꾼다.
function buildFixtures() {
  return building = building.then(async () => {
    for (const kind of [DECK, 1, SEESAW, 3, PLANK]) {
      const code = lab.Script(kind);
      if (sources[kind] === code) continue;
      const made = await part(code);
      made.updateMatrixWorld(true);
      const points = [], v = new THREE.Vector3();
      made.traverse(o => {
        if (!o.isMesh) return;
        o.castShadow = o.receiveShadow = true;
        const p = o.geometry.attributes.position;
        for (let i = 0; i < p.count; i++) points.push(...v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld));
      });
      const holder = shapes[kind];
      holder.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
      holder.clear();
      holder.add(made);
      holder.userData.error = kind === DECK ? 0 : lab.Deviation(kind, points);
      sources[kind] = code;
    }
    placeFixtures();
    showEditorFit();
    view.touch();
  }).catch(fail);
}

function placeFixtures() {
  for (const kind of [1, 2, 3]) {
    const f = state.fixtures[kind], g = groups[kind];
    g.visible = f.on;
    g.position.set(f.x, 0, f.z);
    g.rotation.y = f.yaw * Math.PI / 180;
  }
  const s = state.fixtures[SEESAW];
  plank.position.y = s.p2;
  outline();
}

function outline() {
  view.select(selected && (selected.type === 'body' ? objects : groups)[selected.id]);
}

/* ---------- 실험 상태 ---------- */

// C#이 배치를 승인한 후에만 조작부·장면·기록을 갱신한다.
function setPlacement(item, change) {
  const data = entry(item);
  const p = change ? { ...data, ...change } : data;
  const limits = item.type === 'body'
    ? lab.SetBody(item.id, p.on, p.x, p.z, p.yaw, p.lay)
    : lab.SetFixture(item.id, p.on, p.x, p.z, p.yaw, p.p1, p.p2, p.p3);
  if (limits.length !== 6) {
    if (item.type === 'fixture' && change) effects.contact(item.id, limits);
    const names = [describe(item).name];
    for (let i = 0; i < limits.length; i += 4) names.push(describe({ type: item.type, id: limits[i] }).name);
    return `${names.join(' · ')} 위치가 겹칩니다.`;
  }
  if (change) Object.assign(data, change);
  [data.x, data.z, data.minX, data.maxX, data.minZ, data.maxZ] = limits;
}

function editPlacement(item, change, onCanvas = false) {
  const conflict = setPlacement(item, change);
  const warning = $('#placement-error');
  warning.hidden = !conflict || onCanvas;
  if (conflict) {
    if (onCanvas) say(`${conflict} 빈 곳으로 옮겨 주세요.`);
    else warning.textContent = conflict;
    return false;
  }
  effects.release();
  custom();
  apply();
  say('배치를 바꿔 처음 상태로 되돌렸습니다.');
  return true;
}

function apply() {
  pause();
  lab.SetHeight(state.height);
  lab.SetWorld(state.g, state.mu, state.e);
  if (selected) syncPosition();
  lab.Reset();
  rows = [...lab.Rows(0)];
  $('#planet-result').replaceChildren();
  buildFixtures();
  refresh();
}

function world() {
  lab.SetWorld(state.g, state.mu, state.e);
  $('#planet-result').replaceChildren();
  if (lab.Info()[2] === 1) lab.Reset();
  showWorld();
  refresh();
}

function play() {
  const [, cursor, count, limit] = lab.Info();
  if (cursor >= limit) return say('기록이 40초에 도달했습니다. 되감거나 초기화한 뒤 다시 시작하세요.');
  if (cursor < count - 1) say(`${lab.Info()[0].toFixed(3)}초부터 다시 계산합니다. 이후 기록은 새 결과로 바뀝니다.`);
  else say('');
  rows.length = (cursor + 1) * width;
  effects.clear();
  playing = true; still = 0; last = performance.now();
  $('#play').textContent = '일시정지';
}

function pause(message) {
  if (playing) lab.Hold();
  playing = false;
  $('#play').textContent = '시작';
  if (message) say(message);
}

function step() {
  pause();
  effects.clear();
  rows.length = (lab.Info()[1] + 1) * width;
  if (!lab.Step(1)) return say('기록이 40초에 도달했습니다.');
  collect();
  say(`1/120초 진행했습니다. 현재 ${lab.Info()[0].toFixed(3)}초입니다.`);
  refresh();
}

function seek(frame) {
  pause();
  effects.clear();
  lab.Seek(Math.round(frame));
  refresh();
}

function collect() {
  const fresh = lab.Rows(rows.length / width);
  for (const value of fresh) rows.push(value);
}

const say = text => { $('#notice').textContent = text; };

/* ---------- 화면 갱신 ---------- */

const point = new THREE.Vector3(), direction = new THREE.Vector3();

function place(list, pose) {
  list.forEach((o, i) => {
    const k = i * 8;
    o.visible = pose[k] === 1;
    if (!o.visible) return;
    o.position.set(pose[k + 1], pose[k + 2], pose[k + 3]);
    o.quaternion.set(pose[k + 4], pose[k + 5], pose[k + 6], pose[k + 7]);
  });
}

function refresh() {
  const info = lab.Info(), table = lab.Table(), pose = lab.Pose();
  place(objects, pose);
  plank.rotation.z = pose.at(-1);
  if (info[5]) place(ghosts, lab.PinnedPose()); else ghosts.forEach(g => { g.visible = false; });

  objects.forEach((o, i) => {
    const t = i * 14, moving = o.visible && table[t] > .05;
    arrows[i].visible = moving;
    if (!moving) return;
    direction.set(table[t + 11], table[t + 12], table[t + 13]).normalize();
    arrows[i].position.set(o.position.x, table[t + 3], o.position.z);
    arrows[i].setDirection(direction);
    arrows[i].setLength(.12 + table[t] * .09, .07, .045);
  });

  $('#clock').firstChild.data = info[0].toFixed(3);
  const planet = planets.find(p => p.g === info[4]);
  $('#gravity-badge').textContent = `${planet?.name ?? '직접 설정'} · ${info[4].toFixed(2)} m/s²` + (state.fixtures[SEESAW].on ? ` · 시소 ${Math.abs(info[6]).toFixed(1)}°` : '');
  const scrub = $('#scrub');
  scrub.max = info[2] - 1; scrub.value = info[1];
  scrub.setAttribute('aria-valuetext', `${info[0].toFixed(3)}초`);

  [...$('#table tbody').rows].forEach((row, i) => {
    const t = i * 14, on = state.bodies[i].on;
    row.hidden = !on;
    if (!on) return;
    const set = (n, text) => { row.cells[n].firstChild.data = text; };
    set(1, fixed(table[t], 3)); set(2, fixed(table[t + 1], 3)); set(3, fixed(table[t + 5], 3)); set(4, fixed(table[t + 4], 2));
    set(5, fixed(table[t + 7], 3)); set(6, fixed(table[t + 8], 3));
    row.cells[5].lastChild.textContent = pinnedTable && Number.isFinite(pinnedTable[t + 7]) ? `기준 ${pinnedTable[t + 7].toFixed(3)}` : '';
    labels[i].lastChild.textContent = `${table[t].toFixed(2)} m/s`;
  });
  if (selected?.type === 'body') outline();
  chartDirty = true;
  view.touch();
}

// 이름표가 겹치면 아래쪽 것부터 두고 나머지를 위로 민다.
function drawLabels() {
  const placed = [];
  objects.forEach((o, i) => {
    labels[i].hidden = !o.visible;
    if (!o.visible) return;
    point.setFromMatrixPosition(o.matrixWorld);
    point.y += state.bodies[i].lay ? specs[i].size[0] / 2 + .05 : specs[i].size[1] + .05;
    const at = view.project(point);
    labels[i].hidden = !at.visible;
    if (at.visible) placed.push({ ...at, el: labels[i], w: labels[i].offsetWidth, h: labels[i].offsetHeight + 3 });
  });
  placed.sort((a, b) => b.y - a.y).forEach((p, i) => {
    for (const q of placed.slice(0, i)) if (Math.abs(p.x - q.x) < (p.w + q.w) / 2 && p.y > q.y - q.h) p.y = q.y - q.h;
    p.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -100%)`;
  });
}

const triangles = $('#triangles'), drawCalls = $('#draw-calls');
const countFormat = new Intl.NumberFormat('ko-KR');

// Three.js r188은 그림자 패스 직전에 통계를 초기화한다.
function showStats() {
  const stats = view.stats, name = `${view.renderer} · WebGL 2`;
  if ($('#renderer').textContent !== name) $('#renderer').textContent = name;
  if (stats.triangles !== Number(triangles.value)) {
    triangles.value = stats.triangles;
    triangles.textContent = countFormat.format(stats.triangles);
  }
  if (stats.calls !== Number(drawCalls.value)) {
    drawCalls.value = stats.calls;
    drawCalls.textContent = countFormat.format(stats.calls);
  }
}

function drawChart() {
  const log = $('#log').checked;
  chart.draw({ rows, width, pinned, metric, log, time: lab.Info()[0], on: bodies.map((_, i) => i).filter(i => state.bodies[i].on) });
  $('#axis').textContent = `${metrics[metric][0]} (${metrics[metric][1]})${pinned.length ? ' · 점선은 기준 기록' : ''}`;
  chartDirty = false;
}

function frame(now) {
  requestAnimationFrame(frame);
  if (playing) {
    const seconds = Math.min(.1, (now - last) / 1000) * speed;
    last = now;
    if (lab.Advance(seconds)) {
      collect();
      const [, cursor, , limit] = lab.Info(), table = lab.Table();
      const quiet = state.bodies.every((b, i) => !b.on || (table[i * 14] < .004 && table[i * 14 + 1] < 1e-4 && table[i * 14 + 7] > 0));
      still = quiet ? still + seconds : 0;
      if (cursor >= limit) pause('기록이 40초에 도달해 멈췄습니다. 막대를 움직여 되돌아볼 수 있습니다.');
      else if (still > .6) pause('모든 물체가 멈췄습니다. 막대나 그래프를 움직여 되돌아보세요.');
    }
    refresh();
  }
  const rendered = view.render();
  effects.render(now, rendered ? lab.VisibleImpacts() : null);
  if (rendered) {
    drawLabels();
    showStats();
  }
  if (chartDirty && (!playing || now - chartAt > 60)) { chartAt = now; drawChart(); }
}

/* ---------- 조작부 ---------- */

const press = (root, test) => root.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', test(b)));

function showWorld() {
  for (const [id, key, digits, unit] of [['g', 'g', 2, ' m/s²'], ['mu', 'mu', 2, ''], ['e', 'e', 2, ''], ['h', 'height', 2, ' m']]) {
    $(`#${id}`).value = state[key];
    $(`#${id}-out`).textContent = state[key].toFixed(digits) + unit;
  }
  const planet = planets.find(p => p.g === state.g);
  press($('#planets'), b => b.dataset.planet === (planet?.id ?? ''));
  view.theme(planet ?? { sky: 0x15131f, floor: 0x211f2e, light: 0xf0ecff });
  press($('#speed'), b => +b.dataset.speed === speed);
}

function usePreset(index) {
  effects.clear();
  const p = structuredClone(presets[index]);
  state = { ...p, g: state?.g ?? planets[0].g };
  speed = p.speed;
  press($('#presets'), b => +b.dataset.preset === index);
  select(null);
  showWorld();
  lab.ClearLayout();
  for (const item of items) {
    const conflict = setPlacement(item);
    if (conflict) throw new Error(`${p.name}: ${conflict}`);
  }
  showItems();
  apply();
  say('물체나 장치를 끌어 옮기고 시작을 누르세요.');
}

const custom = () => press($('#presets'), () => false);
const entry = item => (item.type === 'body' ? state.bodies : state.fixtures)[item.id];
const describe = item => (item.type === 'body' ? bodies : fixtures)[item.id];

const items = [...bodies.map((_, id) => ({ type: 'body', id })), ...Object.keys(fixtures).map(id => ({ type: 'fixture', id: +id }))];

function showItems() {
  $('#items').replaceChildren(...items.map(item => {
    const { name, color } = describe(item);
    const el = document.createElement('div');
    el.className = 'item';
    el.style.setProperty('--c', color);
    el.dataset.key = item.type + item.id;
    el.innerHTML = `<input type="checkbox" aria-label="${name} 사용"><button>${name}</button>`;
    const [box, button] = el.children;
    box.checked = entry(item).on;
    box.onchange = () => {
      select(item);
      const accepted = editPlacement(item, { on: box.checked });
      box.checked = entry(item).on;
      if (accepted && !box.checked) select(null);
    };
    button.onclick = () => select(item);
    return el;
  }));
  markItems();
}

const markItems = () => $('#items').childNodes.forEach(el => { el.dataset.selected = !!selected && el.dataset.key === selected.type + selected.id; });

function select(item) {
  effects.release();
  selected = item;
  markItems();
  outline();
  showEditor();
}

function syncPosition() {
  const data = entry(selected);
  for (const axis of ['x', 'z']) {
    const input = $(`#editor input[data-key="${axis}"]`);
    input.min = axis === 'x' ? data.minX : data.minZ;
    input.max = axis === 'x' ? data.maxX : data.maxZ;
    input.value = data[axis];
    input.previousElementSibling.textContent = `${data[axis].toFixed(2)} m`;
  }
}

function showEditor() {
  const root = $('#editor');
  if (!selected) { root.innerHTML = '<p class="hint">이름을 누르면 위치와 치수를 바꿀 수 있습니다.</p>'; return; }
  const item = selected, data = entry(item), info = describe(item);
  root.innerHTML = `<h3>${info.name}</h3>
    <div class="editor-info hint">
      <p id="placement-error" role="status" hidden></p>
      <p id="fit"></p>
    </div>`;
  const fields = [...(info.fields ?? []),
    { key: 'x', label: '좌우 위치', min: data.minX, max: data.maxX, step: .01, unit: 'm' },
    { key: 'z', label: '앞뒤 위치', min: data.minZ, max: data.maxZ, step: .01, unit: 'm' },
    { key: 'yaw', label: '방향', min: -180, max: 180, step: 5, unit: '°' }];
  for (const f of fields) {
    const label = document.createElement('label');
    label.className = 'field';
    if (f.options) {
      label.innerHTML = `<span>${f.label}</span><select>${f.options.map((o, i) => `<option value="${i}">${o}</option>`).join('')}</select>`;
    } else {
      label.innerHTML = `<span>${f.label}</span><output></output><input type="range" min="${f.min}" max="${f.max}" step="${f.step}">`;
    }
    const input = label.lastChild, output = label.querySelector('output');
    input.dataset.key = f.key;
    input.value = data[f.key];
    const show = () => { if (output) output.textContent = `${data[f.key].toFixed(f.step < 1 ? 2 : 0)} ${f.unit}`; };
    input.oninput = () => {
      editPlacement(item, { [f.key]: +input.value });
      input.value = data[f.key];
      show();
    };
    show();
    root.append(label);
  }
  const row = document.createElement('div');
  row.className = 'row';
  if (item.type === 'body') {
    if (info.kind !== 'sphere') {
      row.innerHTML = '<label class="check"><input type="checkbox"> 눕혀 놓기</label>';
      const box = row.querySelector('input');
      box.checked = data.lay;
      box.onchange = () => {
        editPlacement(item, { lay: box.checked });
        box.checked = data.lay;
      };
    }
  } else {
    row.innerHTML = '<button data-format="glb">GLB 저장</button><button data-format="stl">STL 저장</button>';
    row.onclick = e => {
      const format = e.target.dataset.format;
      if (!format) return;
      const code = lab.Script(item.id) + (item.id === SEESAW ? `\n${lab.Script(PLANK).replaceAll(' | mat(', ` | move(0, 0, ${data.p2}) | mat(`)}` : '');
      download(generate(code, format).bytes, `${info.name}.${format}`, 'application/octet-stream');
    };
  }
  root.append(row);
  showEditorFit();
}

function showEditorFit() {
  const fit = $('#fit');
  if (!fit || !selected) return;
  if (selected.type === 'fixture') {
    fit.textContent = `Sculta 형상과 충돌체 차이 최대 ${shapes[selected.id].userData.error.toFixed(1)} mm`;
    return;
  }
  const s = specs[selected.id];
  const mass = s.mass < 1 ? `${(s.mass * 1000).toFixed(1)} g` : `${s.mass.toFixed(2)} kg`;
  fit.textContent = `${mass} · ${s.size.map(v => (v * 100).toFixed(1)).join(' × ')} cm · ${bodies[selected.id].shape} 충돌체`;
}

function download(data, name, type) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function comparePlanets() {
  const results = planets.map(p => ({ ...p, values: lab.Compare(p.g) }));
  const longest = Math.max(...results.flatMap(r => bodies.map((_, i) => r.values[i * 3] || 0)));
  $('#planet-result').replaceChildren(...bodies.flatMap((b, i) => {
    if (!state.bodies[i].on) return [];
    const lane = document.createElement('div');
    lane.className = 'lane';
    lane.style.setProperty('--c', b.color);
    lane.innerHTML = `<strong><i class="dot"></i>${b.name}</strong><div class="bars">${results.map(r => {
      const [time, theory, impact] = r.values.slice(i * 3, i * 3 + 3);
      return `<div class="bar" data-planet="${r.id}" data-time="${time}" data-theory="${theory}"><span>${r.name}</span><i style="width:${(time || 0) / longest * 100}%"></i><span>${fixed(time, 3)}초 · ${fixed(impact, 2)} m/s</span></div>`;
    }).join('')}</div>`;
    return [lane];
  }));
}

function bind() {
  $('#presets').innerHTML = presets.map((p, i) => `<button data-preset="${i}">${p.name}</button>`).join('');
  $('#presets').onclick = e => { if (e.target.dataset.preset) usePreset(+e.target.dataset.preset); };
  $('#planets').innerHTML = planets.map(p => `<button data-planet="${p.id}">${p.name}</button>`).join('') + '<button data-planet="">직접</button>';
  $('#planets').onclick = e => {
    if (e.target.dataset.planet === undefined) return;
    const planet = planets.find(p => p.id === e.target.dataset.planet);
    if (!planet) { $('#g').focus(); return say('중력 가속도 막대로 0~25 m/s²를 직접 고르세요.'); }
    state.g = planet.g;
    world();
  };
  for (const [id, key] of [['g', 'g'], ['mu', 'mu'], ['e', 'e']]) $(`#${id}`).oninput = e => { state[key] = +e.target.value; world(); };
  $('#h').oninput = e => { state.height = +e.target.value; custom(); showWorld(); apply(); };
  $('#speed').onclick = e => { if (e.target.dataset.speed) { speed = +e.target.dataset.speed; showWorld(); } };
  $('.views').onclick = e => { if (e.target.dataset.view) view.view(e.target.dataset.view); };
  $('#metric').onclick = e => {
    if (!e.target.dataset.metric) return;
    metric = +e.target.dataset.metric;
    press($('#metric'), b => +b.dataset.metric === metric);
    chartDirty = true;
  };
  press($('#metric'), b => b.dataset.metric === '0');
  $('#log').onchange = () => { chartDirty = true; };
  $('#play').onclick = () => playing ? pause('일시정지했습니다. 막대를 움직이면 지난 기록을 볼 수 있습니다.') : play();
  $('#step').onclick = step;
  $('#reset').onclick = () => { effects.clear(); apply(); say('처음 배치로 돌아왔습니다.'); };
  $('#scrub').oninput = e => seek(+e.target.value);
  $('#pin').onclick = () => {
    if (pinned.length) { lab.Unpin(); pinned = []; pinnedTable = null; say('기준 기록을 지웠습니다.'); }
    else {
      const [, cursor, count] = lab.Info();
      if (count < 2) return say('먼저 실험을 시작해 기록을 만드세요.');
      lab.Pin();
      pinned = lab.PinnedRows();
      lab.Seek(count - 1); pinnedTable = lab.Table(); pinnedGravity = lab.Info()[4]; lab.Seek(cursor);
      say(`${planets.find(p => p.g === pinnedGravity)?.name ?? `${pinnedGravity.toFixed(2)} m/s²`} 기록을 기준으로 고정했습니다. 조건을 바꿔 다시 실행하면 점선과 반투명 물체로 비교합니다.`);
    }
    $('#pin').textContent = pinned.length ? '기준 지우기' : '기준으로 고정';
    refresh();
  };
  $('#csv').onclick = () => download('\ufeff' + lab.Csv(), '물리-실험-기록.csv', 'text/csv');
  $('#compare').onclick = comparePlanets;
  new ResizeObserver(() => { chartDirty = true; }).observe($('#chart'));

  $('#editor').addEventListener('pointerdown', effects.release);
  addEventListener('keydown', e => {
    if (!e.repeat) effects.release();
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input, select, summary, a')) return;
    const onView = e.target === $('#view');
    if (e.code === 'Space' && !e.target.matches('button')) $('#play').click();
    else if (e.key === '.') step();
    else if (e.key === ',') seek(lab.Info()[1] - 1);
    else if (e.code === 'KeyR') $('#reset').click();
    else if (onView && selected && e.key.startsWith('Arrow')) {
      const data = entry(selected);
      if (e.key === 'ArrowLeft') move(selected, data.x - .05, data.z);
      if (e.key === 'ArrowRight') move(selected, data.x + .05, data.z);
      if (e.key === 'ArrowUp') move(selected, data.x, data.z - .05);
      if (e.key === 'ArrowDown') move(selected, data.x, data.z + .05);
    } else return;
    e.preventDefault();
  });
}

function move(item, x, z) {
  editPlacement(item, { x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100 }, true);
}

try {
  const { exports } = await boot();
  lab = exports.Lab;
  let origin;
  view = createScene($('#view'), {
    pick: select,
    drag(item, dx, dz, first) {
      const data = entry(item);
      if (first) origin = { x: data.x, z: data.z };
      move(item, origin.x + dx, origin.z + dz);
    }
  });
  effects = createImpactLayer($('#impacts'), view.project);
  chart = createChart($('#chart'), bodies.map(b => b.color), time => seek(time * 120));
  for (const kind of [DECK, 1, 2, 3]) {
    groups[kind] = new THREE.Group();
    groups[kind].add(shapes[kind] = new THREE.Group());
    view.scene.add(groups[kind]);
    if (kind === DECK) continue;
    groups[kind].userData.item = { type: 'fixture', id: kind };
    view.targets.push(groups[kind]);
  }
  groups[SEESAW].add(plank);
  (await Promise.all(bodies.map(loadBody))).forEach(addBody);
  $('#table tbody').innerHTML = bodies.map((b, i) => `<tr style="--c:${b.color}"><td><i class="dot"></i>${b.name}<small>${(specs[i].mass * 1000).toFixed(0)} g</small></td>${'<td>–<small></small></td>'.repeat(6)}</tr>`).join('');
  $('#fits').textContent = `모형 정점이 충돌체 밖으로 나온 최대 거리: ${bodies.map((b, i) => `${b.name} ${specs[i].error.toFixed(1)} mm`).join(', ')}.`;
  bind();
  usePreset(0);
  await building;
  view.render(); drawLabels(); showStats(); drawChart();
  $('#render-info').hidden = false;
  for (const id of ['play', 'step', 'reset', 'scrub']) $(`#${id}`).disabled = false;
  requestAnimationFrame(frame);
  if (document.body.dataset.state !== 'error') ready('실험 준비 완료');
} catch (error) {
  fail(error);
}
