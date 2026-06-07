import { useState, useEffect, useCallback, useRef } from "react";
import "./index.css";

/* ─── Types ─────────────────────────────────────────────── */
interface CrashEntry {
  id: string;
  multiplier: number;
  crashTime: string;
  crashSeconds: number;
}

interface PredictionRecord {
  id: string;
  betTime: string;
  betSeconds: number;
  targetMult: number;
  status: "pending" | "won" | "lost";
  correction: number;
  timestamp: number;
  crashRef?: string; // crash time that triggered this prediction
}

interface FeedbackEntry {
  id: string;
  predicted: string;
  target: number;
  actual: number;
  success: boolean;
  correction: number;
  timestamp: number;
  source: "manual" | "button";
}

interface Calibration {
  entryBuffer: number;
  kFactor: number;
  cooldown: number;
  adjustments: number;
  successRate: number;
  avgCorrection: number;
}

interface LivePrediction {
  betTime: string;
  betSeconds: number;
  nextRoundStart: string;
  confidence: number;
  method: string;
  avgCooldown: number;
  timeToTarget: number;
  targetMultiplier: number;
}

/* ─── Constants ─────────────────────────────────────────── */
const DEFAULT_CAL: Calibration = {
  entryBuffer: 8,
  kFactor: 85,
  cooldown: 63,
  adjustments: 0,
  successRate: 100,
  avgCorrection: 0,
};

/* ─── Utils ─────────────────────────────────────────────── */
function timeToSec(t: string): number {
  const p = t.split(":").map(Number);
  if (p.length !== 3 || p.some(isNaN)) return -1;
  const [h, m, s] = p;
  if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) return -1;
  return h * 3600 + m * 60 + s;
}

function secToTime(total: number): string {
  const w = ((total % 86400) + 86400) % 86400;
  const h = Math.floor(w / 3600);
  const m = Math.floor((w % 3600) / 60);
  const s = Math.floor(w % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function fmtCountdown(diff: number): string {
  if (diff <= 0) return "00:00";
  return `${String(Math.floor(diff / 60)).padStart(2, "0")}:${String(Math.floor(diff % 60)).padStart(2, "0")}`;
}

function nowSec(): number {
  const n = new Date();
  return n.getHours() * 3600 + n.getMinutes() * 60 + n.getSeconds();
}

function multBadge(m: number) {
  if (m >= 10) return "badge badge-purple";
  if (m >= 5)  return "badge badge-green";
  if (m >= 3)  return "badge badge-orange";
  return "badge badge-red";
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/* ─── Prediction engine ─────────────────────────────────── */
function computePred(entries: CrashEntry[], target: number, cal: Calibration): LivePrediction | null {
  if (entries.length === 0) return null;
  const sorted = [...entries].sort((a, b) => a.crashSeconds - b.crashSeconds);
  const latest = sorted[sorted.length - 1];

  let avgCooldown = cal.cooldown;
  if (entries.length >= 2) {
    const intervals: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      const d = sorted[i].crashSeconds - sorted[i - 1].crashSeconds;
      if (d > 5 && d < 1200) intervals.push(d);
    }
    if (intervals.length > 0) {
      const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
      const flyAvg = sorted.slice(0, -1).map(e => Math.log(e.multiplier) * cal.kFactor).reduce((a, b) => a + b, 0) / (sorted.length - 1);
      avgCooldown = Math.max(5, avg - flyAvg);
    }
  }

  const nextStart = latest.crashSeconds + avgCooldown;
  const toTarget = Math.log(target) * cal.kFactor;
  const betSec = nextStart + toTarget - cal.entryBuffer;

  let conf = 42;
  if (entries.length >= 2) conf += 13;
  if (entries.length >= 3) conf += 8;
  if (entries.length >= 5) conf += 8;
  if (entries.length >= 8) conf += 5;
  if (cal.adjustments >= 3) conf += 8;
  if (cal.adjustments >= 6) conf += 6;
  conf = Math.min(conf, 94);

  const method =
    cal.adjustments >= 5 ? `Auto-calibré (${cal.adjustments} corrections)` :
    entries.length >= 5  ? "Analyse multi-cycles" :
    entries.length >= 2  ? "Double cycle" :
    "Modèle théorique";

  return {
    betTime: secToTime(betSec),
    betSeconds: betSec,
    nextRoundStart: secToTime(nextStart),
    confidence: conf,
    method,
    avgCooldown: Math.round(avgCooldown),
    timeToTarget: Math.round(toTarget),
    targetMultiplier: target,
  };
}

/* ─── Auto-correction engine ────────────────────────────── */
function applyCorrection(
  cal: Calibration,
  actual: number,
  target: number,
  fbs: FeedbackEntry[]
): { newCal: Calibration; correction: number; success: boolean } {
  const success = actual >= target;
  const LR = 0.35;
  let buf = cal.entryBuffer;
  let kf  = cal.kFactor;
  let cd  = cal.cooldown;
  let correction = 0;

  if (!success) {
    const frac = actual > 1 ? Math.log(actual) / Math.log(target) : 0;
    if (frac < 0.3) {
      kf  = kf  * (1 - LR * 0.15);
      cd  = Math.max(10, cd * (1 - LR * 0.05));
      correction = Math.round((1 - frac) * 12);
    } else if (frac < 0.7) {
      correction = Math.round((1 - frac) * 8);
      kf = kf * (1 - LR * 0.05);
    } else {
      correction = Math.round((1 - frac) * 5);
    }
    buf = Math.min(buf + correction, 90);
  } else {
    buf = Math.max(5, buf - 1.5);
  }

  const total     = fbs.length + 1;
  const wins      = fbs.filter(f => f.success).length + (success ? 1 : 0);
  const succRate  = Math.round((wins / total) * 100);
  const failCorrs = [...fbs.filter(f => !f.success).map(f => f.correction), ...(!success && correction > 0 ? [correction] : [])];
  const avgCorr   = failCorrs.length ? Math.round(failCorrs.reduce((a, b) => a + b, 0) / failCorrs.length) : 0;

  return {
    newCal: {
      entryBuffer: Math.round(buf * 10) / 10,
      kFactor: Math.round(kf * 100) / 100,
      cooldown: Math.round(cd * 10) / 10,
      adjustments: cal.adjustments + 1,
      successRate: succRate,
      avgCorrection: avgCorr,
    },
    correction,
    success,
  };
}

/* ─── Component ─────────────────────────────────────────── */
export default function App() {
  const [entries,    setEntries]    = useState<CrashEntry[]>([]);
  const [predHistory, setPredHistory] = useState<PredictionRecord[]>([]);
  const [feedbacks,  setFeedbacks]  = useState<FeedbackEntry[]>([]);
  const [cal,        setCal]        = useState<Calibration>(DEFAULT_CAL);

  const [multIn,   setMultIn]   = useState("");
  const [timeIn,   setTimeIn]   = useState("");
  const [targetM,  setTargetM]  = useState(3);
  const [actualIn, setActualIn] = useState("");
  const [actualErr,setActualErr]= useState("");
  const [addErr,   setAddErr]   = useState("");

  const [livePred, setLivePred] = useState<LivePrediction | null>(null);
  const [countdown, setCd]      = useState<string | null>(null);
  const [nowTime,   setNowTime] = useState(secToTime(nowSec()));
  const [lastFb,    setLastFb]  = useState<{ success: boolean; msg: string } | null>(null);
  const [lastAddId, setLastAddId] = useState<string | null>(null);

  const multRef = useRef<HTMLInputElement>(null);

  /* clock */
  useEffect(() => {
    const i = setInterval(() => setNowTime(secToTime(nowSec())), 1000);
    return () => clearInterval(i);
  }, []);

  /* countdown */
  useEffect(() => {
    if (!livePred) { setCd(null); return; }
    const upd = () => {
      const diff = livePred.betSeconds - nowSec();
      if (diff < -30) setCd("past");
      else if (diff <= 0) setCd("now");
      else setCd(fmtCountdown(diff));
    };
    upd();
    const i = setInterval(upd, 1000);
    return () => clearInterval(i);
  }, [livePred]);

  const recalc = useCallback((ents: CrashEntry[], tgt: number, c: Calibration) => {
    setLivePred(computePred(ents, tgt, c));
  }, []);

  /* toast helper */
  const showToast = (success: boolean, msg: string) => {
    setLastFb({ success, msg });
    setTimeout(() => setLastFb(null), 4000);
  };

  /* Add crash → generates a prediction record */
  const handleAddCrash = () => {
    setAddErr("");
    const mult = parseFloat(multIn.replace(",", "."));
    if (isNaN(mult) || mult < 1.01) { setAddErr("Multiplicateur invalide (min 1.01)"); return; }
    const secs = timeToSec(timeIn.trim());
    if (secs < 0) { setAddErr("Format invalide — HH:MM:SS requis"); return; }

    const entry: CrashEntry = { id: crypto.randomUUID(), multiplier: mult, crashTime: timeIn.trim(), crashSeconds: secs };
    const updEntries = [...entries, entry];
    setEntries(updEntries);
    setLastAddId(entry.id);
    setTimeout(() => setLastAddId(null), 2000);

    const pred = computePred(updEntries, targetM, cal);
    setLivePred(pred);

    if (pred) {
      const rec: PredictionRecord = {
        id: crypto.randomUUID(),
        betTime: pred.betTime,
        betSeconds: pred.betSeconds,
        targetMult: targetM,
        status: "pending",
        correction: 0,
        timestamp: Date.now(),
        crashRef: timeIn.trim(),
      };
      setPredHistory(prev => [rec, ...prev].slice(0, 30));
    }

    setMultIn("");
    setTimeIn("");
    multRef.current?.focus();
  };

  const handleRemoveCrash = (id: string) => {
    const upd = entries.filter(e => e.id !== id);
    setEntries(upd);
    recalc(upd, targetM, cal);
  };

  const handleTargetChange = (v: number) => {
    setTargetM(v);
    recalc(entries, v, cal);
  };

  /* Won / Lost button on history row */
  const handlePredOutcome = (recId: string, won: boolean) => {
    const rec = predHistory.find(r => r.id === recId);
    if (!rec || rec.status !== "pending") return;

    // Assume crashed at 55% of target if lost, or 120% if won
    const assumedActual = won ? rec.targetMult * 1.2 : rec.targetMult * 0.55;
    const { newCal, correction, success } = applyCorrection(cal, assumedActual, rec.targetMult, feedbacks);

    const fb: FeedbackEntry = {
      id: crypto.randomUUID(),
      predicted: rec.betTime,
      target: rec.targetMult,
      actual: assumedActual,
      success,
      correction,
      timestamp: Date.now(),
      source: "button",
    };

    setCal(newCal);
    setFeedbacks(prev => [...prev, fb]);
    setPredHistory(prev =>
      prev.map(r => r.id === recId ? { ...r, status: won ? "won" : "lost", correction } : r)
    );
    recalc(entries, targetM, newCal);

    showToast(
      won,
      won
        ? "Gagné ✓ — prédiction validée, buffer légèrement réduit"
        : `Perdu — modèle corrigé (+${correction}s de buffer)`
    );
  };

  /* Manual multiplier result */
  const handleManualResult = () => {
    setActualErr("");
    const actual = parseFloat(actualIn.replace(",", "."));
    if (isNaN(actual) || actual < 1.0) { setActualErr("Valeur invalide"); return; }
    if (!livePred) return;

    const { newCal, correction, success } = applyCorrection(cal, actual, targetM, feedbacks);
    const fb: FeedbackEntry = {
      id: crypto.randomUUID(),
      predicted: livePred.betTime,
      target: targetM,
      actual,
      success,
      correction,
      timestamp: Date.now(),
      source: "manual",
    };

    setCal(newCal);
    setFeedbacks(prev => [...prev, fb]);
    setActualIn("");
    recalc(entries, targetM, newCal);
    showToast(
      success,
      success
        ? `${actual.toFixed(2)}× atteint — prédiction validée`
        : `${actual.toFixed(2)}× < ${targetM}× — modèle corrigé (+${correction}s)`
    );
  };

  const handleReset = () => {
    setEntries([]); setFeedbacks([]); setPredHistory([]);
    setCal(DEFAULT_CAL); setLivePred(null);
    setActualIn(""); setMultIn(""); setTimeIn("");
  };

  /* derived */
  const isNow   = countdown === "now";
  const isSoon  = countdown && countdown !== "past" && countdown !== "now" && livePred
    ? livePred.betSeconds - nowSec() <= 30 : false;

  const confColor = (c: number) =>
    c >= 75 ? "hsl(175,70%,55%)" : c >= 60 ? "hsl(45,90%,55%)" : "hsl(265,70%,65%)";

  const calLabel = cal.adjustments === 0 ? "Défaut"
    : cal.adjustments < 3          ? "En apprentissage"
    : cal.successRate >= 70        ? "Précis"
    : cal.successRate >= 50        ? "En correction"
    : "Ajustement fort";

  const calColor = cal.adjustments === 0 ? "hsl(215,20%,50%)"
    : cal.successRate >= 70 ? "hsl(175,70%,60%)"
    : cal.successRate >= 50 ? "hsl(45,90%,60%)"
    : "hsl(0,72%,65%)";

  const wonCount  = predHistory.filter(r => r.status === "won").length;
  const lostCount = predHistory.filter(r => r.status === "lost").length;
  const pendCount = predHistory.filter(r => r.status === "pending").length;

  return (
    <div className="min-h-screen px-4 py-6 md:py-8">
      <div className="max-w-6xl mx-auto">

        {/* Header */}
        <div className="flex items-center justify-between mb-6 animate-fade-in">
          <div>
            <div className="flex items-center gap-3 mb-1">
              <span className="text-3xl rocket-icon">🚀</span>
              <h1 className="text-2xl md:text-3xl font-bold glow-text" style={{ color: "hsl(265,80%,75%)" }}>
                CosmoX Predictor
              </h1>
            </div>
            <p className="text-xs" style={{ color: "hsl(215,20%,45%)" }}>Prédicteur auto-calibré — bet261.mg CosmoX</p>
          </div>
          <div className="text-right">
            <div className="font-mono text-xl font-bold" style={{ color: "hsl(175,70%,60%)" }}>{nowTime}</div>
            <div className="text-xs" style={{ color: "hsl(215,20%,40%)" }}>Heure locale</div>
          </div>
        </div>

        {/* Toast */}
        {lastFb && (
          <div className="animate-slide-in-up rounded-xl p-3 mb-5 flex items-center gap-3"
            style={{ background: lastFb.success ? "hsla(175,70%,40%,0.14)" : "hsla(265,70%,55%,0.12)", border: `1px solid ${lastFb.success ? "hsla(175,70%,50%,0.4)" : "hsla(265,70%,55%,0.35)"}` }}>
            <span className="text-xl">{lastFb.success ? "✅" : "🔧"}</span>
            <span className="text-sm font-medium" style={{ color: lastFb.success ? "hsl(175,70%,65%)" : "hsl(265,70%,75%)" }}>
              {lastFb.msg}
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">

          {/* ── LEFT ── */}
          <div className="lg:col-span-4 flex flex-col gap-4">

            {/* Crash input */}
            <div className="glass-card rounded-xl p-5 animate-slide-in-up">
              <h2 className="text-xs font-semibold uppercase tracking-widest mb-4" style={{ color: "hsl(265,70%,70%)" }}>Ajouter un crash observé</h2>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs mb-1.5" style={{ color: "hsl(215,20%,55%)" }}>Multiplicateur de crash</label>
                  <input ref={multRef} className="input-field" inputMode="decimal" placeholder="Ex: 2.36"
                    value={multIn} onChange={e => setMultIn(e.target.value)} onKeyDown={e => e.key === "Enter" && handleAddCrash()} />
                </div>
                <div>
                  <label className="block text-xs mb-1.5" style={{ color: "hsl(215,20%,55%)" }}>Heure du crash (HH:MM:SS)</label>
                  <input className="input-field" placeholder="Ex: 19:50:04"
                    value={timeIn} onChange={e => setTimeIn(e.target.value)} onKeyDown={e => e.key === "Enter" && handleAddCrash()} />
                </div>
                {addErr && <p className="text-xs animate-fade-in" style={{ color: "hsl(0,72%,62%)" }}>⚠ {addErr}</p>}
                <button className="btn-primary w-full" onClick={handleAddCrash}>+ Ajouter et Prédire</button>
              </div>
            </div>

            {/* Target */}
            <div className="glass-card rounded-xl p-4">
              <h2 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: "hsl(265,70%,70%)" }}>Multiplicateur cible</h2>
              <div className="grid grid-cols-4 gap-2 mb-3">
                {[2,3,5,10].map(v => (
                  <button key={v} onClick={() => handleTargetChange(v)} className="py-2 rounded-lg text-sm font-bold transition-all duration-200"
                    style={{ background: targetM===v ? "linear-gradient(135deg,hsl(265,80%,55%),hsl(265,80%,45%))" : "hsla(220,15%,14%,0.8)",
                      color: targetM===v ? "white" : "hsl(215,20%,60%)", border: targetM===v ? "1px solid hsla(265,80%,70%,0.5)" : "1px solid hsla(220,15%,20%,0.5)",
                      boxShadow: targetM===v ? "0 0 12px hsla(265,80%,60%,0.3)" : "none" }}>{v}×</button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs whitespace-nowrap" style={{ color: "hsl(215,20%,50%)" }}>Perso:</span>
                <input className="input-field" style={{ padding:"0.4rem 0.7rem", fontSize:"0.85rem" }}
                  type="number" min="1.5" max="100" step="0.5" value={targetM}
                  onChange={e => handleTargetChange(parseFloat(e.target.value)||3)} />
              </div>
            </div>

            {/* Calibration */}
            <div className="glass-card rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: "hsl(265,70%,70%)" }}>Calibration auto</h2>
                <span className="badge" style={{ background: "hsla(265,60%,50%,0.1)", color: calColor, border: `1px solid ${calColor}44` }}>{calLabel}</span>
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span style={{ color: "hsl(215,20%,50%)" }}>Buffer d'entrée</span>
                  <span className="font-mono font-semibold" style={{ color: "hsl(265,60%,75%)" }}>{cal.entryBuffer.toFixed(1)}s</span>
                </div>
                <div className="flex justify-between">
                  <span style={{ color: "hsl(215,20%,50%)" }}>Corrections</span>
                  <span className="font-mono font-semibold" style={{ color: "hsl(265,60%,75%)" }}>{cal.adjustments}</span>
                </div>
                {cal.adjustments > 0 && (
                  <div className="flex justify-between">
                    <span style={{ color: "hsl(215,20%,50%)" }}>Taux de succès</span>
                    <span className="font-mono font-semibold" style={{ color: confColor(cal.successRate) }}>{cal.successRate}%</span>
                  </div>
                )}
              </div>
              <div className="mt-3 progress-bar-track">
                <div className="progress-bar-fill" style={{ width: `${cal.adjustments===0?10:Math.min(100,cal.successRate)}%`, background: `linear-gradient(90deg,${calColor},${calColor}88)` }} />
              </div>
              {cal.adjustments > 0 && (
                <button onClick={handleReset} className="text-xs mt-3" style={{ background:"none", border:"none", cursor:"pointer", color:"hsl(0,60%,55%)", textDecoration:"underline" }}>
                  Réinitialiser
                </button>
              )}
            </div>

            {/* Crash history */}
            {entries.length > 0 && (
              <div className="glass-card rounded-xl p-4 animate-slide-in-up">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: "hsl(265,70%,70%)" }}>Crashs ({entries.length})</h2>
                  <button onClick={() => { setEntries([]); setLivePred(null); }}
                    style={{ fontSize:"0.7rem", color:"hsl(0,60%,55%)", cursor:"pointer", background:"none", border:"none", textDecoration:"underline" }}>Effacer</button>
                </div>
                <div className="overflow-y-auto scrollbar-thin" style={{ maxHeight:"160px" }}>
                  <table>
                    <thead><tr><th>Mult.</th><th>Heure</th><th></th></tr></thead>
                    <tbody>
                      {[...entries].reverse().map(e => (
                        <tr key={e.id} className={e.id===lastAddId?"animate-fade-in":""} style={{ background: e.id===lastAddId?"hsla(265,60%,60%,0.08)":"transparent" }}>
                          <td><span className={multBadge(e.multiplier)}>{e.multiplier.toFixed(2)}×</span></td>
                          <td style={{ fontFamily:"var(--app-font-mono)", color:"hsl(215,30%,70%)", fontSize:"0.82rem" }}>{e.crashTime}</td>
                          <td><button className="btn-ghost" onClick={() => handleRemoveCrash(e.id)}>✕</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* ── RIGHT ── */}
          <div className="lg:col-span-8 flex flex-col gap-4">

            {livePred ? (
              <>
                {/* Main prediction */}
                <div className="glass-card rounded-xl p-6 animate-slide-in-up"
                  style={{ border: isNow ? "1px solid hsla(175,70%,55%,0.6)" : isSoon ? "1px solid hsla(265,80%,65%,0.5)" : "1px solid hsla(265,50%,50%,0.15)",
                    boxShadow: isNow ? "0 0 30px hsla(175,70%,45%,0.25)" : isSoon ? "0 0 20px hsla(265,80%,65%,0.2)" : "none" }}>

                  <div className="flex items-center justify-between mb-4">
                    <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: "hsl(265,70%,70%)" }}>Prédiction en cours</h2>
                    <div className="flex items-center gap-2">
                      {cal.adjustments > 0 && <span className="badge badge-green">🔧 Calibré</span>}
                      <span className={`badge ${isNow ? "badge-green" : "badge-purple"}`}>Cible {livePred.targetMultiplier}×</span>
                    </div>
                  </div>

                  <div className="text-center mb-5">
                    <p className="text-xs uppercase tracking-widest mb-2" style={{ color: "hsl(215,20%,45%)" }}>Heure recommandée pour miser</p>
                    <div className={`text-5xl md:text-6xl font-bold font-mono ${isNow ? "accent-glow-text countdown-tick" : "glow-text"}`}
                      style={{ color: isNow ? "hsl(175,70%,60%)" : "hsl(265,80%,80%)" }}>
                      {livePred.betTime}
                    </div>

                    <div className="mt-4 flex items-center justify-center">
                      {isNow ? (
                        <div className="text-xl font-bold px-6 py-2 rounded-full countdown-tick"
                          style={{ background: "linear-gradient(135deg,hsl(175,70%,40%),hsl(175,70%,30%))", color: "white", boxShadow: "0 0 20px hsla(175,70%,45%,0.5)" }}>
                          MISEZ MAINTENANT !
                        </div>
                      ) : countdown === "past" ? (
                        <span style={{ color: "hsl(215,20%,40%)", fontSize: "0.85rem" }}>Créneau passé — marquez le résultat dans l'historique</span>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="text-xs" style={{ color: "hsl(215,20%,50%)" }}>Dans:</span>
                          <span className={`text-2xl font-bold font-mono ${isSoon?"countdown-tick":""}`}
                            style={{ color: isSoon ? "hsl(30,90%,65%)" : "hsl(265,60%,70%)" }}>{countdown}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {countdown && countdown !== "past" && countdown !== "now" && (
                    <div className="mb-4 progress-bar-track">
                      <div className="progress-bar-fill"
                        style={{ width: `${Math.max(0,Math.min(100,100-((livePred.betSeconds-nowSec())/(livePred.avgCooldown+livePred.timeToTarget))*100))}%` }} />
                    </div>
                  )}

                  <div className="flex gap-2 mb-4 text-xs">
                    <div className="stat-card flex-1 text-center">
                      <div style={{ color: "hsl(215,20%,45%)" }} className="mb-1">Prochain round</div>
                      <div className="font-mono font-semibold" style={{ color: "hsl(265,60%,75%)" }}>{livePred.nextRoundStart}</div>
                    </div>
                    <div className="stat-card flex-1 text-center">
                      <div style={{ color: "hsl(215,20%,45%)" }} className="mb-1">Cooldown</div>
                      <div className="font-mono font-semibold" style={{ color: "hsl(265,60%,75%)" }}>{livePred.avgCooldown}s</div>
                    </div>
                    <div className="stat-card flex-1 text-center">
                      <div style={{ color: "hsl(215,20%,45%)" }} className="mb-1">Vers {livePred.targetMultiplier}×</div>
                      <div className="font-mono font-semibold" style={{ color: "hsl(265,60%,75%)" }}>~{livePred.timeToTarget}s</div>
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span style={{ color: "hsl(215,20%,50%)" }}>Confiance · {livePred.method}</span>
                      <span style={{ color: confColor(livePred.confidence), fontWeight:600 }}>{livePred.confidence}%</span>
                    </div>
                    <div className="progress-bar-track">
                      <div className="progress-bar-fill"
                        style={{ width:`${livePred.confidence}%`, background:`linear-gradient(90deg,${confColor(livePred.confidence)},${confColor(livePred.confidence)}88)` }} />
                    </div>
                  </div>
                </div>

                {/* Manual result input */}
                <div className="glass-card rounded-xl p-4 animate-slide-in-up"
                  style={{ border: "1px solid hsla(175,70%,45%,0.18)" }}>
                  <div className="flex items-center gap-2 mb-3">
                    <span>🎯</span>
                    <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: "hsl(175,70%,65%)" }}>
                      Résultat réel (multiplicateur exact)
                    </h2>
                  </div>
                  <div className="flex gap-3 items-end">
                    <div className="flex-1">
                      <input className="input-field" inputMode="decimal" placeholder={`Mult. obtenu (cible: ${livePred.targetMultiplier}×)`}
                        value={actualIn} onChange={e => setActualIn(e.target.value)} onKeyDown={e => e.key === "Enter" && handleManualResult()} />
                    </div>
                    <button className="btn-primary" style={{ whiteSpace:"nowrap", padding:"0.65rem 1.2rem" }} onClick={handleManualResult}>
                      Corriger →
                    </button>
                  </div>
                  {actualErr && <p className="text-xs mt-2 animate-fade-in" style={{ color: "hsl(0,72%,62%)" }}>⚠ {actualErr}</p>}
                </div>

                {/* ── PREDICTION HISTORY ── */}
                <div className="glass-card rounded-xl p-5 animate-slide-in-up">
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-3">
                      <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: "hsl(265,70%,70%)" }}>
                        Historique des prédictions
                      </h2>
                      <span className="badge badge-purple">{predHistory.length}</span>
                    </div>
                    {predHistory.length > 0 && (
                      <div className="flex items-center gap-3 text-xs">
                        <span style={{ color: "hsl(175,70%,55%)" }}>✓ {wonCount} gagné</span>
                        <span style={{ color: "hsl(0,72%,62%)" }}>✗ {lostCount} perdu</span>
                        {pendCount > 0 && <span style={{ color: "hsl(215,20%,50%)" }}>⏳ {pendCount}</span>}
                      </div>
                    )}
                  </div>

                  {predHistory.length === 0 ? (
                    <div className="text-center py-6" style={{ color: "hsl(215,20%,40%)" }}>
                      <div className="text-2xl mb-2">📋</div>
                      <p className="text-xs">Les prédictions apparaîtront ici après chaque crash ajouté</p>
                    </div>
                  ) : (
                    <div className="overflow-y-auto scrollbar-thin" style={{ maxHeight: "320px" }}>
                      <table>
                        <thead>
                          <tr>
                            <th>Heure de mise</th>
                            <th>Cible</th>
                            <th>Basé sur</th>
                            <th>Résultat</th>
                          </tr>
                        </thead>
                        <tbody>
                          {predHistory.map((rec, idx) => (
                            <tr key={rec.id} className={idx === 0 ? "animate-fade-in" : ""}
                              style={{ background: rec.status === "won" ? "hsla(175,70%,40%,0.05)" : rec.status === "lost" ? "hsla(0,72%,55%,0.05)" : "transparent" }}>
                              <td>
                                <span className="font-mono font-bold text-sm" style={{ color: "hsl(265,80%,80%)" }}>
                                  {rec.betTime}
                                </span>
                                <div className="text-xs mt-0.5" style={{ color: "hsl(215,20%,38%)" }}>
                                  {fmtTime(rec.timestamp)}
                                </div>
                              </td>
                              <td>
                                <span className={multBadge(rec.targetMult)}>{rec.targetMult}×</span>
                              </td>
                              <td>
                                <span className="font-mono text-xs" style={{ color: "hsl(215,20%,55%)" }}>
                                  {rec.crashRef || "—"}
                                </span>
                              </td>
                              <td>
                                {rec.status === "pending" ? (
                                  <div className="flex gap-1.5">
                                    <button
                                      onClick={() => handlePredOutcome(rec.id, true)}
                                      className="rounded-lg px-3 py-1.5 text-xs font-bold transition-all duration-150"
                                      style={{ background: "hsla(175,70%,40%,0.15)", color: "hsl(175,70%,65%)", border: "1px solid hsla(175,70%,45%,0.4)", cursor: "pointer" }}
                                      onMouseEnter={e => { (e.target as HTMLElement).style.background = "hsla(175,70%,40%,0.3)"; }}
                                      onMouseLeave={e => { (e.target as HTMLElement).style.background = "hsla(175,70%,40%,0.15)"; }}
                                    >
                                      ✓ Gagné
                                    </button>
                                    <button
                                      onClick={() => handlePredOutcome(rec.id, false)}
                                      className="rounded-lg px-3 py-1.5 text-xs font-bold transition-all duration-150"
                                      style={{ background: "hsla(0,72%,55%,0.12)", color: "hsl(0,72%,65%)", border: "1px solid hsla(0,72%,55%,0.35)", cursor: "pointer" }}
                                      onMouseEnter={e => { (e.target as HTMLElement).style.background = "hsla(0,72%,55%,0.25)"; }}
                                      onMouseLeave={e => { (e.target as HTMLElement).style.background = "hsla(0,72%,55%,0.12)"; }}
                                    >
                                      ✗ Perdu
                                    </button>
                                  </div>
                                ) : rec.status === "won" ? (
                                  <div className="flex items-center gap-1.5">
                                    <span className="rounded-lg px-3 py-1.5 text-xs font-bold"
                                      style={{ background: "hsla(175,70%,40%,0.2)", color: "hsl(175,70%,65%)", border: "1px solid hsla(175,70%,45%,0.4)" }}>
                                      ✓ Gagné
                                    </span>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-1.5">
                                    <span className="rounded-lg px-3 py-1.5 text-xs font-bold"
                                      style={{ background: "hsla(0,72%,55%,0.15)", color: "hsl(0,72%,65%)", border: "1px solid hsla(0,72%,55%,0.35)" }}>
                                      ✗ Perdu {rec.correction > 0 ? `(+${rec.correction}s)` : ""}
                                    </span>
                                  </div>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {predHistory.length > 0 && predHistory.some(r => r.status === "pending") && (
                    <p className="text-xs mt-3 pt-3" style={{ color: "hsl(215,20%,40%)", borderTop: "1px solid hsla(220,15%,14%,1)" }}>
                      ⏳ Cliquez <strong style={{ color: "hsl(175,70%,55%)" }}>Gagné</strong> ou <strong style={{ color: "hsl(0,72%,62%)" }}>Perdu</strong> après chaque round pour affiner automatiquement la prédiction suivante.
                    </p>
                  )}
                </div>
              </>
            ) : (
              <div className="glass-card rounded-xl flex flex-col items-center justify-center text-center p-12 animate-fade-in" style={{ minHeight:"360px" }}>
                <div className="text-5xl mb-4 rocket-icon">🚀</div>
                <h3 className="text-lg font-semibold mb-2" style={{ color: "hsl(265,60%,75%)" }}>Prêt à prédire</h3>
                <p className="text-sm mb-5" style={{ color: "hsl(215,20%,50%)" }}>
                  Entrez un crash observé sur CosmoX bet261.mg. Après chaque round, cliquez <strong style={{ color:"hsl(175,70%,60%)" }}>Gagné</strong> ou <strong style={{ color:"hsl(0,72%,62%)" }}>Perdu</strong> pour affiner le modèle.
                </p>
                <div className="text-xs rounded-lg p-3" style={{ background:"hsla(265,60%,50%,0.08)", border:"1px solid hsla(265,60%,50%,0.2)", color:"hsl(265,50%,70%)" }}>
                  Exemple: Crash <strong>2.36×</strong> à <strong>19:50:04</strong><br/>→ Mise suggérée à <strong>19:52:40</strong> pour viser 3×+
                </div>
              </div>
            )}
          </div>
        </div>

        <p className="text-center text-xs mt-8" style={{ color: "hsl(215,20%,28%)" }}>
          CosmoX Predictor — bet261.mg · Analyse probabiliste auto-calibrée · Jouez de façon responsable
        </p>
      </div>
    </div>
  );
}
