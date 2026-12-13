// A continuation of the home page's lit windows. Decorative, with no schedule data.
export function GuildLights() {
  return (
    <svg className="guild-lights" viewBox="0 0 520 180" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="moonlight">
          <stop stopColor="#ada7ec" stopOpacity=".23" />
          <stop offset="1" stopColor="#ada7ec" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="lamplight" x2="0" y2="1">
          <stop stopColor="#ffd69a" />
          <stop offset="1" stopColor="#d27540" />
        </linearGradient>
      </defs>
      <circle fill="url(#moonlight)" cx="387" cy="52" r="116" />
      <path fill="var(--moon)" d="M393 30a20 20 0 1 0 15 29 19 19 0 0 1-15-29" />
      <g fill="var(--moon)">
        <path d="M214 47l1.4 5 5 1.4-5 1.4-1.4 5-1.4-5-5-1.4 5-1.4zM462 69l1 4 4 1-4 1-1 4-1-4-4-1 4-1z" />
        {[127,173,266,322,352,428,476,502].map((x,i) => <circle key={x} cx={x} cy={17 + x * 7 % 62} r={i % 2 ? 1.2 : .8} />)}
      </g>
      <path fill="#383044" d="M0 180l105-56 53 5 73-42 80 35 75-36 42 9 92-57v142Z" />
      <path fill="#272034" d="M0 180l134-31 96-35 75 23 68-31 54 19 93-43v98Z" />
      {[139, 114, 130, 87, 108, 65, 96, 123, 100, 115, 82].map((y,i) => (
        <g key={i} transform={`translate(${98+i*40} ${y})`}>
          <path fill={i % 3 ? '#171421' : '#201a28'} d={`M0 120V0L19 ${i===5 ? -41 : -13-i%3*4} 38 0V120Z`} />
          {Array.from({length: Math.floor((178-y)/17)}, (_,j) => (
            <rect key={j} x="6" y={6+j*17} width="26" height="12" fill="url(#lamplight)"
              opacity={[.08,.24,.92,.12,.54,.08,.06][(i*3+j*j+i*j)%7]} />
          ))}
        </g>
      ))}
    </svg>
  );
}
