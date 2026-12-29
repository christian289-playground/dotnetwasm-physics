// 기록 그래프. 실선은 현재 실험, 점선은 기준으로 고정한 실험이다.
const pad = { left: 52, right: 14, top: 14, bottom: 26 };

function nice(max) {
  const unit = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 2.5, 5, 10].find(k => k * unit >= max) * unit;
}

export function createChart(canvas, colors, onSeek) {
  const g = canvas.getContext('2d');
  let end = 2;

  function draw({ rows, width, pinned, metric, on, time, log }) {
    const scale = Math.min(devicePixelRatio, 2), w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
      canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
    }
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.clearRect(0, 0, w, h);
    end = Math.max(2, rows.at(-width) ?? 0, pinned.at(-width) ?? 0);
    let top = 0;
    for (const data of [rows, pinned]) for (let r = 0; r < data.length; r += width)
      for (const i of on) top = Math.max(top, data[r + 1 + i * 5 + metric]);
    top = nice(top || 1);
    const floor = top / 1e4, plotW = w - pad.left - pad.right, plotH = h - pad.top - pad.bottom;
    const x = t => pad.left + t / end * plotW;
    const y = v => pad.top + plotH * (1 - (log ? Math.log10(Math.max(v, floor) / floor) / 4 : v / top));

    g.font = '11px ui-monospace, Consolas, monospace';
    g.lineWidth = 1;
    g.strokeStyle = '#2b2f3c'; g.fillStyle = '#a3a8bb';
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const v = log ? floor * 10 ** i : top * i / 4;
      g.beginPath(); g.moveTo(pad.left, y(v)); g.lineTo(w - pad.right, y(v)); g.stroke();
      g.fillText(log && !i ? '0' : String(Number(v.toPrecision(3))), pad.left - 8, y(v));
    }
    g.textAlign = 'center'; g.textBaseline = 'top';
    const tick = nice(end / 6);
    for (let t = 0; t <= end + 1e-6; t += tick) g.fillText(`${Number(t.toFixed(2))}초`, x(t), h - pad.bottom + 8);

    const line = (data, i) => {
      g.beginPath();
      for (let r = 0; r < data.length; r += width) g.lineTo(x(data[r]), y(data[r + 1 + i * 5 + metric]));
      g.stroke();
    };
    g.lineJoin = 'round';
    for (const i of on) {
      g.strokeStyle = colors[i];
      g.globalAlpha = .55; g.lineWidth = 1.2; g.setLineDash([4, 4]); line(pinned, i);
      g.globalAlpha = 1; g.lineWidth = 1.8; g.setLineDash([]); line(rows, i);
    }
    g.strokeStyle = '#b29aff'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x(time), pad.top); g.lineTo(x(time), h - pad.bottom); g.stroke();
  }

  const seek = e => onSeek(Math.max(0, (e.offsetX - pad.left) / (canvas.clientWidth - pad.left - pad.right)) * end);
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); seek(e); });
  canvas.addEventListener('pointermove', e => { if (e.buttons) seek(e); });
  return { draw };
}
