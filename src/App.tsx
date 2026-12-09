import { useEffect, useMemo, useRef, useState } from 'react';
import { MODELS } from './config/models';
import { Engine, Snapshot } from './engine/Engine';
import { GrowthMode, MaterialMode } from './engine/PrintMaterial';
import { CustomTrack, TRACKS, TrackId } from './engine/Tracks';

const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const RANGE = 9; // plan view shows ±9 world units

const MATERIALS: { id: MaterialMode; name: string }[] = [
  { id: 'pla', name: 'PLA' },
  { id: 'silk', name: '丝绸' },
  { id: 'resin', name: '琥珀' },
  { id: 'jade', name: '玉石' },
];

const GROWTHS: { id: GrowthMode; name: string }[] = [
  { id: 'layer', name: '逐层打印' },
  { id: 'wave', name: '波纹扩散' },
];

export default function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const [s, setS] = useState<Snapshot | null>(null);
  const [ui, setUi] = useState(() => new URLSearchParams(location.search).get('ui') !== '0');
  const [drawing, setDrawing] = useState(false);
  const [openPop, setOpenPop] = useState<'track' | 'look' | 'physics' | null>(null);
  const [photoOpen, setPhotoOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState('');
  async function upload(file?: File) {
    if (!file) return;
    setFileError('');
    try { await engineRef.current?.loadFile(file); }
    catch (error) { setFileError(error instanceof Error ? error.message : '无法读取模型'); }
  }
  useEffect(() => {
    let depth = 0;
    const events = new AbortController();
    const opts = { signal: events.signal };
    window.addEventListener('dragenter', e => {
      if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); depth++; setDragging(true); }
    }, opts);
    window.addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); }, opts);
    window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) setDragging(false); }, opts);
    window.addEventListener('drop', e => {
      e.preventDefault(); depth = 0; setDragging(false); void upload(e.dataTransfer?.files[0]);
    }, opts);
    return () => events.abort();
  }, []);
  const wasPlaying = useRef(true);
  const eggPhoto = (window as unknown as { __EGG_PHOTO_URI?: string }).__EGG_PHOTO_URI || './assets/temple_snow_egg.jpg';

  useEffect(() => {
    if (!hostRef.current) return;
    const e = new Engine(hostRef.current, setS);
    engineRef.current = e;
    return () => e.dispose();
  }, []);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) return;
      const e = engineRef.current;
      if (!e) return;
      if (ev.code === 'Space') {
        ev.preventDefault();
        e.togglePlay();
      } else if (ev.key === 'Escape') setPhotoOpen(false);
      else if (ev.key === 'h' || ev.key === 'H') setUi((v) => !v);
      else if (ev.key === 'm' || ev.key === 'M') e.toggleSound();
      else if (ev.key === 'x' || ev.key === 'X') e.toggleXray();
      else if (/^[1-9]$/.test(ev.key)) {
        const idx = Number(ev.key) - 1;
        if (TRACKS[idx]) e.setTrack(TRACKS[idx].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!openPop) return;
    const close = (ev: Event) => {
      if (ev instanceof KeyboardEvent && ev.key !== 'Escape') return;
      if (ev instanceof PointerEvent && (ev.target as HTMLElement).closest('.popmenu')) return;
      setOpenPop(null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', close);
    };
  }, [openPop]);

  const eng = () => engineRef.current;
  const pct = s ? Math.round(s.progress * 100) : 0;
  const matLabel = MATERIALS.find((m) => m.id === s?.materialMode)?.name ?? 'PLA';

  return (
    <div className={s?.snowing ? 'root snow-bg' : 'root'}>
      <div ref={hostRef} className="host" />
      <input hidden type="file" ref={fileInput} accept=".3mf,.stl,.glb,.gltf,.obj" onChange={e => {
        void upload(e.target.files?.[0]); e.target.value = '';
      }} />
      {dragging && <div className="drop-model">松手，把模型放上热床打印</div>}
      {fileError && <button role="alert" className="file-error" onClick={() => setFileError('')}>{fileError} ×</button>}
      {s?.loading && <div className="loading">正在上热床…</div>}

      {s && ui && (
        <>
          <div className="title">
            <b>{s.modelName}</b>
            <span>{pct >= 100 ? '打印完成' : `打印中 ${pct}%`}</span>
          </div>

          <div className="models">
            {MODELS.map((m, i) => (
              <button key={m.id} className={s.modelIndex === i ? 'chip on' : 'chip'} onClick={() => eng()?.loadModel(i)}>
                {m.name}
              </button>
            ))}
            <button className="chip upload" onClick={() => fileInput.current?.click()}>＋ 传模型</button>
          </div>

          {s.free && (
            <button className="resume" onClick={() => eng()?.resumeAuto()}>
              ↺ 回到运镜
            </button>
          )}

          <button className={drawing ? 'edge-tab on' : 'edge-tab'} onClick={() => setDrawing((v) => !v)} title="在俯视图上画自己的镜头轨道">
            ✎ 画轨道
          </button>

          {drawing && engineRef.current && <DrawPanel engine={engineRef.current} s={s} onClose={() => setDrawing(false)} />}

          <div className="dock">
            <div className="bar">
              <button
                className="play"
                onClick={() => (s.finished ? eng()?.replay() : eng()?.togglePlay())}
                title={s.finished ? '重播' : '播放 / 暂停（空格）'}
              >
                {s.finished ? '↻' : s.playing ? '❚❚' : '▶'}
              </button>
              <span className="time">
                {fmt(s.time)}
                <i> / {fmt(s.duration)}</i>
              </span>
              <div className="scrub">
                <input
                  type="range"
                  min={0}
                  max={2000}
                  value={Math.round((s.time / s.duration) * 2000)}
                  onPointerDown={() => {
                    wasPlaying.current = s.playing;
                    eng()?.setPlaying(false);
                  }}
                  onChange={(e) => eng()?.seek(Number(e.target.value) / 2000)}
                  onPointerUp={() => eng()?.setPlaying(wasPlaying.current)}
                />
                <i style={{ width: `${Math.min(100, (s.time / s.duration) * 100)}%` }} />
                <em style={{ left: '80%' }} title="打印完成" />
              </div>
              <span className="pct">{pct}%</span>

              <button
                className="card-btn"
                onClick={() => eng()?.loadModel((s.modelIndex + 1) % MODELS.length)}
                title="切换下一个模型"
              >
                换模型
              </button>
              <button
                className={s.xray ? 'card-btn on' : 'card-btn'}
                onClick={() => eng()?.toggleXray()}
                title="X光透视拆解"
              >
                透视
              </button>

              <div className="popmenu">
                <button
                  className={openPop === 'track' ? 'tm-btn open' : 'tm-btn'}
                  onClick={() => setOpenPop((v) => (v === 'track' ? null : 'track'))}
                  title="运镜轨道"
                >
                  <span>运镜</span>
                  <b>{s.free ? '自由' : s.track === 'custom' ? '我的轨道' : TRACKS.find((t) => t.id === s.track)?.name}</b>
                  <i>{openPop === 'track' ? '▴' : '▾'}</i>
                </button>
                {openPop === 'track' && (
                  <div className="tm-list">
                    {TRACKS.map((t, i) => (
                      <button
                        key={t.id}
                        className={!s.free && s.track === t.id ? 'on' : ''}
                        onClick={() => {
                          eng()?.setTrack(t.id);
                          setOpenPop(null);
                        }}
                      >
                        <b>{t.name}</b>
                        <span>{t.tip}</span>
                        <kbd>{i + 1}</kbd>
                      </button>
                    ))}
                    {s.hasCustom && (
                      <button
                        className={!s.free && s.track === 'custom' ? 'on' : ''}
                        onClick={() => {
                          eng()?.setTrack('custom');
                          setOpenPop(null);
                        }}
                      >
                        <b>我的轨道</b>
                        <span>你画的镜头路线</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="popmenu">
                <button
                  className={openPop === 'look' ? 'tm-btn open' : s.xray ? 'tm-btn xray-on' : 'tm-btn'}
                  onClick={() => setOpenPop((v) => (v === 'look' ? null : 'look'))}
                  title="耗材材质、生长方式与透视"
                >
                  <span>质感</span>
                  <b>{s.xray ? `${matLabel}·透视` : matLabel}</b>
                  <i>{openPop === 'look' ? '▴' : '▾'}</i>
                </button>
                {openPop === 'look' && (
                  <div className="look-pop">
                    <div className="look-sec">
                      <span className="look-lbl">耗材</span>
                      <div className="look-grid">
                        {MATERIALS.map((m) => (
                          <button
                            key={m.id}
                            className={s.materialMode === m.id ? 'on' : ''}
                            onClick={() => eng()?.setMaterialMode(m.id)}
                          >
                            {m.name}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="look-sec">
                      <span className="look-lbl">生长</span>
                      <div className="look-grid two">
                        {GROWTHS.map((g) => (
                          <button
                            key={g.id}
                            className={s.growthMode === g.id ? 'on' : ''}
                            onClick={() => eng()?.setGrowthMode(g.id)}
                          >
                            {g.name}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="look-sec">
                      <button
                        className={s.xray ? 'xray-btn on' : 'xray-btn'}
                        onClick={() => eng()?.toggleXray()}
                      >
                        <span>X 光透视拆解</span>
                        <kbd>X</kbd>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="popmenu">
                <button className={openPop === 'physics' ? 'tm-btn open' : 'tm-btn'} aria-expanded={openPop === 'physics'}
                  onClick={() => setOpenPop(v => v === 'physics' ? null : 'physics')}>
                  <b>物理</b><i>{openPop === 'physics' ? '▴' : '▾'}</i>
                </button>
                {openPop === 'physics' && <div className="look-pop physics-pop">
                  <button className="xray-btn" disabled={s.loading} onClick={() => eng()?.togglePhysics()}>
                    {s.physics ? '关闭物理' : '开启物理'}
                  </button>
                  {s.physics && <>
                    <small>{s.physicsParts} 个零件 · {s.physicsTacked ? `还有 ${s.tackedCount} 件粘连，拖动掰活` : '拖动零件可抓扔'}{s.physicsSnapped ? ' · 脆弱处已折断' : ''}</small>
                    <div className="look-grid two">
                      {s.physicsTacked && <button onClick={() => eng()?.breakTack()}>✦ 掰活零件</button>}
                      <button disabled={!s.hasWeakPoint || s.physicsSnapped} onClick={() => eng()?.snapWeakPoint()}>⚡ 掰断脆弱处</button>
                      <button onClick={() => eng()?.resetPhysics()}>↺ 复位还原</button>
                    </div>
                  </>}
                </div>}
              </div>

              <button
                className={s.snowing ? 'egg-btn glow' : 'egg-btn'}
                onClick={() => setPhotoOpen(true)}
                title="天坛雪景实拍彩蛋"
              >
                <span>{s.snowing ? '❄' : '📷'}</span>
                <b className="egg-txt">{s.snowing ? '雪景彩蛋' : '实景'}</b>
              </button>

              <button
                className={s.soundOn && s.soundBlocked ? 'snd pulse' : 'snd'}
                onClick={() => eng()?.toggleSound()}
                title="配乐开关（M）"
              >
                {!s.soundOn ? '🔇' : s.soundBlocked ? <><span className="snd-ico">🔊</span><span className="snd-txt"> 开启配乐</span></> : '🔊'}
              </button>
            </div>
            <div className="hint">拖动画面自由查看 · 拖进度条拆解 · 1–8 切运镜 · X 透视 · M 配乐 · H 隐藏界面</div>
          </div>

          {photoOpen && (
            <div className="egg-modal" onClick={() => setPhotoOpen(false)}>
              <div className="egg-card" onClick={(e) => e.stopPropagation()}>
                <button className="egg-close" onClick={() => setPhotoOpen(false)} aria-label="关闭">
                  ✕
                </button>
                <img src={eggPhoto} alt="北京天坛祈年殿雪景实拍" />
                <div className="egg-cap">
                  <b>彩蛋 · 真实雪境中的天坛祈年殿</b>
                  <span>从指尖逐层打印，到漫天飞雪里的红墙蓝瓦</span>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Draw-your-own-track panel: draw the camera's ground path on a top-down plan of the plate.
// ---------------------------------------------------------------------------------------------
function DrawPanel({ engine, s, onClose }: { engine: Engine; s: Snapshot; onClose: () => void }) {
  const cvRef = useRef<HTMLCanvasElement>(null);
  const strokeRef = useRef<[number, number][]>([]);
  const [rev, setRev] = useState(0);
  const [, force] = useState(0);
  const cur = engine.getCustom();
  const [opt, setOpt] = useState({
    h0: cur?.h0 ?? 0.15,
    h1: cur?.h1 ?? 0.6,
    heightMode: (cur?.heightMode ?? 'ramp') as CustomTrack['heightMode'],
    look: (cur?.look ?? 'frontier') as CustomTrack['look'],
  });

  const plan = useMemo(
    () => engine.samplePlan(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.track as TrackId, s.modelIndex, s.modelName, s.loading, rev, engine]
  );

  useEffect(() => {
    const cv = cvRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d')!;
    const W = cv.width;
    const px = (x: number) => ((x / RANGE + 1) / 2) * W;
    const { R } = engine.getModelInfo();
    ctx.clearRect(0, 0, W, W);
    ctx.fillStyle = '#0c0c0e';
    ctx.fillRect(0, 0, W, W);
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (let g = -RANGE; g <= RANGE; g += 3) {
      ctx.beginPath();
      ctx.moveTo(px(g), 0);
      ctx.lineTo(px(g), W);
      ctx.moveTo(0, px(g));
      ctx.lineTo(W, px(g));
      ctx.stroke();
    }
    // print plate + model footprint
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.strokeRect(px(-3), px(-3), px(3) - px(-3), px(3) - px(-3));
    ctx.fillStyle = 'rgba(240,194,122,0.18)';
    ctx.strokeStyle = 'rgba(240,194,122,0.7)';
    ctx.beginPath();
    ctx.arc(px(0), px(0), px(R) - px(0), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '11px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('▼ 前', W / 2, W - 8);
    // current track path
    const isCustom = s.track === 'custom';
    ctx.strokeStyle = isCustom ? '#f0c27a' : 'rgba(255,255,255,0.4)';
    ctx.lineWidth = isCustom ? 2.5 : 1.5;
    ctx.setLineDash(isCustom ? [] : [4, 4]);
    ctx.beginPath();
    plan.forEach(([x, z], i) => (i ? ctx.lineTo(px(x), px(z)) : ctx.moveTo(px(x), px(z))));
    ctx.stroke();
    ctx.setLineDash([]);
    // stroke being drawn
    const st = strokeRef.current;
    if (st.length > 1) {
      ctx.strokeStyle = '#7ad0ff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      st.forEach(([x, z], i) => (i ? ctx.lineTo(px(x), px(z)) : ctx.moveTo(px(x), px(z))));
      ctx.stroke();
    }
    // live camera
    ctx.fillStyle = '#ff5a4f';
    ctx.beginPath();
    ctx.arc(px(s.camX), px(s.camZ), 5, 0, Math.PI * 2);
    ctx.fill();
  });

  const toWorld = (e: React.PointerEvent): [number, number] => {
    const r = cvRef.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 2 * RANGE - RANGE, ((e.clientY - r.top) / r.height) * 2 * RANGE - RANGE];
  };

  const commit = (pts: [number, number][]) => {
    if (pts.length < 5) return;
    engine.setCustom({ pts, ...opt });
    setRev((r) => r + 1);
  };

  const upd = (patch: Partial<typeof opt>) => {
    const n = { ...opt, ...patch };
    setOpt(n);
    const c = engine.getCustom();
    if (c) {
      engine.setCustom({ ...c, ...n }, false);
      setRev((r) => r + 1);
    }
  };

  return (
    <div className="draw">
      <div className="draw-head">
        <b>画轨道</b>
        <button onClick={onClose}>✕</button>
      </div>
      <p>在俯视图上按住鼠标画出镜头走的路线，松手立刻从头播放。黄圈是模型，红点是现在的镜头。</p>
      <canvas
        ref={cvRef}
        width={340}
        height={340}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          strokeRef.current = [toWorld(e)];
          force((n) => n + 1);
        }}
        onPointerMove={(e) => {
          if (!strokeRef.current.length) return;
          const p = toWorld(e);
          const l = strokeRef.current[strokeRef.current.length - 1];
          if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 0.18) {
            strokeRef.current.push(p);
            force((n) => n + 1);
          }
        }}
        onPointerUp={() => {
          const pts = strokeRef.current;
          strokeRef.current = [];
          commit(pts);
          force((n) => n + 1);
        }}
      />
      <label className="row">
        <span>高度方式</span>
        <select value={opt.heightMode} onChange={(e) => upd({ heightMode: e.target.value as CustomTrack['heightMode'] })}>
          <option value="ramp">起止渐变</option>
          <option value="follow">跟随打印升高</option>
        </select>
      </label>
      <label className="row">
        <span>{opt.heightMode === 'follow' ? '高出前沿' : '起始高度'}</span>
        <input type="range" min={0.05} max={2} step={0.01} value={opt.h0} onChange={(e) => upd({ h0: Number(e.target.value) })} />
      </label>
      <label className={opt.heightMode === 'follow' ? 'row dim' : 'row'}>
        <span>结束高度</span>
        <input
          type="range"
          min={0.05}
          max={2}
          step={0.01}
          value={opt.h1}
          disabled={opt.heightMode === 'follow'}
          onChange={(e) => upd({ h1: Number(e.target.value) })}
        />
      </label>
      <label className="row">
        <span>镜头看向</span>
        <select value={opt.look} onChange={(e) => upd({ look: e.target.value as CustomTrack['look'] })}>
          <option value="frontier">打印前沿</option>
          <option value="center">模型中心</option>
          <option value="ahead">行进方向</option>
        </select>
      </label>
      <div className="draw-actions">
        <button
          onClick={() => {
            engine.setCustom(null);
            setRev((r) => r + 1);
          }}
        >
          清除轨道
        </button>
        <button className="done" onClick={onClose}>
          完成
        </button>
      </div>
    </div>
  );
}
