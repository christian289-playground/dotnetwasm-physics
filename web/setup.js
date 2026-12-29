// 물체와 장치의 목록, 조절 범위, 준비된 배치. 계산은 모두 C#(src/)이 한다.
export const bodies = [
  { id: 'misc_golfBall_a01', name: '골프공', kind: 'sphere', shape: '구', color: '#f1ecff' },
  { id: 'food_beverage_can_n01', name: '음료 캔', kind: 'cylinder', shape: '원통', color: '#63dfba' },
  { id: 'drum_plastic_blue_a01', name: '플라스틱 드럼', kind: 'cylinder', shape: '원통', color: '#6aaeff' },
  { id: 'bucket_utility_red_a01', name: '양동이', kind: 'frustum', shape: '속이 찬 원뿔대', color: '#ff7f86' },
  { id: 'box_cardboard_a01', name: '골판지 상자', kind: 'box', shape: '직육면체', color: '#ffbd6b' }
];

export const planets = [
  { id: 'earth', name: '지구', g: 9.80665, sky: 0x141a2b, floor: 0x1b2233, light: 0xdfe8ff },
  { id: 'moon', name: '달', g: 1.62, sky: 0x0b0b10, floor: 0x2a2b30, light: 0xffffff },
  { id: 'mars', name: '화성', g: 3.72076, sky: 0x24130f, floor: 0x3a1f18, light: 0xffd9bd }
];

// 장치 번호는 C#의 Design 상수와 같다.
export const fixtures = {
  1: { name: '경사로', color: '#3fb8b5', fields: [
    { key: 'p1', label: '밑변 길이', min: .8, max: 2.2, step: .05, unit: 'm' },
    { key: 'p2', label: '경사각', min: 5, max: 45, step: 1, unit: '°' }] },
  2: { name: '시소', color: '#f2a03d', fields: [
    { key: 'p1', label: '판 길이', min: 1, max: 2, step: .05, unit: 'm' },
    { key: 'p2', label: '받침 높이', min: .12, max: .4, step: .01, unit: 'm' }] },
  3: { name: '장애물', color: '#d75a78', fields: [
    { key: 'p1', label: '종류', options: ['계단', '말뚝', '문턱'] },
    { key: 'p2', label: '개수', min: 2, max: 6, step: 1, unit: '줄' },
    { key: 'p3', label: '높이', min: .02, max: .12, step: .01, unit: 'm' }] }
};

const body = (x, z, lay = false, yaw = 0) => ({ on: true, x, z, yaw, lay });
const out = (x, z) => ({ on: false, x, z, yaw: 0, lay: false });
const device = (on, x, z, p1, p2, p3 = 0) => ({ on, x, z, yaw: 0, p1, p2, p3 });

export const presets = [
  { name: '종합 실험', height: 1.1, mu: .5, e: .35, speed: 1,
    bodies: [body(-1.6, -.2), body(-1.4, -.3, true), body(-1.55, -.62, true), body(1.35, .55), body(.32, .55)],
    fixtures: { 1: device(true, -1.05, -.48, 1.5, 22), 2: device(true, .82, .55, 1.6, .25), 3: device(true, .75, -.55, 1, 4, .07) } },
  { name: '동시 낙하', height: 1.5, mu: .5, e: .5, speed: .5,
    bodies: [body(.95, 0), body(.6, 0), body(-.45, 0), body(.12, 0), body(-1.15, 0)],
    fixtures: { 1: device(false, -1.05, -.48, 1.5, 22), 2: device(false, .82, .55, 1.6, .25), 3: device(false, .75, -.55, 1, 4, .07) } },
  { name: '경사로 경주', height: .76, mu: .6, e: .1, speed: 1,
    bodies: [body(-1.35, .3), body(-1.35, .1, true), body(-1.35, -.23, true), out(1, .7), out(1.3, -.6)],
    fixtures: { 1: device(true, -.6, 0, 2, 20), 2: device(false, .82, .55, 1.6, .25), 3: device(false, 1.1, 0, 2, 2, .02) } },
  { name: '시소 충돌', height: .9, mu: .7, e: .2, speed: .5,
    bodies: [body(.22, .1), body(-.05, -.12), out(-1.6, 0), body(.62, 0), body(-.5, 0)],
    fixtures: { 1: device(false, -1.05, -.48, 1.5, 22), 2: device(true, 0, 0, 1.8, .3), 3: device(false, .75, -.55, 1, 4, .07) } },
  { name: '계단 낙하', height: .8, mu: .45, e: .45, speed: 1,
    bodies: [body(-.8, .33), body(-.86, .15, true), body(-.84, -.18, true), out(1.2, .7), out(1.2, -.7)],
    fixtures: { 1: device(false, -1.05, -.48, 1.5, 22), 2: device(false, .82, .55, 1.6, .25), 3: device(true, -.5, 0, 0, 5, .1) } }
];
