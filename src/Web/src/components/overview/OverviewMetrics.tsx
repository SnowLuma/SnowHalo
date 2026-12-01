import type { GoogleAvailabilityResult, State } from '../../model';

interface Props {
  state: State;
  diag: GoogleAvailabilityResult | null;
  onNavigateTab(tab: 'app' | 'accounts' | 'processes' | 'network' | 'sandbox' | 'extensions'): void;
}

function avgOf(values: number[], fallback: number) {
  return values.length ? Math.round(values.reduce((s, v) => s + v, 0) / values.length) : fallback;
}

function buildSmoothCurve(pts: Array<{ x: number; y: number }>) {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx = ((p0.x + p1.x) / 2).toFixed(1);
    d += ` C ${cx},${p0.y.toFixed(1)} ${cx},${p1.y.toFixed(1)} ${p1.x.toFixed(1)},${p1.y.toFixed(1)}`;
  }
  return d;
}

export function OverviewMetrics({ state, diag, onNavigateTab }: Props) {
  const { proxyConfig, liveAccount, accounts, running, networkTrace, timeAnalytics } = state;
  const activeAccount = accounts.find((a) => a.isCurrent);
  const models = activeAccount?.quota?.models ?? [];
  const pools = activeAccount?.quota?.pools ?? [];

  const poolEffective = (prefix: string) => {
    const matched = pools.filter((p) => p.poolId.toLowerCase().startsWith(prefix) && p.buckets.length > 0);
    if (matched.length === 0) return null;
    const mins = matched.map((p) => Math.min(...p.buckets.map((b) => b.remainingPercent)));
    return avgOf(mins, 0);
  };

  const allPoolMins = pools
    .filter((p) => p.buckets.length > 0)
    .map((p) => Math.min(...p.buckets.map((b) => b.remainingPercent)));

  const avgQuota = allPoolMins.length
    ? avgOf(allPoolMins, 0)
    : models.length
      ? avgOf(models.map((m) => m.remainingPercent), 0)
      : null;
  const quotaRingPct = avgQuota ?? (liveAccount.signedIn ? 100 : 0);

  const geminiModelVals = models
    .filter((m) => m.displayName.toLowerCase().includes('gemini') || m.modelId.toLowerCase().includes('gemini'))
    .map((m) => m.remainingPercent);
  const claudeModelVals = models
    .filter((m) => m.displayName.toLowerCase().includes('claude') || m.modelId.toLowerCase().includes('claude'))
    .map((m) => m.remainingPercent);

  const geminiAvg = poolEffective('gemini') ?? (geminiModelVals.length ? avgOf(geminiModelVals, 0) : liveAccount.signedIn ? 100 : 0);
  const claudeAvg = poolEffective('claude') ?? (claudeModelVals.length ? avgOf(claudeModelVals, 0) : liveAccount.signedIn ? 100 : 0);

  // Card 1: Network Trace Hops + Cache
  const proxyActive = proxyConfig.proxy.enabled;
  const traceHops = networkTrace?.hops?.length
    ? networkTrace.hops.slice(0, 4)
    : [
        { name: '本机', detail: '客户端', latencyMs: 0, state: 'ok' as const },
        {
          name: proxyActive ? proxyConfig.proxy.type.toUpperCase() : '出站',
          detail: proxyActive ? String(proxyConfig.proxy.port) : '直连',
          latencyMs: 0,
          state: proxyActive ? ('ok' as const) : ('idle' as const)
        },
        {
          name: '边缘',
          detail: diag?.egress.ok ? diag.egress.country : '--',
          latencyMs: 0,
          state: diag?.egress.ok ? ('ok' as const) : ('idle' as const)
        },
        {
          name: 'Google',
          detail: diag?.antigravity.state === 'ok' ? '可达' : '待测',
          latencyMs: 0,
          state: diag?.antigravity.state === 'ok' ? ('ok' as const) : ('idle' as const)
        }
      ];
  const tracePts = [
    { x: 34, y: 60 },
    { x: 118, y: 40 },
    { x: 202, y: 72 },
    { x: 286, y: 52 }
  ];
  const tracePath = buildSmoothCurve(tracePts);
  const hopColor = (st: string) => (st === 'ok' ? '#1d6c75' : st === 'warn' ? '#874622' : st === 'bad' ? '#902c40' : '#8da1ab');
  const traceHeader = networkTrace
    ? `${networkTrace.colo ?? networkTrace.country ?? (proxyActive ? proxyConfig.proxy.type.toUpperCase() : '直连')} · ${networkTrace.totalMs}ms`
    : proxyActive
      ? proxyConfig.proxy.type.toUpperCase()
      : '直连';

  // Card 2: Model Quota Radial Arc
  const rMain = 37;
  const cMain = 2 * Math.PI * rMain;
  const quotaOffset = cMain * (1 - quotaRingPct / 100);

  // Card 3: Client Telemetry / Live Load Wave (replaced Sandbox)
  const totalProcs = running.processes.length;
  const injectedProcs = running.processes.filter((p) => p.injected).length;
  const memMb = running.totalMemoryMb ?? 0;
  const loadLevel = running.running ? Math.min(1, Math.max(0.28, memMb / 1800)) : 0.14;
  const waveAmp = 14 + loadLevel * 18;
  const waveBase = 68;
  const buildWavePeriod = (x0: number) =>
    `M ${x0} ${waveBase} C ${x0 + 36} ${waveBase - waveAmp}, ${x0 + 36} ${waveBase - waveAmp}, ${x0 + 72} ${waveBase} ` +
    `C ${x0 + 108} ${waveBase + waveAmp * 0.72}, ${x0 + 108} ${waveBase + waveAmp * 0.72}, ${x0 + 144} ${waveBase} ` +
    `C ${x0 + 180} ${waveBase - waveAmp * 0.85}, ${x0 + 180} ${waveBase - waveAmp * 0.85}, ${x0 + 216} ${waveBase} ` +
    `C ${x0 + 252} ${waveBase + waveAmp * 0.6}, ${x0 + 252} ${waveBase + waveAmp * 0.6}, ${x0 + 288} ${waveBase}`;
  const livingWavePath = `${buildWavePeriod(16)} ${buildWavePeriod(304).replace(/^M [^ ]+ [^ ]+/, '')}`;

  // Card 4: Time Analytics (24h activity timeline + scan beam, replaced Builtin Extensions)
  const h24 = timeAnalytics?.hourly24?.length === 24 ? timeAnalytics.hourly24 : new Array(24).fill(0);
  const slots12 = Array.from({ length: 12 }, (_, i) => h24[i * 2] + h24[i * 2 + 1]);
  const maxSlot = Math.max(1, ...slots12);
  const hasTimeData = slots12.some((v) => v > 0);
  const timePts = slots12.map((val, idx) => ({
    x: 24 + idx * 24.7,
    y: 94 - (hasTimeData ? (val / maxSlot) * 58 : (idx % 3 === 1 ? 8 : 3))
  }));
  const timeSpline = buildSmoothCurve(timePts);
  const timeArea = `${timeSpline} L ${timePts[timePts.length - 1].x.toFixed(1)},94 L ${timePts[0].x.toFixed(1)},94 Z`;
  const peakSlotIdx = slots12.indexOf(Math.max(...slots12));

  // Card 5: Process Constellation
  const procNodes = running.processes.slice(0, 11);

  // Card 6: 5-Axis Readiness Radar
  const radarVals = [
    liveAccount.signedIn ? 95 : 18,
    Math.max(12, geminiAvg),
    Math.max(12, claudeAvg),
    networkTrace?.ok ? 96 : proxyActive ? 74 : 36,
    running.running ? 94 : Math.min(88, 30 + (timeAnalytics?.total24h ?? 0) * 10)
  ];
  const radarLabels = ['凭据', 'Gemini', 'Claude', 'Trace', '活跃'];
  const radarPt = (idx: number, val: number, rMax = 43) => {
    const angle = (-90 + idx * 72) * (Math.PI / 180);
    const radius = rMax * (val / 100);
    return { x: 160 + radius * Math.cos(angle), y: 70 + radius * Math.sin(angle) };
  };
  const radarPoly = radarVals.map((v, i) => {
    const p = radarPt(i, v);
    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }).join(' ');
  const radarGrid = (pct: number) =>
    [0, 1, 2, 3, 4]
      .map((i) => {
        const p = radarPt(i, pct);
        return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      })
      .join(' ');

  return (
    <div className="visual-deck">
      {/* 1. Network Trace & Cache Pulse */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('network')}>
        <div className="visual-head">
          <span>网络 Trace</span>
          <strong className="mono">{traceHeader}</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          <path d={tracePath} fill="none" stroke="#334c601c" strokeWidth="2.4" />
          <path
            d={tracePath}
            fill="none"
            stroke="#1d6c75"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="sh-trace-flow"
          />
          {(proxyActive || networkTrace?.ok) && (
            <circle r="3.4" fill="#2cb3c2" className="sh-motion-bead">
              <animateMotion dur="2.8s" repeatCount="indefinite" path={tracePath} />
            </circle>
          )}
          {tracePts.map((pt, idx) => {
            const hop = traceHops[idx];
            const color = hopColor(hop?.state ?? 'idle');
            return (
              <g key={idx}>
                {hop?.state === 'ok' && <circle cx={pt.x} cy={pt.y} r="12" fill={`${color}16`} className="sh-pulse" />}
                <circle cx={pt.x} cy={pt.y} r="6.5" fill="#ffffffdd" stroke={color} strokeWidth="2" />
                <circle cx={pt.x} cy={pt.y} r="2.5" fill={color} />
                <text x={pt.x} y="98" textAnchor="middle" className="svg-cap">{hop?.name}</text>
                <text x={pt.x} y="114" textAnchor="middle" className="svg-sub mono">
                  {idx === 0 ? '本地' : hop?.latencyMs ? `${hop.latencyMs}ms` : hop?.detail}
                </text>
              </g>
            );
          })}
        </svg>
      </button>

      {/* 2. Model Quota Radial + Liquid Bars */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('accounts')}>
        <div className="visual-head">
          <span>模型配额</span>
          <strong className="mono">{accounts.length} 账号</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          <defs>
            <linearGradient id="shQuotaArc" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#3cb5c2" />
              <stop offset="100%" stopColor="#1b5d64" />
            </linearGradient>
            <linearGradient id="shBarShimmer" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#1f6f78" />
              <stop offset="55%" stopColor="#35a9b5" />
              <stop offset="100%" stopColor="#1b5d64" />
            </linearGradient>
          </defs>
          <g transform="translate(68 64)">
            <circle r="44" fill="none" stroke="#334c6018" strokeWidth="1" strokeDasharray="2 5" className="sh-orbit-slow" />
            <circle r={rMain} fill="none" stroke="#334c6014" strokeWidth="4.5" />
            <circle
              r={rMain}
              fill="none"
              stroke="url(#shQuotaArc)"
              strokeWidth="4.5"
              strokeLinecap="round"
              strokeDasharray={cMain}
              strokeDashoffset={quotaOffset}
              transform="rotate(-90)"
              style={{ transition: 'stroke-dashoffset 420ms cubic-bezier(.22, 1, .36, 1)' }}
            />
            <text y="0" className="svg-big-num" textAnchor="middle" dominantBaseline="central">
              {avgQuota !== null ? `${avgQuota}%` : liveAccount.signedIn ? 'ON' : '--'}
            </text>
          </g>

          <g transform="translate(132 45)">
            <text x="0" y="0" className="svg-cap">Gemini</text>
            <text x="172" y="0" textAnchor="end" className="svg-val mono">{geminiAvg}%</text>
            <rect x="0" y="8" width="172" height="4.5" rx="2.25" fill="#334c6014" />
            <rect x="0" y="8" width={Math.max(4, (172 * geminiAvg) / 100)} height="4.5" rx="2.25" fill="url(#shBarShimmer)" />

            <text x="0" y="38" className="svg-cap">Claude / GPT</text>
            <text x="172" y="38" textAnchor="end" className="svg-val mono">{claudeAvg}%</text>
            <rect x="0" y="46" width="172" height="4.5" rx="2.25" fill="#334c6014" />
            <rect x="0" y="46" width={Math.max(4, (172 * claudeAvg) / 100)} height="4.5" rx="2.25" fill="#4f9da5" />
          </g>
        </svg>
      </button>

      {/* 3. Client Live Load & Heartbeat Wave */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('processes')}>
        <div className="visual-head">
          <span>客户端负载</span>
          <strong className="mono">{running.running ? `${memMb} MB` : '待机'}</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          <defs>
            <clipPath id="shWaveClip">
              <rect x="16" y="20" width="288" height="84" rx="4" />
            </clipPath>
            <linearGradient id="shWaveStroke" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#1d6c7522" />
              <stop offset="50%" stopColor="#268792" />
              <stop offset="100%" stopColor="#3bb7c5" />
            </linearGradient>
          </defs>
          {[36, 68, 98].map((y) => (
            <line key={y} x1="16" y1={y} x2="304" y2={y} stroke="#334c6016" strokeWidth="1" strokeDasharray={y === 98 ? undefined : '2 5'} />
          ))}
          <g clipPath="url(#shWaveClip)">
            <g className={running.running ? 'sh-wave-scroll' : 'sh-wave-idle'}>
              <path d={livingWavePath} fill="none" stroke="url(#shWaveStroke)" strokeWidth="2.1" strokeLinecap="round" />
            </g>
          </g>
          <circle cx="300" cy={waveBase} r="6.5" fill={running.running ? '#26879228' : '#334c6014'} className={running.running ? 'sh-pulse' : undefined} />
          <circle cx="300" cy={waveBase} r="2.8" fill={running.running ? '#1d6c75' : '#8da1ab'} />
          <text x="18" y="114" className="svg-sub mono">进程 {totalProcs} · 注入 {injectedProcs}</text>
          <text x="302" y="114" textAnchor="end" className="svg-sub mono">{running.running ? `${memMb} MB RSS` : '未运行'}</text>
        </svg>
      </button>

      {/* 4. 24h Time Analytics Curve */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('extensions')}>
        <div className="visual-head">
          <span>时间分析</span>
          <strong className="mono">{timeAnalytics?.total24h ?? 0} 次</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          <defs>
            <linearGradient id="shTimeArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2aa2ae" stopOpacity="0.24" />
              <stop offset="100%" stopColor="#2aa2ae" stopOpacity="0.00" />
            </linearGradient>
          </defs>
          {[36, 65, 94].map((y) => (
            <line key={y} x1="16" y1={y} x2="304" y2={y} stroke="#334c6016" strokeWidth="1" strokeDasharray={y === 94 ? undefined : '2 5'} />
          ))}
          {hasTimeData && <path d={timeArea} fill="url(#shTimeArea)" />}
          {timePts.map((pt, idx) => (
            <line
              key={idx}
              x1={pt.x}
              y1="94"
              x2={pt.x}
              y2={pt.y}
              stroke={slots12[idx] > 0 ? '#2b8f9948' : '#334c6018'}
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          ))}
          <path d={timeSpline} fill="none" stroke={hasTimeData ? '#1d6c75' : '#334c6036'} strokeWidth="2" strokeLinecap="round" />
          {hasTimeData && timePts[peakSlotIdx] && (
            <>
              <circle cx={timePts[peakSlotIdx].x} cy={timePts[peakSlotIdx].y} r="6.5" fill="#1d6c7524" />
              <circle cx={timePts[peakSlotIdx].x} cy={timePts[peakSlotIdx].y} r="2.8" fill="#1d6c75" />
            </>
          )}
          <text x="18" y="114" className="svg-sub mono">-24h</text>
          <text x="160" y="114" textAnchor="middle" className="svg-sub mono">-12h</text>
          <text x="302" y="114" textAnchor="end" className="svg-sub mono">现在</text>
        </svg>
      </button>

      {/* 5. Animated Process Constellation */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('processes')}>
        <div className="visual-head">
          <span>进程星图</span>
          <strong className="mono">{totalProcs > 0 ? `${totalProcs} 进程` : '未运行'}</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          <g transform="translate(160 66)">
            <circle r="46" fill="none" stroke="#334c6020" strokeDasharray="3 5" strokeWidth="1.2" className="sh-orbit-slow" />
            <circle r="27" fill="none" stroke="#334c6016" strokeWidth="1" />
          </g>
          {(procNodes.length > 0 ? procNodes : [{ pid: 0, injected: false }]).map((p, i, arr) => {
            const orbitR = i % 2 === 0 ? 46 : 33;
            const a = (-90 + (i / Math.max(1, arr.length)) * 360) * (Math.PI / 180);
            const x = 160 + orbitR * Math.cos(a);
            const y = 66 + orbitR * Math.sin(a);
            return (
              <g key={p.pid + '-' + i}>
                {procNodes.length > 0 && (
                  <line x1="160" y1="66" x2={x} y2={y} stroke={p.injected ? '#1d6c75' : '#8da3ad'} strokeWidth="1.4" opacity="0.85" />
                )}
                {p.injected && <circle cx={x} cy={y} r="8" fill="#1d6c7524" className="sh-pulse" />}
                <circle
                  cx={x}
                  cy={y}
                  r={procNodes.length > 0 ? 4.2 : 3}
                  fill={p.injected ? '#1d6c75' : procNodes.length > 0 ? '#ffffff' : '#334c6030'}
                  stroke={p.injected ? '#1d6c75' : '#5f8b93'}
                  strokeWidth="1.8"
                />
              </g>
            );
          })}
          <circle cx="160" cy="66" r="14" fill={running.running ? '#1d6c7518' : 'none'} className={running.running ? 'sh-pulse' : undefined} />
          <circle cx="160" cy="66" r="7" fill={running.running ? '#1d6c75' : '#8da1ab'} />
        </svg>
      </button>

      {/* 6. Breathing 5-Axis Readiness Radar */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('app')}>
        <div className="visual-head">
          <span>状态雷达</span>
          <strong className="mono">{Math.round(radarVals.reduce((s, v) => s + v, 0) / radarVals.length)}</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          {[33, 66, 100].map((pct) => (
            <polygon key={pct} points={radarGrid(pct)} fill="none" stroke="#334c601c" strokeWidth="1.1" />
          ))}
          {[0, 1, 2, 3, 4].map((i) => {
            const p = radarPt(i, 100);
            return <line key={i} x1="160" y1="70" x2={p.x} y2={p.y} stroke="#334c601c" strokeWidth="1" />;
          })}
          <polygon points={radarPoly} fill="#23595e2c" stroke="#1e6e77" strokeWidth="2" strokeLinejoin="round" className="sh-radar-breath" />
          {radarVals.map((v, i) => {
            const p = radarPt(i, v);
            const lp = radarPt(i, 100, 56);
            const anchor = Math.abs(lp.x - 160) < 6 ? 'middle' : lp.x > 160 ? 'start' : 'end';
            return (
              <g key={radarLabels[i]}>
                <circle cx={p.x} cy={p.y} r="3" fill="#1e6e77" />
                <text x={lp.x} y={lp.y} textAnchor={anchor} dominantBaseline="central" className="svg-cap">
                  {radarLabels[i]}
                </text>
              </g>
            );
          })}
        </svg>
      </button>
    </div>
  );
}
