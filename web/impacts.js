import { Vector3 } from 'three';

// 물리 충돌은 실험 시각을, 장치 배치 중의 접촉은 실제 경과 시간을 따른다.
export function createImpactLayer(canvas, project) {
  const g = canvas.getContext('2d');
  const point = new Vector3();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const glow = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  glow.addColorStop(0, '#fff');
  glow.addColorStop(.24, '#fffbdcde');
  glow.addColorStop(1, '#ffcc6800');
  let painted = false, recorded = [], held = 0;
  const previews = new Map();

  function contact(moving, blockers) {
    let next = 0;
    for (let i = 0; i < blockers.length; i += 4) {
      const target = 1 << blockers[i];
      next |= target;
      if (held & target) continue;
      const pair = (1 << moving) | target;
      previews.set(pair, { at: new Vector3().fromArray(blockers, i + 1), start: null });
    }
    held = next;
  }

  function release() { held = 0; }

  function clear() {
    release();
    if (!previews.size) return;
    previews.clear();
    render(0, recorded);
  }

  function render(now, hits) {
    // 정지된 3D 장면을 다시 그리지 않고도 배치 효과만 갱신한다.
    if (!hits && !previews.size) return;
    if (hits) recorded = hits;
    if (painted) g.clearRect(0, 0, canvas.width, canvas.height);
    painted = false;
    if (!recorded.length && !previews.size) return;

    const width = canvas.clientWidth, height = canvas.clientHeight;
    const dpr = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const scale = dpr * Math.min(1, width / 540);
    for (let i = 0; i < recorded.length; i += 5) {
      const power = Math.min(1, Math.log1p(4 * recorded[i + 3]) / 3.5);
      pulse(point.fromArray(recorded, i), power, recorded[i + 4]);
    }
    for (const [pair, preview] of previews) {
      preview.start ??= now;
      const t = (now - preview.start) / 450;
      if (t >= 1) previews.delete(pair);
      else pulse(preview.at, .85, t);
    }

    function pulse(position, power, t) {
      const at = project(position);
      if (!at.visible) return;
      const fade = 1 - t * t;
      const radius = reduced.matches ? 7 + 5 * power : 5 + (13 + 30 * power) * (1 - (1 - t) ** 3);
      const tint = power > .5 ? '#ffc36a' : '#78fcea';
      g.save();
      g.setTransform(scale, 0, 0, scale, at.x * dpr, at.y * dpr);
      g.beginPath();
      g.arc(0, 0, radius, 0, Math.PI * 2);
      g.strokeStyle = '#121625';
      g.globalAlpha = .55 * fade;
      g.lineWidth = 4;
      g.stroke();
      g.strokeStyle = tint;
      g.globalAlpha = fade;
      g.lineWidth = 1.5 + power;
      g.stroke();

      if (!reduced.matches && power > .5) {
        g.beginPath();
        for (let ray = 0; ray < 10; ray++) {
          const angle = ray * Math.PI / 5;
          const x = Math.cos(angle) * radius, y = Math.sin(angle) * radius;
          const reach = 1 + (ray % 2 ? .25 : .55) * power * fade;
          g.moveTo(x, y);
          g.lineTo(x * reach, y * reach);
        }
        g.lineWidth = 1.6;
        g.lineCap = 'round';
        g.globalAlpha = fade * fade;
        g.stroke();
      }
      const core = (7 + 9 * power) * (1 - t);
      g.scale(core, core);
      g.fillStyle = glow;
      g.globalAlpha = fade;
      g.fillRect(-1, -1, 2, 2);
      g.restore();
      painted = true;
    }
  }

  return { render, contact, release, clear };
}
