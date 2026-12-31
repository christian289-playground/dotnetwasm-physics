import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createSwitch } from '../silk/switch.js';

const views = { all: [1.9, 2.45, 4.15], side: [0, .75, 5.2], top: [0, 5.6, 0] };

// 화면만 담당한다. 자세와 크기는 모두 C#에서 받은 값을 그대로 쓴다.
export function createScene(canvas, { pick, drag }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  const output = createSwitch(renderer);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), .04).texture;
  scene.environmentIntensity = .3;
  pmrem.dispose();
  scene.background = new THREE.Color();
  scene.fog = new THREE.Fog(0, 7, 17);

  const key = new THREE.SpotLight(0xffffff, 190, 0, .52, .7);
  key.position.set(-2.6, 5.6, 3.2);
  key.target.position.set(0, .1, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 2; key.shadow.camera.far = 12;
  key.shadow.bias = -.0002; key.shadow.normalBias = .012;
  const rim = new THREE.DirectionalLight(0x8f7bff, 1.5);
  rim.position.set(3, 2.4, -4);
  scene.add(key, key.target, rim, new THREE.HemisphereLight(0xaab8ff, 0x20180f, .35));

  const ground = new THREE.Mesh(new THREE.CircleGeometry(24, 64), new THREE.MeshStandardMaterial({ roughness: .92 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -.0805;
  ground.receiveShadow = true;
  scene.add(ground);

  const perspective = new THREE.PerspectiveCamera(36, 1, .05, 60);
  // 평면도에서는 높이와 무관하게 바닥의 같은 지점이 같은 픽셀에 놓인다.
  const plan = new THREE.OrthographicCamera(-1, 1, 1, -1, .05, 60);
  let camera = perspective;
  const controls = new OrbitControls(camera, canvas);
  controls.minZoom = .5; controls.maxZoom = 10;
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * .495;
  controls.minDistance = .5; controls.maxDistance = 9;
  canvas.style.touchAction = 'pan-y';     // 휴대폰에서 세로 밀기는 페이지를 넘긴다

  const outline = new THREE.Box3Helper(new THREE.Box3(), 0xb29aff);
  outline.visible = false;
  scene.add(outline);

  let dirty = true;
  controls.addEventListener('change', () => { dirty = true; });
  output.mount(document.querySelector('.intro'), () => { dirty = true; });

  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas.parentElement;
    renderer.setSize(w, h, false);
    const before = perspective.aspect;
    const aspect = w / h;
    perspective.aspect = aspect;
    perspective.updateProjectionMatrix();
    plan.top = Math.max(1.8, 2.4 / aspect);
    plan.bottom = -plan.top;
    plan.right = plan.top * aspect;
    plan.left = -plan.right;
    plan.updateProjectionMatrix();
    if (camera === perspective && Math.abs(before - aspect) > .3) view('all');
    dirty = true;
  }
  function view(name) {
    // 이전 시점에서 남은 회전 관성이 새 시점을 기울이지 않도록 먼저 소진한다.
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = true;
    camera = name === 'top' ? plan : perspective;
    controls.object = camera;
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.target.set(0, name === 'top' ? 0 : perspective.aspect < 1.2 ? .62 : .42, 0);
    const far = Math.max(1, 1.45 / perspective.aspect);
    camera.position.fromArray(views[name]).multiplyScalar(far);
    controls.maxDistance = 9 * far;
    scene.fog.near = 7 * far; scene.fog.far = 17 * far;
    controls.update();
    dirty = true;
  }
  new ResizeObserver(resize).observe(canvas.parentElement);
  resize();
  view('all');

  // 물체와 장치를 끌어 옮긴다. 빈 곳을 끌면 카메라가 돈다.
  const ray = new THREE.Raycaster(), pointer = new THREE.Vector2(), plane = new THREE.Plane(), hit = new THREE.Vector3();
  const targets = [];
  let held = null;
  const aim = e => {
    pointer.set(e.offsetX / canvas.clientWidth * 2 - 1, 1 - e.offsetY / canvas.clientHeight * 2);
    ray.setFromCamera(pointer, camera);
  };
  const find = e => {
    aim(e);
    let o = ray.intersectObjects(targets.filter(t => t.visible), true)[0];
    if (!o) return null;
    const point = o.point;
    for (o = o.object; !o.userData.item; o = o.parent);
    return { group: o, item: o.userData.item, point };
  };
  canvas.addEventListener('pointerdown', e => {
    if (e.button) return;
    const found = find(e);
    pick(found?.item ?? null);
    if (!found) return;
    controls.enabled = false;
    canvas.setPointerCapture(e.pointerId);
    plane.set(new THREE.Vector3(0, 1, 0), -found.point.y);
    held = { item: found.item, from: found.point, moved: false };
  }, true);
  canvas.addEventListener('pointermove', e => {
    if (!held) { if (e.pointerType === 'mouse' && !e.buttons) canvas.style.cursor = find(e) ? 'grab' : ''; return; }
    aim(e);
    if (!ray.ray.intersectPlane(plane, hit)) return;
    const dx = hit.x - held.from.x, dz = hit.z - held.from.z;
    if (!held.moved && Math.hypot(dx, dz) < .02) return;
    drag(held.item, dx, dz, !held.moved);
    held.moved = true;
    canvas.style.cursor = 'grabbing';
  });
  const release = () => {
    if (!held) return;
    held = null; controls.enabled = true; canvas.style.cursor = '';
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('touchstart', e => { if (held) e.preventDefault(); }, { passive: false });

  return {
    scene, targets, view,
    touch() { dirty = true; },
    theme(planet) {
      scene.background.set(planet.sky); scene.fog.color.set(planet.sky);
      ground.material.color.set(planet.floor); key.color.set(planet.light);
      dirty = true;
    },
    select(object) {
      outline.visible = !!object?.visible;
      if (outline.visible) outline.box.setFromObject(object).expandByScalar(.001);
      dirty = true;
    },
    project(point) {
      const p = point.clone().project(camera);
      return { x: (p.x + 1) / 2 * canvas.clientWidth, y: (1 - p.y) / 2 * canvas.clientHeight, visible: p.z < 1 };
    },
    get stats() { return output.info; },
    get renderer() { return output.name; },
    render() {
      controls.update();
      if (!dirty) return false;
      dirty = false;
      output.render(scene, camera);
      return true;
    }
  };
}
