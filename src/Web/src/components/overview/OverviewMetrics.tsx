import type { GoogleAvailabilityResult, State } from '../../model';

interface Props {
  state: State;
  diag: GoogleAvailabilityResult | null;
  onNavigateTab(tab: 'app' | 'accounts' | 'processes' | 'network' | 'sandbox' | 'extensions'): void;
}

export function OverviewMetrics({ state, diag, onNavigateTab }: Props) {
  const { proxyConfig, liveAccount, accounts, sandbox, running, shortcut } = state;
  const activeAccount = accounts.find((a) => a.isCurrent);
  const cs = sandbox.codeSandbox;

  const avgQuota = activeAccount?.quota?.models.length
    ? Math.round(activeAccount.quota.models.reduce((s, m) => s + m.remainingPercent, 0) / activeAccount.quota.models.length)
    : null;
  const quotaRingPct = avgQuota ?? (liveAccount.signedIn ? 100 : 0);

  const rOuter = 34;
  const cOuter = 2 * Math.PI * rOuter;
  const quotaOffset = cOuter * (1 - quotaRingPct / 100);

  const isUnrestricted = proxyConfig.unrestricted_sandbox && !cs.enableTerminalSandbox && cs.permissionPreset === 'AGENT_PERMISSION_PRESET_TURBO';
  const sandboxLayerPct = (proxyConfig.unrestricted_sandbox ? 55 : 15) + (!cs.enableTerminalSandbox ? 45 : 15);
  const totalProcs = running.processes.length;
  const injectedProcs = running.processes.filter((p) => p.injected).length;
  const injectedPct = totalProcs > 0 ? Math.round((injectedProcs / totalProcs) * 100) : 0;

  const rMid = 23;
  const cMid = 2 * Math.PI * rMid;
  const outerSandboxOffset = cOuter * (1 - Math.min(100, sandboxLayerPct) / 100);
  const innerProcOffset = cMid * (1 - injectedPct / 100);

  const ctxSamples = sandbox.recentContexts.slice(0, 8);
  const maxCtx = Math.max(1, ...ctxSamples.map((c) => c.contextPercent));
  const ctxPoints = (ctxSamples.length > 0 ? ctxSamples : [{ id: '0', contextPercent: 0 }, { id: '1', contextPercent: 0 }])
    .map((item, idx, arr) => {
      const x = arr.length === 1 ? 160 : 18 + (idx / (arr.length - 1)) * 284;
      const y = 62 - (ctxSamples.length > 0 ? (item.contextPercent / maxCtx) * 46 : 0);
      return { x, y, pct: item.contextPercent, id: item.id };
    });
  const linePts = ctxPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const lastX = ctxPoints[ctxPoints.length - 1].x.toFixed(1);
  const fullAreaPath = `M ${ctxPoints[0].x.toFixed(1)},66 L ${ctxPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' L ')} L ${lastX},66 Z`;

  const proxyNodeColor = proxyConfig.proxy.enabled ? '#23595e' : '#8da1ab';
  const cloudNodeColor = diag?.antigravity.state === 'ok' ? '#1b6d54' : diag?.antigravity.state === 'blocked' ? '#902c40' : '#5a9498';

  // Process Constellation (Chart 5)
  const procNodes = running.processes.slice(0, 8);
  const renderCount = running.processes.filter((p) => p.role === '渲染').length;
  const lsCount = running.processes.filter((p) => p.name.toLowerCase() === 'language_server').length;

  // 5-Axis Readiness Radar (Chart 6): Quota / Auth / Proxy / Sandbox / Extension
  const geminiModels = activeAccount?.quota?.models.filter((m) => m.displayName.toLowerCase().includes('gemini')) ?? [];
  const claudeModels = activeAccount?.quota?.models.filter((m) => m.displayName.toLowerCase().includes('claude')) ?? [];
  const geminiAvg = geminiModels.length ? Math.round(geminiModels.reduce((s, m) => s + m.remainingPercent, 0) / geminiModels.length) : (liveAccount.signedIn ? 80 : 15);
  const claudeAvg = claudeModels.length ? Math.round(claudeModels.reduce((s, m) => s + m.remainingPercent, 0) / claudeModels.length) : (liveAccount.signedIn ? 80 : 15);
  const radarVals = [
    liveAccount.signedIn ? 95 : 20,
    geminiAvg,
    claudeAvg,
    proxyConfig.proxy.enabled ? (diag?.antigravity.state === 'ok' ? 100 : 75) : 35,
    proxyConfig.unrestricted_sandbox ? 100 : 50
  ];
  const radarLabels = ['凭据', 'Gemini', 'Claude', '代理', '沙盒'];
  const radarPt = (idx: number, val: number) => {
    const angle = (-90 + idx * 72) * (Math.PI / 180);
    const radius = 32 * (Math.max(15, val) / 100);
    return { x: 46 + radius * Math.cos(angle), y: 46 + radius * Math.sin(angle) };
  };
  const radarPoly = radarVals.map((v, i) => {
    const p = radarPt(i, v);
    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }).join(' ');
  const radarGridPoly = [0, 1, 2, 3, 4].map((i) => {
    const p = radarPt(i, 100);
    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }).join(' ');

  return (
    <div className="visual-deck">
      {/* 1. Network Topology */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('network')}>
        <div className="visual-head">
          <span>网络拓扑</span>
          <strong className="mono">{proxyConfig.proxy.enabled ? `${proxyConfig.proxy.host}:${proxyConfig.proxy.port}` : '直连'}</strong>
        </div>
        <div className="visual-canvas" style={{ display: 'grid', gap: 4 }}>
          <svg className="visual-topo" viewBox="0 0 320 76" aria-hidden="true">
            <line x1="44" y1="32" x2="148" y2="32" stroke={proxyNodeColor} strokeWidth="2.4" strokeDasharray={proxyConfig.proxy.enabled ? 'none' : '5 5'} />
            <line x1="172" y1="32" x2="276" y2="32" stroke={cloudNodeColor} strokeWidth="2.4" strokeDasharray={diag ? 'none' : '5 5'} />
            <circle cx="34" cy="32" r="9.5" fill="none" stroke="#23595e" strokeWidth="2.4" />
            <circle cx="34" cy="32" r="3.8" fill="#23595e" />
            <circle cx="160" cy="32" r="12" fill={proxyConfig.proxy.enabled ? '#23595e' : 'none'} stroke={proxyNodeColor} strokeWidth="2.4" />
            {proxyConfig.proxy.enabled && <circle cx="160" cy="32" r="4" fill="#ffffff" />}
            <circle cx="286" cy="32" r="9.5" fill="none" stroke={cloudNodeColor} strokeWidth="2.4" />
            <circle cx="286" cy="32" r="3.8" fill={cloudNodeColor} />
            <text x="34" y="61" textAnchor="middle" fontSize="11" fill="#4a5e6c">客户端</text>
            <text x="160" y="61" textAnchor="middle" fontSize="11" fill="#4a5e6c">{proxyConfig.proxy.enabled ? proxyConfig.proxy_rules.dns_mode === 'fake_ip' ? 'Fake-IP' : '代理' : '直连'}</text>
            <text x="286" y="61" textAnchor="middle" fontSize="11" fill="#4a5e6c">{diag?.egress.ok ? diag.egress.country : 'CloudCode'}</text>
          </svg>
        </div>
        <div className="visual-legend">
          <span><i className="leg-dot is-ok" />IPv6 {proxyConfig.proxy_rules.ipv6_mode}</span>
          <span><i className="leg-dot is-mid" />{diag?.egress.ok ? diag.egress.ip : `${proxyConfig.proxy_rules.allowed_ports.length || '全'} 端口`}</span>
        </div>
      </button>

      {/* 2. Account Quota Donut */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('accounts')}>
        <div className="visual-head">
          <span>账号配额</span>
          <strong className="mono">{liveAccount.email ? liveAccount.email.split('@')[0] : '未登录'}</strong>
        </div>
        <div className="visual-canvas">
          <svg className="visual-donut" viewBox="0 0 88 88" aria-hidden="true">
            <g transform="rotate(-90 44 44)">
              <circle className="visual-donut-track" cx="44" cy="44" r={rOuter} />
              <circle className="visual-donut-fill" cx="44" cy="44" r={rOuter} strokeDasharray={cOuter} strokeDashoffset={quotaOffset} />
            </g>
            <text className="visual-donut-num" x="44" y="44">
              {avgQuota !== null ? `${avgQuota}%` : liveAccount.signedIn ? '在线' : '--'}
            </text>
          </svg>
          <div className="visual-stat-col">
            <strong>{activeAccount?.quota?.tier ?? (liveAccount.signedIn ? '已同步' : '待登录')}</strong>
            <small>{accounts.length} 个账号</small>
            <small>{activeAccount?.quota ? `${activeAccount.quota.models.length} 模型` : '自动同步'}</small>
          </div>
        </div>
        <div className="visual-legend">
          <span><i className={`leg-dot ${liveAccount.signedIn ? 'is-ok' : ''}`} />{liveAccount.hasRefreshToken ? '无感续期' : '访问令牌'}</span>
          {activeAccount?.quota && <span><i className="leg-dot is-mid" />{activeAccount.quota.statusText}</span>}
        </div>
      </button>

      {/* 3. Sandbox & Injection Concentric Ring */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('sandbox')}>
        <div className="visual-head">
          <span>沙盒注入</span>
          <strong>{isUnrestricted ? '无限制' : cs.enableTerminalSandbox ? '终端沙盒' : '自定义'}</strong>
        </div>
        <div className="visual-canvas">
          <svg className="visual-donut" viewBox="0 0 88 88" aria-hidden="true">
            <g transform="rotate(-90 44 44)">
              <circle className="visual-donut-track" cx="44" cy="44" r={rOuter} />
              <circle className="visual-donut-fill" cx="44" cy="44" r={rOuter} strokeDasharray={cOuter} strokeDashoffset={outerSandboxOffset} />
              <circle className="visual-donut-track" cx="44" cy="44" r={rMid} strokeWidth="4.5" />
              <circle className="visual-donut-sub" cx="44" cy="44" r={rMid} strokeDasharray={cMid} strokeDashoffset={innerProcOffset} />
            </g>
            <text className="visual-donut-num" x="44" y="44" style={{ fontSize: 12 }}>
              {totalProcs > 0 ? `${injectedProcs}/${totalProcs}` : '待命'}
            </text>
          </svg>
          <div className="visual-stat-col">
            <strong>{proxyConfig.unrestricted_sandbox ? '旁路已开启' : '默认隔离'}</strong>
            <small>终端沙盒 {cs.enableTerminalSandbox ? '开' : '关'}</small>
            <small>{totalProcs > 0 ? `已注入 ${injectedProcs}/${totalProcs}` : '未启动'}</small>
          </div>
        </div>
        <div className="visual-legend">
          <span><i className={`leg-dot ${proxyConfig.unrestricted_sandbox ? 'is-ok' : ''}`} />旁路 {proxyConfig.unrestricted_sandbox ? '开' : '关'}</span>
          <span><i className={`leg-dot ${injectedProcs > 0 ? 'is-mid' : ''}`} />子进程 {proxyConfig.child_injection ? '继承' : '关'}</span>
        </div>
      </button>

      {/* 4. Context Dotted Curve */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('extensions')}>
        <div className="visual-head">
          <span>上下文负载</span>
          <strong>{sandbox.recentContexts.length} 会话</strong>
        </div>
        <div className="visual-canvas" style={{ display: 'grid', gap: 4 }}>
          <svg className="visual-bars" viewBox="0 0 320 76" aria-hidden="true">
            <defs>
              <linearGradient id="ctxGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#23595e" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#23595e" stopOpacity="0" />
              </linearGradient>
            </defs>
            <line x1="12" y1="66" x2="308" y2="66" stroke="#334c6024" strokeWidth="1" />
            {ctxSamples.length > 0 && <path d={fullAreaPath} fill="url(#ctxGrad)" />}
            <polyline fill="none" stroke={ctxSamples.length > 0 ? '#5a9498' : '#334c6030'} strokeWidth="2" strokeLinejoin="round" points={linePts} />
            {ctxPoints.map((pt, idx) => (
              <circle
                key={pt.id + idx}
                cx={pt.x}
                cy={pt.y}
                r={idx === 0 && ctxSamples.length > 0 ? 4.2 : 3.2}
                fill={idx === 0 && ctxSamples.length > 0 ? '#23595e' : ctxSamples.length > 0 ? '#ffffff' : '#334c6040'}
                stroke="#23595e"
                strokeWidth="2"
              />
            ))}
          </svg>
        </div>
        <div className="visual-legend">
          <span><i className="leg-dot is-ok" />Markdown {proxyConfig.extensions?.markdown_context_menu !== false ? '开' : '关'}</span>
          <span><i className="leg-dot is-mid" />{ctxSamples[0] ? `${ctxSamples[0].id.slice(0, 6)} · ${ctxSamples[0].contextPercent.toFixed(0)}%` : '无记录'}</span>
        </div>
      </button>

      {/* 5. Process Constellation Star SVG */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('processes')}>
        <div className="visual-head">
          <span>进程星图</span>
          <strong>{totalProcs > 0 ? `${totalProcs} 个进程` : '未运行'}</strong>
        </div>
        <div className="visual-canvas">
          <svg className="visual-donut" viewBox="0 0 88 88" aria-hidden="true">
            <circle cx="44" cy="44" r="30" fill="none" stroke="#334c6020" strokeDasharray="3 3" strokeWidth="1.2" />
            {(procNodes.length > 0 ? procNodes : [{ pid: 0, injected: false }]).map((p, i, arr) => {
              const a = (-90 + (i / Math.max(1, arr.length)) * 360) * (Math.PI / 180);
              const x = 44 + 30 * Math.cos(a);
              const y = 44 + 30 * Math.sin(a);
              return (
                <g key={p.pid + '-' + i}>
                  {procNodes.length > 0 && <line x1="44" y1="44" x2={x} y2={y} stroke={p.injected ? '#23595e' : '#94a7b0'} strokeWidth="1.4" />}
                  <circle cx={x} cy={y} r={procNodes.length > 0 ? 4.2 : 3} fill={p.injected ? '#23595e' : procNodes.length > 0 ? '#ffffff' : '#334c6030'} stroke={p.injected ? '#23595e' : '#5a9498'} strokeWidth="1.8" />
                </g>
              );
            })}
            <circle cx="44" cy="44" r="7" fill={running.running ? '#23595e' : '#8da1ab'} />
          </svg>
          <div className="visual-stat-col">
            <strong>{running.running ? `主 PID ${running.mainPid ?? '-'}` : '等待启动'}</strong>
            <small>渲染 {renderCount} · LS {lsCount}</small>
            <small>{injectedProcs > 0 ? `已注入 ${injectedProcs} 个` : '点击查看进程树'}</small>
          </div>
        </div>
        <div className="visual-legend">
          <span><i className={`leg-dot ${running.running ? 'is-ok' : ''}`} />{running.running ? '活动' : '空闲'}</span>
          <span><i className={`leg-dot ${shortcut.exists ? 'is-mid' : ''}`} />快捷方式 {shortcut.exists ? '已建' : '未建'}</span>
        </div>
      </button>

      {/* 6. 5-Axis Readiness Radar SVG */}
      <button type="button" className="visual-block" onClick={() => onNavigateTab('app')}>
        <div className="visual-head">
          <span>能力雷达</span>
          <strong>{Math.round(radarVals.reduce((s, v) => s + v, 0) / radarVals.length)} 分</strong>
        </div>
        <div className="visual-canvas">
          <svg className="visual-donut" viewBox="0 0 92 92" aria-hidden="true">
            <polygon points={radarGridPoly} fill="none" stroke="#334c6028" strokeWidth="1.2" />
            {[0, 1, 2, 3, 4].map((i) => {
              const p = radarPt(i, 100);
              return <line key={i} x1="46" y1="46" x2={p.x} y2={p.y} stroke="#334c6020" strokeWidth="1" />;
            })}
            <polygon points={radarPoly} fill="#23595e28" stroke="#23595e" strokeWidth="2" strokeLinejoin="round" />
            {radarVals.map((v, i) => {
              const p = radarPt(i, v);
              return <circle key={radarLabels[i]} cx={p.x} cy={p.y} r="2.8" fill="#23595e" />;
            })}
          </svg>
          <div className="visual-stat-col">
            <strong>Gemini {geminiAvg}% / Claude {claudeAvg}%</strong>
            <small>凭据 · 模型 · 代理 · 沙盒</small>
            <small>日志 {proxyConfig.log_level.toUpperCase()}</small>
          </div>
        </div>
        <div className="visual-legend">
          <span><i className="leg-dot is-ok" />Gemini {geminiAvg}%</span>
          <span><i className="leg-dot is-mid" />Claude {claudeAvg}%</span>
        </div>
      </button>
    </div>
  );
}
