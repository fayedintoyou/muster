// Paint the illustrative stone floor only on resize.
export function paintFloor(canvas: HTMLCanvasElement) {
  const W = canvas.clientWidth,
    H = canvas.clientHeight,
    S = Math.min(W / 58, H / 58),
    pi = Math.PI * 2;
  canvas.width = W * 2;
  canvas.height = H * 2;
  const g = canvas.getContext('2d')!;
  g.scale(2, 2);
  function arc(g: CanvasRenderingContext2D, x: number, y: number, r: number, col: string, width: number) {
    g.beginPath();
    g.arc(x, y, r, 0, pi);
    g.strokeStyle = col;
    g.lineWidth = width;
    g.stroke();
  }
  function glow(g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
    const f = g.createRadialGradient(x, y, 0, x, y, r);
    f.addColorStop(0, color);
    f.addColorStop(1, 'transparent');
    g.beginPath();
    g.arc(x, y, r, 0, pi);
    g.fillStyle = f;
    g.fill();
  }
  g.fillStyle = '#06141c';
  g.fillRect(0, 0, W, H);
  g.translate(W / 2, H / 2);
  let seed = 32,
    rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  glow(g, 0, 0, 42 * S, '#44909a');
  for (let j = 0; j < 13; j++) {
    let n = 6 * j + 5;
    for (let i = 0; i < n; i++) {
      let a = ((i + j * 0.37) * pi) / n,
        b = a + pi / n;
      g.beginPath();
      g.arc(0, 0, (j + 1) * 3 * S, a, b);
      g.arc(0, 0, j * 3 * S, b, a, true);
      g.closePath();
      g.fillStyle = 'hsl(188 24% ' + (13 + rnd() * 9) + '%)';
      g.fill();
      g.strokeStyle = '#112933';
      g.lineWidth = 1.6;
      g.stroke();
    }
  }
  for (let i = 0; i < 16000; i++)
    ((g.fillStyle = i % 2 ? '#0002' : '#c8ffff12'), g.fillRect((rnd() - 0.5) * W, (rnd() - 0.5) * H, rnd() * 3, 1));
  for (let r of [20.7, 21, 23.8, 24]) arc(g, 0, 0, r * S, '#afac7c99', 1);
  for (let i = 0; i < 64; i++) {
    g.rotate(pi / 64);
    g.fillStyle = '#e8cf9199';
    g.fillRect(-1, 21.5 * S, 2, (i % 4 ? 0.6 : 1.8) * S);
    if (i % 8 === 0) glow(g, 0, 22 * S, 3 * S, '#4fe4dcaa');
  }
  let v = g.createRadialGradient(0, 0, 14 * S, 0, 0, 36 * S);
  v.addColorStop(0, '#00131b22');
  v.addColorStop(1, '#031019f5');
  g.fillStyle = v;
  g.fillRect(-W / 2, -H / 2, W, H);
}
