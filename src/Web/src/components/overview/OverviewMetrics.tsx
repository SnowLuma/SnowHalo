import type { GoogleAvailabilityResult, State } from '../../model';

interface Props {
  state: State;
  diag: GoogleAvailabilityResult | null;
  onNavigateTab(tab: 'app' | 'accounts' | 'processes' | 'network' | 'sandbox' | 'extensions'): void;
}

function avgOf(values: number[], fallback: number) {
  return values.length ? Math.round(values.reduce((s, v) => s + v, 0) / values.length) : fallback;
}

function buildSmoothPath(pts: Array<{ x: number; y: number }>) {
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
  const { proxyConfig, liveAccount, accounts, sandbox, running } = state;
  const activeAccount = accounts.find((a) => a.isCurrent);
  const cs = sandbox.codeSandbox;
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

  // Donut geometry (centered r=44)
  const rMain = 44;
  const cMain = 2 * Math.PI * rMain;
  const quotaOffset = cMain * (1 - quotaRingPct / 100);

  const isUnrestricted =
    proxyConfig.unrestricted_sandbox && !cs.enableTerminalSandbox && cs.permissionPreset === 'AGENT_PERMISSION_PRESET_TURBO';
  const totalProcs = running.processes.length;
  const injectedProcs = running.processes.filter((p) => p.injected).length;
  const injectedPct = totalProcs > 0 ? Math.round((injectedProcs / totalProcs) * 100) : 0;

  const rShieldOuter = 44;
  const cShieldOuter = 2 * Math.PI * rShieldOuter;
  const rShieldInner = 30;
  const cShieldInner = 2 * Math.PI * rShieldInner;
  const sandboxOpenPct = isUnrestricted ? 100 : (proxyConfig.unrestricted_sandbox ? 55 : 22) + (!cs.enableTerminalSandbox ? 38 : 12);
  const outerSandboxOffset = cShieldOuter * (1 - Math.min(100, sandboxOpenPct) / 100);
  const innerProcOffset = cShieldInner * (1 - injectedPct / 100);

  // Smooth Context Curve
  const ctxSamples = sandbox.recentContexts.slice(0, 10);
  const maxCtx = Math.max(1, ...ctxSamples.map((c) => c.contextPercent));
  const ctxPoints = (ctxSamples.length > 0 ? ctxSamples : [{ id: '0', contextPercent: 0 }, { id: '1', contextPercent: 0 }])
    .map((item, idx, arr) => {
      const x = arr.length === 1 ? 160 : 18 + (idx / (arr.length - 1)) * 284;
      const y = 108 - (ctxSamples.length > 0 ? (item.contextPercent / maxCtx) * 82 : 0);
      return { x, y, id: item.id };
    });
  const splinePath = buildSmoothPath(ctxPoints);
  const areaPath = `${splinePath} L ${ctxPoints[ctxPoints.length - 1].x.toFixed(1)},114 L ${ctxPoints[0].x.toFixed(1)},114 Z`;

  // Topology colors
  const proxyActive = proxyConfig.proxy.enabled;
  const cloudColor = diag?.antigravity.state === 'ok' ? '#1b6d54' : diag?.antigravity.state === 'blocked' ? '#902c40' : '#4a909a';

  // Constellation nodes (up to 11 processes across two orbits)
  const procNodes = running.processes.slice(0, 11);

  // 5-Axis Radar
  const radarVals = [
    liveAccount.signedIn ? 95 : 18,
    Math.max(12, geminiAvg),
    Math.max(12, claudeAvg),
    proxyActive ? (diag?.antigravity.state === 'ok' ? 100 : 76) : 34,
    proxyConfig.unrestricted_sandbox ? 100 : 48
  ];
  const radarLabels = ['凭据', 'Gemini', 'Claude', '代理', '沙盒'];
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
    [0, 1, 2, 3, 4].map((i) => {
      const p = radarPt(i, pct);
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    }).join(' ');

  return (
    <div className="visual-deck">
      {/* 1. Network Topology */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('network')}>
        <div className="visual-head">
          <span>网络拓扑</span>
          <strong className="mono">{proxyActive ? `${proxyConfig.proxy.host}:${proxyConfig.proxy.port}` : '直连'}</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          <defs>
            <linearGradient id="shTopoFlow" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#1d6c75" />
              <stop offset="50%" stopColor={proxyActive ? '#298994' : '#7d95a0'} />
              <stop offset="100%" stopColor={cloudColor} />
            </linearGradient>
          </defs>
          <path d="M 46 58 Q 103 38 160 58" fill="none" stroke="url(#shTopoFlow)" strokeWidth="2.5" strokeDasharray={proxyActive ? undefined : '5 5'} />
          <path d="M 160 58 Q 217 78 274 58" fill="none" stroke={cloudColor} strokeWidth="2.5" strokeDasharray={diag ? undefined : '5 5'} opacity="0.85" />
          <circle cx="46" cy="58" r="18" fill="#23595e12" />
          <circle cx="46" cy="58" r="10" fill="#ffffffcc" stroke="#1d6c75" strokeWidth="2.5" />
          <circle cx="46" cy="58" r="3.6" fill="#1d6c75" />

          <circle cx="160" cy="58" r="22" fill={proxyActive ? '#23595e18' : 'none'} />
          <circle cx="160" cy="58" r="13" fill={proxyActive ? '#1d6c75' : '#ffffffcc'} stroke={proxyActive ? '#1d6c75' : '#7d95a0'} strokeWidth="2.5" />
          {proxyActive && <circle cx="160" cy="58" r="4.5" fill="#ffffff" />}

          <circle cx="274" cy="58" r="18" fill={`${cloudColor}18`} />
          <circle cx="274" cy="58" r="10" fill="#ffffffcc" stroke={cloudColor} strokeWidth="2.5" />
          <circle cx="274" cy="58" r="3.6" fill={cloudColor} />

          <text x="46" y="100" textAnchor="middle" className="svg-cap">客户端</text>
          <text x="160" y="100" textAnchor="middle" className="svg-cap">{proxyActive ? (proxyConfig.proxy_rules.dns_mode === 'fake_ip' ? 'Fake-IP' : '代理') : '直连'}</text>
          <text x="274" y="100" textAnchor="middle" className="svg-cap">{diag?.egress.ok ? diag.egress.country : 'CloudCode'}</text>
        </svg>
      </button>

      {/* 2. Account Quota Donut + Model Bars */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('accounts')}>
        <div className="visual-head">
          <span>模型配额</span>
          <strong className="mono">{avgQuota !== null ? `${avgQuota}%` : liveAccount.signedIn ? '在线' : '未登录'}</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          <defs>
            <linearGradient id="shQuotaGrad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#32a4b0" />
              <stop offset="100%" stopColor="#1b5d64" />
            </linearGradient>
          </defs>
          <g transform="translate(82 66)">
            <circle r={rMain} fill="none" stroke="#334c601c" strokeWidth="7" />
            <circle
              r={rMain}
              fill="none"
              stroke="url(#shQuotaGrad)"
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={cMain}
              strokeDashoffset={quotaOffset}
              transform="rotate(-90)"
            />
            <text y="1" className="svg-big-num" textAnchor="middle" dominantBaseline="central">
              {avgQuota !== null ? `${avgQuota}%` : liveAccount.signedIn ? 'ON' : '--'}
            </text>
          </g>

          <g transform="translate(154 44)">
            <text x="0" y="0" className="svg-cap">Gemini</text>
            <text x="140" y="0" textAnchor="end" className="svg-val mono">{geminiAvg}%</text>
            <rect x="0" y="8" width="140" height="6" rx="3" fill="#334c601c" />
            <rect x="0" y="8" width={Math.max(4, (140 * geminiAvg) / 100)} height="6" rx="3" fill="#23595e" />

            <text x="0" y="34" className="svg-cap">Claude</text>
            <text x="140" y="34" textAnchor="end" className="svg-val mono">{claudeAvg}%</text>
            <rect x="0" y="42" width="140" height="6" rx="3" fill="#334c601c" />
            <rect x="0" y="42" width={Math.max(4, (140 * claudeAvg) / 100)} height="6" rx="3" fill="#4c9da4" />
          </g>
        </svg>
      </button>

      {/* 3. Sandbox & Injection Dual Ring */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('sandbox')}>
        <div className="visual-head">
          <span>沙盒策略</span>
          <strong>{isUnrestricted ? '无限制' : cs.enableTerminalSandbox ? '终端隔离' : '自定义'}</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          <g transform="translate(160 66)">
            {Array.from({ length: 12 }, (_, idx) => {
              const a = (idx * 30 * Math.PI) / 180;
              return (
                <line
                  key={idx}
                  x1={(54 * Math.cos(a)).toFixed(1)}
                  y1={(54 * Math.sin(a)).toFixed(1)}
                  x2={(58 * Math.cos(a)).toFixed(1)}
                  y2={(58 * Math.sin(a)).toFixed(1)}
                  stroke="#334c6028"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              );
            })}
            <circle r={rShieldOuter} fill="none" stroke="#334c601c" strokeWidth="6.5" />
            <circle
              r={rShieldOuter}
              fill="none"
              stroke="#23595e"
              strokeWidth="6.5"
              strokeLinecap="round"
              strokeDasharray={cShieldOuter}
              strokeDashoffset={outerSandboxOffset}
              transform="rotate(-90)"
            />
            <circle r={rShieldInner} fill="none" stroke="#334c6018" strokeWidth="4.5" />
            <circle
              r={rShieldInner}
              fill="none"
              stroke="#5aa4aa"
              strokeWidth="4.5"
              strokeLinecap="round"
              strokeDasharray={cShieldInner}
              strokeDashoffset={innerProcOffset}
              transform="rotate(-90)"
            />
            <text y="1" className="svg-mid-num" textAnchor="middle" dominantBaseline="central">
              {totalProcs > 0 ? `${injectedProcs}/${totalProcs}` : isUnrestricted ? '直通' : '隔离'}
            </text>
          </g>
        </svg>
      </button>

      {/* 4. Context Smooth Spline */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('extensions')}>
        <div className="visual-head">
          <span>上下文负载</span>
          <strong className="mono">{sandbox.recentContexts.length} 会话</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          <defs>
            <linearGradient id="shCtxArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#287a84" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#287a84" stopOpacity="0.01" />
            </linearGradient>
          </defs>
          {[32, 72, 114].map((y) => (
            <line key={y} x1="16" y1={y} x2="304" y2={y} stroke="#334c6018" strokeWidth="1" strokeDasharray={y === 114 ? undefined : '3 4'} />
          ))}
          {ctxSamples.length > 0 && <path d={areaPath} fill="url(#shCtxArea)" />}
          <path d={splinePath} fill="none" stroke={ctxSamples.length > 0 ? '#236a72' : '#334c6030'} strokeWidth="2.4" strokeLinecap="round" />
          {ctxPoints.map((pt, idx) => (
            <g key={pt.id + idx}>
              {idx === 0 && ctxSamples.length > 0 && <circle cx={pt.x} cy={pt.y} r="7.5" fill="#23595e22" />}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={idx === 0 && ctxSamples.length > 0 ? 4 : 3}
                fill={idx === 0 && ctxSamples.length > 0 ? '#1d5d64' : '#ffffff'}
                stroke="#236a72"
                strokeWidth="2"
              />
            </g>
          ))}
        </svg>
      </button>

      {/* 5. Process Constellation */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('processes')}>
        <div className="visual-head">
          <span>进程星图</span>
          <strong className="mono">{totalProcs > 0 ? `${totalProcs} 进程` : '未运行'}</strong>
        </div>
        <svg className="visual-svg" viewBox="0 0 320 132" aria-hidden="true">
          <circle cx="160" cy="66" r="46" fill="none" stroke="#334c601c" strokeDasharray="3 4" strokeWidth="1.2" />
          <circle cx="160" cy="66" r="27" fill="none" stroke="#334c6016" strokeWidth="1" />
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
                {p.injected && <circle cx={x} cy={y} r="8" fill="#1d6c7524" />}
                <circle
                  cx={x}
                  cy={y}
                  r={procNodes.length > 0 ? 4.4 : 3}
                  fill={p.injected ? '#1d6c75' : procNodes.length > 0 ? '#ffffff' : '#334c6030'}
                  stroke={p.injected ? '#1d6c75' : '#5f8b93'}
                  strokeWidth="1.8"
                />
              </g>
            );
          })}
          <circle cx="160" cy="66" r="14" fill={running.running ? '#1d6c7518' : 'none'} />
          <circle cx="160" cy="66" r="7.5" fill={running.running ? '#1d6c75' : '#8da1ab'} />
        </svg>
      </button>

      {/* 6. 5-Axis Readiness Radar */}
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
          <polygon points={radarPoly} fill="#23595e30" stroke="#1e6e77" strokeWidth="2.2" strokeLinejoin="round" />
          {radarVals.map((v, i) => {
            const p = radarPt(i, v);
            const lp = radarPt(i, 100, 56);
            const anchor = Math.abs(lp.x - 160) < 6 ? 'middle' : lp.x > 160 ? 'start' : 'end';
            return (
              <g key={radarLabels[i]}>
                <circle cx={p.x} cy={p.y} r="3.2" fill="#1e6e77" />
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
