import { useState, useEffect, useCallback, useRef } from "react";
import "./index.css";

interface CrashEntry {
  id: string;
  multiplier: number;
  crashTime: string;
  crashSeconds: number;
  addedAt: number;
}

interface FeedbackEntry {
  id: string;
  predicted: string;
  target: number;
  actual: number;
  success: boolean;
  correction: number; // seconds added to buffer
  timestamp: number;
}

interface Calibration {
  entryBuffer: number;        // extra seconds to bet before target
  kFactor: number;            // growth rate constant (seconds per e-fold)
  cooldown: number;           // seconds after crash before round starts
  adjustments: number;        // total number of adjustments made
  successRate: number;        // % of bets that hit target
  avgCorrection: number;      // average correction applied
}

interface Prediction {
  betTime: string;
  betSeconds: number;
  nextRoundStart: string;
  confidence: number;
  method: string;
  avgCooldown: number;
  timeToTarget: number;
  targetMultiplier: number;
}

const DEFAULT_CALIBRATION: Calibration = {
  entryBuffer: 8,
  kFactor: 85,
  cooldown: 63,
  adjustments: 0,
  successRate: 100,
  avgCorrection: 0,
};

function timeToSeconds(time: string): number {
  const parts = time.split(":").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return -1;
  const [h, m, s] = parts;
  if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) return -1;
  return h * 3600 + m * 60 + s;
}

function secondsToTime(total: number): string {
  const w = ((total % 86400) + 86400) % 86400;
  const h = Math.floor(w / 3600);
  const m = Math.floor((w % 3600) / 60);
  const s = Math.floor(w % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatCountdown(diff: number): string {
  if (diff <= 0) return "00:00";
  const m = Math.floor(diff / 60);
  const s = Math.floor(diff % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function nowSeconds(): number {
  const n = new Date();
  return n.getHours() * 3600 + n.getMinutes() * 60 + n.getSeconds();
}

function getMultiplierBadgeClass(mult: number): string {
  if (mult >= 10) return "badge badge-purple";
  if (mult >= 5) return "badge badge-green";
  if (mult >= 3) return "badge badge-orange";
  return "badge badge-red";
}

function computePrediction(
  entries: CrashEntry[],
  targetMult: number,
  cal: Calibration
): Prediction | null {
  if (entries.length === 0) return null;

  const sorted = [...entries].sort((a, b) => a.crashSeconds - b.crashSeconds);
  const latest = sorted[sorted.length - 1];

  let avgCooldown = cal.cooldown;

  if (entries.length >= 2) {
    const intervals: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      const diff = sorted[i].crashSeconds - sorted[i - 1].crashSeconds;
      if (diff > 5 && diff < 1200) intervals.push(diff);
    }
    if (intervals.length > 0) {
      const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
      const prevFlyTimes = sorted.slice(0, -1).map(e => Math.log(e.multiplier) * cal.kFactor);
      const avgFlyTime = prevFlyTimes.reduce((a, b) => a + b, 0) / prevFlyTimes.length;
      avgCooldown = Math.max(5, avgInterval - avgFlyTime);
    }
  }

  const nextRoundStartSeconds = latest.crashSeconds + avgCooldown;
  const timeToTarget = Math.log(targetMult) * cal.kFactor;
  const betSeconds = nextRoundStartSeconds + timeToTarget - cal.entryBuffer;

  let confidence = 42;
  if (entries.length >= 2) confidence += 13;
  if (entries.length >= 3) confidence += 8;
  if (entries.length >= 5) confidence += 8;
  if (entries.length >= 8) confidence += 7;
  if (cal.adjustments >= 3) confidence += 8;
  if (cal.adjustments >= 6) confidence += 6;
  confidence = Math.min(confidence, 94);

  const method =
    cal.adjustments >= 5
      ? `Modèle auto-calibré (${cal.adjustments} corrections)`
      : entries.length >= 5
      ? "Analyse multi-cycles"
      : entries.length >= 2
      ? "Estimation double cycle"
      : "Modèle théorique";

  return {
    betTime: secondsToTime(betSeconds),
    betSeconds,
    nextRoundStart: secondsToTime(nextRoundStartSeconds),
    confidence,
    method,
    avgCooldown: Math.round(avgCooldown),
    timeToTarget: Math.round(timeToTarget),
    targetMultiplier: targetMult,
  };
}

// Auto-correction engine
function applyCorrection(
  cal: Calibration,
  actualResult: number,
  targetMult: number,
  feedbacks: FeedbackEntry[]
): { newCal: Calibration; correction: number; success: boolean } {
  const success = actualResult >= targetMult;
  const LEARNING_RATE = 0.35;
  let correction = 0;

  let newBuffer = cal.entryBuffer;
  let newKFactor = cal.kFactor;
  let newCooldown = cal.cooldown;

  if (!success) {
    // Crash came before target multiplier
    // How far from target: fraction = ln(actual)/ln(target) — how "complete" the round was
    const fraction = actualResult > 1 ? Math.log(actualResult) / Math.log(targetMult) : 0;

    if (fraction < 0.3) {
      // Crashed very early — round is likely shorter than predicted
      // Reduce K factor (multiplier grows faster → crash sooner)
      newKFactor = cal.kFactor * (1 - LEARNING_RATE * 0.15);
      // Also reduce cooldown (we may be entering too late into a new short round)
      newCooldown = Math.max(10, cal.cooldown * (1 - LEARNING_RATE * 0.05));
      // Add extra entry buffer (bet earlier)
      correction = Math.round((1 - fraction) * 12);
      newBuffer = cal.entryBuffer + correction;
    } else if (fraction < 0.7) {
      // Crashed at about halfway to target — timing moderate offset
      // Add entry buffer proportional to the gap
      correction = Math.round((1 - fraction) * 8);
      newBuffer = cal.entryBuffer + correction;
      newKFactor = cal.kFactor * (1 - LEARNING_RATE * 0.05);
    } else {
      // Crashed close to target — minor timing tweak
      correction = Math.round((1 - fraction) * 5);
      newBuffer = cal.entryBuffer + correction;
    }

    // Cap buffer to reasonable range
    newBuffer = Math.min(newBuffer, 90);
  } else {
    // Success — slightly reduce buffer to stay precise (avoid over-early entry)
    correction = 0;
    newBuffer = Math.max(5, cal.entryBuffer - 1.5);
  }

  // Recalculate success rate
  const total = feedbacks.length + 1;
  const successes = feedbacks.filter(f => f.success).length + (success ? 1 : 0);
  const successRate = Math.round((successes / total) * 100);

  // Average correction (only from failed attempts)
  const failures = feedbacks.filter(f => !f.success);
  const corrections = failures.map(f => f.correction);
  if (!success && correction > 0) corrections.push(correction);
  const avgCorrection = corrections.length > 0
    ? Math.round(corrections.reduce((a, b) => a + b, 0) / corrections.length)
    : 0;

  return {
    newCal: {
      entryBuffer: Math.round(newBuffer * 10) / 10,
      kFactor: Math.round(newKFactor * 100) / 100,
      cooldown: Math.round(newCooldown * 10) / 10,
      adjustments: cal.adjustments + 1,
      successRate,
      avgCorrection,
    },
    correction,
    success,
  };
}

export default function App() {
  const [entries, setEntries] = useState<CrashEntry[]>([]);
  const [feedbacks, setFeedbacks] = useState<FeedbackEntry[]>([]);
  const [calibration, setCalibration] = useState<Calibration>(DEFAULT_CALIBRATION);

  const [multInput, setMultInput] = useState("");
  const [timeInput, setTimeInput] = useState("");
  const [targetMult, setTargetMult] = useState(3);
  const [actualInput, setActualInput] = useState("");
  const [actualError, setActualError] = useState("");

  const [prediction, setPrediction] = useState<Prediction | null>(null);
  const [addError, setAddError] = useState("");
  const [countdown, setCountdown] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(secondsToTime(nowSeconds()));
  const [lastAddedId, setLastAddedId] = useState<string | null>(null);
  const [lastFeedback, setLastFeedback] = useState<FeedbackEntry | null>(null);
  const [showCalHistory, setShowCalHistory] = useState(false);

  const multRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const i = setInterval(() => setCurrentTime(secondsToTime(nowSeconds())), 1000);
    return () => clearInterval(i);
  }, []);

  useEffect(() => {
    if (!prediction) { setCountdown(null); return; }
    const update = () => {
      const diff = prediction.betSeconds - nowSeconds();
      if (diff < -30) setCountdown("Passé");
      else if (diff <= 0) setCountdown("NOW");
      else setCountdown(formatCountdown(diff));
    };
    update();
    const i = setInterval(update, 1000);
    return () => clearInterval(i);
  }, [prediction]);

  const recalc = useCallback((ents: CrashEntry[], tMult: number, cal: Calibration) => {
    setPrediction(computePrediction(ents, tMult, cal));
  }, []);

  const handleAddCrash = () => {
    setAddError("");
    const mult = parseFloat(multInput.replace(",", "."));
    if (isNaN(mult) || mult < 1.01) { setAddError("Multiplicateur invalide (min 1.01)"); return; }
    const secs = timeToSeconds(timeInput.trim());
    if (secs < 0) { setAddError("Format invalide — utilisez HH:MM:SS"); return; }

    const entry: CrashEntry = {
      id: crypto.randomUUID(),
      multiplier: mult,
      crashTime: timeInput.trim(),
      crashSeconds: secs,
      addedAt: Date.now(),
    };
    const updated = [...entries, entry];
    setEntries(updated);
    setLastAddedId(entry.id);
    recalc(updated, targetMult, calibration);
    setMultInput("");
    setTimeInput("");
    setTimeout(() => setLastAddedId(null), 2000);
    multRef.current?.focus();
  };

  const handleRemoveCrash = (id: string) => {
    const updated = entries.filter(e => e.id !== id);
    setEntries(updated);
    recalc(updated, targetMult, calibration);
  };

  const handleTargetChange = (v: number) => {
    setTargetMult(v);
    recalc(entries, v, calibration);
  };

  const handleSubmitResult = () => {
    setActualError("");
    const actual = parseFloat(actualInput.replace(",", "."));
    if (isNaN(actual) || actual < 1.0) { setActualError("Multiplicateur obtenu invalide"); return; }
    if (!prediction) return;

    const { newCal, correction, success } = applyCorrection(calibration, actual, targetMult, feedbacks);

    const fb: FeedbackEntry = {
      id: crypto.randomUUID(),
      predicted: prediction.betTime,
      target: targetMult,
      actual,
      success,
      correction,
      timestamp: Date.now(),
    };

    setCalibration(newCal);
    const updatedFeedbacks = [...feedbacks, fb];
    setFeedbacks(updatedFeedbacks);
    setLastFeedback(fb);
    setActualInput("");

    // Recalculate prediction with new calibration
    recalc(entries, targetMult, newCal);
    setTimeout(() => setLastFeedback(null), 4000);
  };

  const handleReset = () => {
    setEntries([]);
    setFeedbacks([]);
    setCalibration(DEFAULT_CALIBRATION);
    setPrediction(null);
    setActualInput("");
    setMultInput("");
    setTimeInput("");
    setLastFeedback(null);
  };

  const isNow = countdown === "NOW";
  const isSoon = countdown && countdown !== "Passé" && countdown !== "NOW" && prediction
    ? prediction.betSeconds - nowSeconds() <= 30
    : false;

  const confidenceColor = (c: number) =>
    c >= 75 ? "hsl(175, 70%, 55%)" : c >= 60 ? "hsl(45, 90%, 55%)" : "hsl(265, 70%, 65%)";

  const calQuality = calibration.adjustments === 0 ? "Défaut"
    : calibration.adjustments < 3 ? "En apprentissage"
    : calibration.successRate >= 70 ? "Précis"
    : calibration.successRate >= 50 ? "En correction"
    : "Ajustement fort";

  const calQualityColor = calibration.adjustments === 0 ? "hsl(215,20%,50%)"
    : calibration.successRate >= 70 ? "hsl(175, 70%, 60%)"
    : calibration.successRate >= 50 ? "hsl(45, 90%, 60%)"
    : "hsl(0, 72%, 65%)";

  return (
    <div className="min-h-screen px-4 py-6 md:py-10">
      <div className="max-w-5xl mx-auto">

        {/* Header */}
        <div className="flex items-center justify-between mb-7 animate-fade-in">
          <div>
            <div className="flex items-center gap-3 mb-1">
              <span className="text-3xl rocket-icon">🚀</span>
              <h1 className="text-2xl md:text-3xl font-bold glow-text" style={{ color: "hsl(265, 80%, 75%)" }}>
                CosmoX Predictor
              </h1>
            </div>
            <p className="text-xs" style={{ color: "hsl(215, 20%, 45%)" }}>
              Prédicteur auto-calibré — bet261.mg CosmoX
            </p>
          </div>
          <div className="text-right">
            <div className="font-mono text-xl font-bold" style={{ color: "hsl(175, 70%, 60%)" }}>{currentTime}</div>
            <div className="text-xs" style={{ color: "hsl(215, 20%, 40%)" }}>Heure locale</div>
          </div>
        </div>

        {/* Feedback toast */}
        {lastFeedback && (
          <div
            className="animate-slide-in-up rounded-xl p-3 mb-5 flex items-center gap-3"
            style={{
              background: lastFeedback.success ? "hsla(175,70%,40%,0.15)" : "hsla(265,70%,55%,0.12)",
              border: `1px solid ${lastFeedback.success ? "hsla(175,70%,50%,0.4)" : "hsla(265,70%,55%,0.35)"}`,
            }}
          >
            <span className="text-2xl">{lastFeedback.success ? "✅" : "🔧"}</span>
            <div>
              <div className="font-semibold text-sm" style={{ color: lastFeedback.success ? "hsl(175,70%,65%)" : "hsl(265,70%,75%)" }}>
                {lastFeedback.success
                  ? `Succès ! ${lastFeedback.actual.toFixed(2)}× atteint — prédiction validée`
                  : `Résultat ${lastFeedback.actual.toFixed(2)}× < ${lastFeedback.target}× — modèle auto-corrigé (+${lastFeedback.correction}s de buffer)`}
              </div>
              <div className="text-xs mt-0.5" style={{ color: "hsl(215,20%,50%)" }}>
                {lastFeedback.success
                  ? "Légère réduction du buffer pour plus de précision"
                  : `Nouvelle prédiction recalculée avec buffer = ${calibration.entryBuffer.toFixed(1)}s`}
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">

          {/* LEFT COLUMN */}
          <div className="lg:col-span-4 flex flex-col gap-5">

            {/* Crash input */}
            <div className="glass-card rounded-xl p-5 animate-slide-in-up">
              <h2 className="text-xs font-semibold uppercase tracking-widest mb-4" style={{ color: "hsl(265, 70%, 70%)" }}>
                Ajouter un crash observé
              </h2>
              <div className="space-y-3">
                <div>
                  <label className="block text-xs mb-1.5" style={{ color: "hsl(215,20%,55%)" }}>Multiplicateur de crash</label>
                  <input
                    ref={multRef}
                    className="input-field"
                    inputMode="decimal"
                    placeholder="Ex: 2.36"
                    value={multInput}
                    onChange={e => setMultInput(e.target.value)}
                    onKeyDown={e => e.key === "Enter" && handleAddCrash()}
                  />
                </div>
                <div>
                  <label className="block text-xs mb-1.5" style={{ color: "hsl(215,20%,55%)" }}>Heure du crash (HH:MM:SS)</label>
                  <input
                    className="input-field"
                    placeholder="Ex: 19:50:04"
                    value={timeInput}
                    onChange={e => setTimeInput(e.target.value)}
                    onKeyDown={e => e.key === "Enter" && handleAddCrash()}
                  />
                </div>
                {addError && <p className="text-xs animate-fade-in" style={{ color: "hsl(0,72%,62%)" }}>⚠ {addError}</p>}
                <button className="btn-primary w-full" onClick={handleAddCrash}>
                  + Ajouter et Prédire
                </button>
              </div>
            </div>

            {/* Target multiplier */}
            <div className="glass-card rounded-xl p-5">
              <h2 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: "hsl(265, 70%, 70%)" }}>
                Multiplicateur cible
              </h2>
              <div className="grid grid-cols-4 gap-2 mb-3">
                {[2, 3, 5, 10].map(v => (
                  <button
                    key={v}
                    onClick={() => handleTargetChange(v)}
                    className="py-2 rounded-lg text-sm font-bold transition-all duration-200"
                    style={{
                      background: targetMult === v ? "linear-gradient(135deg,hsl(265,80%,55%),hsl(265,80%,45%))" : "hsla(220,15%,14%,0.8)",
                      color: targetMult === v ? "white" : "hsl(215,20%,60%)",
                      border: targetMult === v ? "1px solid hsla(265,80%,70%,0.5)" : "1px solid hsla(220,15%,20%,0.5)",
                      boxShadow: targetMult === v ? "0 0 12px hsla(265,80%,60%,0.3)" : "none",
                    }}
                  >{v}×</button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs whitespace-nowrap" style={{ color: "hsl(215,20%,50%)" }}>Perso:</span>
                <input
                  className="input-field"
                  style={{ padding: "0.4rem 0.7rem", fontSize: "0.85rem" }}
                  type="number" min="1.5" max="100" step="0.5"
                  value={targetMult}
                  onChange={e => handleTargetChange(parseFloat(e.target.value) || 3)}
                />
              </div>
            </div>

            {/* Calibration status */}
            <div className="glass-card rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: "hsl(265, 70%, 70%)" }}>
                  Calibration auto
                </h2>
                <span className="badge" style={{ background: "hsla(265,60%,50%,0.1)", color: calQualityColor, border: `1px solid ${calQualityColor}44` }}>
                  {calQuality}
                </span>
              </div>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <span style={{ color: "hsl(215,20%,50%)" }}>Buffer d'entrée</span>
                  <span className="font-mono font-semibold" style={{ color: "hsl(265,60%,75%)" }}>{calibration.entryBuffer.toFixed(1)}s</span>
                </div>
                <div className="flex justify-between">
                  <span style={{ color: "hsl(215,20%,50%)" }}>Corrections appliquées</span>
                  <span className="font-mono font-semibold" style={{ color: "hsl(265,60%,75%)" }}>{calibration.adjustments}</span>
                </div>
                {calibration.adjustments > 0 && (
                  <>
                    <div className="flex justify-between">
                      <span style={{ color: "hsl(215,20%,50%)" }}>Taux de succès</span>
                      <span className="font-mono font-semibold" style={{ color: confidenceColor(calibration.successRate) }}>
                        {calibration.successRate}%
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span style={{ color: "hsl(215,20%,50%)" }}>Correction moy.</span>
                      <span className="font-mono font-semibold" style={{ color: "hsl(265,60%,75%)" }}>
                        {calibration.avgCorrection > 0 ? `+${calibration.avgCorrection}s` : "—"}
                      </span>
                    </div>
                  </>
                )}
              </div>
              <div className="mt-3 progress-bar-track">
                <div
                  className="progress-bar-fill"
                  style={{
                    width: `${calibration.adjustments === 0 ? 10 : Math.min(100, calibration.successRate)}%`,
                    background: `linear-gradient(90deg, ${calQualityColor}, ${calQualityColor}88)`,
                  }}
                />
              </div>
              {calibration.adjustments > 0 && (
                <button
                  onClick={() => setShowCalHistory(!showCalHistory)}
                  className="text-xs mt-3 underline"
                  style={{ background: "none", border: "none", cursor: "pointer", color: "hsl(215,20%,45%)" }}
                >
                  {showCalHistory ? "Masquer" : "Voir"} l'historique ({feedbacks.length})
                </button>
              )}
              {calibration.adjustments > 0 && (
                <button
                  onClick={handleReset}
                  className="text-xs mt-2 ml-3"
                  style={{ background: "none", border: "none", cursor: "pointer", color: "hsl(0,60%,55%)", textDecoration: "underline" }}
                >
                  Réinitialiser
                </button>
              )}
            </div>

            {/* Cal history */}
            {showCalHistory && feedbacks.length > 0 && (
              <div className="glass-card rounded-xl p-4 animate-slide-in-up">
                <h2 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: "hsl(265, 70%, 70%)" }}>
                  Historique des résultats
                </h2>
                <div className="overflow-y-auto scrollbar-thin" style={{ maxHeight: "200px" }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Mis à</th>
                        <th>Obtenu</th>
                        <th>Statut</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...feedbacks].reverse().map(f => (
                        <tr key={f.id}>
                          <td style={{ fontFamily: "var(--app-font-mono)", fontSize: "0.8rem", color: "hsl(215,30%,65%)" }}>{f.predicted}</td>
                          <td>
                            <span className={getMultiplierBadgeClass(f.actual)}>{f.actual.toFixed(2)}×</span>
                          </td>
                          <td>
                            {f.success
                              ? <span style={{ color: "hsl(175,70%,55%)", fontSize: "0.8rem" }}>✓ OK</span>
                              : <span style={{ color: "hsl(265,70%,65%)", fontSize: "0.8rem" }}>+{f.correction}s</span>
                            }
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Crash history */}
            {entries.length > 0 && (
              <div className="glass-card rounded-xl p-4 animate-slide-in-up">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: "hsl(265, 70%, 70%)" }}>
                    Crashs ({entries.length})
                  </h2>
                  <button onClick={() => { setEntries([]); setPrediction(null); }}
                    style={{ fontSize: "0.7rem", color: "hsl(0,60%,55%)", cursor: "pointer", background: "none", border: "none", textDecoration: "underline" }}>
                    Effacer
                  </button>
                </div>
                <div className="overflow-y-auto scrollbar-thin" style={{ maxHeight: "180px" }}>
                  <table>
                    <thead><tr><th>Mult.</th><th>Heure</th><th></th></tr></thead>
                    <tbody>
                      {[...entries].reverse().map(e => (
                        <tr key={e.id} className={e.id === lastAddedId ? "animate-fade-in" : ""}
                          style={{ background: e.id === lastAddedId ? "hsla(265,60%,60%,0.08)" : "transparent" }}>
                          <td><span className={getMultiplierBadgeClass(e.multiplier)}>{e.multiplier.toFixed(2)}×</span></td>
                          <td style={{ fontFamily: "var(--app-font-mono)", color: "hsl(215,30%,70%)", fontSize: "0.82rem" }}>{e.crashTime}</td>
                          <td><button className="btn-ghost" onClick={() => handleRemoveCrash(e.id)}>✕</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* RIGHT COLUMN */}
          <div className="lg:col-span-8 flex flex-col gap-5">
            {prediction ? (
              <>
                {/* Main prediction */}
                <div
                  className="glass-card rounded-xl p-6 animate-slide-in-up"
                  style={{
                    border: isNow ? "1px solid hsla(175,70%,55%,0.6)" : isSoon ? "1px solid hsla(265,80%,65%,0.5)" : "1px solid hsla(265,50%,50%,0.15)",
                    boxShadow: isNow ? "0 0 30px hsla(175,70%,45%,0.25)" : isSoon ? "0 0 20px hsla(265,80%,65%,0.2)" : "none",
                  }}
                >
                  <div className="flex items-center justify-between mb-5">
                    <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: "hsl(265,70%,70%)" }}>Prédiction</h2>
                    <div className="flex items-center gap-2">
                      {calibration.adjustments > 0 && (
                        <span className="badge badge-green">🔧 Auto-calibré</span>
                      )}
                      <span className={`badge ${isNow ? "badge-green" : "badge-purple"}`}>
                        {isNow ? "MISEZ !" : `Cible ${prediction.targetMultiplier}×`}
                      </span>
                    </div>
                  </div>

                  <div className="text-center mb-6">
                    <p className="text-xs uppercase tracking-widest mb-2" style={{ color: "hsl(215,20%,45%)" }}>
                      Heure recommandée pour miser
                    </p>
                    <div
                      className={`text-5xl md:text-6xl font-bold font-mono ${isNow ? "accent-glow-text countdown-tick" : "glow-text"}`}
                      style={{ color: isNow ? "hsl(175,70%,60%)" : "hsl(265,80%,80%)" }}
                    >
                      {prediction.betTime}
                    </div>
                    <div className="mt-4 flex items-center justify-center gap-2">
                      {isNow ? (
                        <div className="text-xl font-bold px-6 py-2 rounded-full countdown-tick"
                          style={{ background: "linear-gradient(135deg,hsl(175,70%,40%),hsl(175,70%,30%))", color: "white", boxShadow: "0 0 20px hsla(175,70%,45%,0.5)" }}>
                          MISEZ MAINTENANT !
                        </div>
                      ) : countdown === "Passé" ? (
                        <span style={{ color: "hsl(215,20%,40%)", fontSize: "0.9rem" }}>Créneau passé — entrez votre résultat ci-dessous</span>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="text-xs" style={{ color: "hsl(215,20%,50%)" }}>Temps restant:</span>
                          <span className={`text-2xl font-bold font-mono ${isSoon ? "countdown-tick" : ""}`}
                            style={{ color: isSoon ? "hsl(30,90%,65%)" : "hsl(265,60%,70%)" }}>
                            {countdown}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Progress */}
                  {countdown && countdown !== "Passé" && countdown !== "NOW" && (
                    <div className="mb-5">
                      <div className="progress-bar-track">
                        <div className="progress-bar-fill"
                          style={{ width: `${Math.max(0, Math.min(100, 100 - ((prediction.betSeconds - nowSeconds()) / (prediction.avgCooldown + prediction.timeToTarget)) * 100))}%` }} />
                      </div>
                    </div>
                  )}

                  {/* Confidence */}
                  <div className="mb-4">
                    <div className="flex justify-between text-xs mb-1.5">
                      <span style={{ color: "hsl(215,20%,50%)" }}>Confiance</span>
                      <span style={{ color: confidenceColor(prediction.confidence), fontWeight: 600 }}>{prediction.confidence}%</span>
                    </div>
                    <div className="progress-bar-track">
                      <div className="progress-bar-fill"
                        style={{ width: `${prediction.confidence}%`, background: `linear-gradient(90deg,${confidenceColor(prediction.confidence)},${confidenceColor(prediction.confidence)}88)` }} />
                    </div>
                    <p className="text-xs mt-1" style={{ color: "hsl(215,20%,40%)" }}>Méthode: {prediction.method}</p>
                  </div>

                  {/* Stats */}
                  <div className="grid grid-cols-3 gap-3">
                    <div className="stat-card">
                      <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Prochain round</div>
                      <div className="font-mono font-semibold text-sm" style={{ color: "hsl(265,60%,75%)" }}>{prediction.nextRoundStart}</div>
                    </div>
                    <div className="stat-card">
                      <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Cooldown</div>
                      <div className="font-mono font-semibold text-sm" style={{ color: "hsl(265,60%,75%)" }}>{prediction.avgCooldown}s</div>
                    </div>
                    <div className="stat-card">
                      <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Vers {prediction.targetMultiplier}×</div>
                      <div className="font-mono font-semibold text-sm" style={{ color: "hsl(265,60%,75%)" }}>~{prediction.timeToTarget}s</div>
                    </div>
                  </div>
                </div>

                {/* === RESULT FEEDBACK CARD === */}
                <div
                  className="glass-card rounded-xl p-5 animate-slide-in-up"
                  style={{ border: "1px solid hsla(175,70%,45%,0.2)" }}
                >
                  <div className="flex items-center gap-2 mb-4">
                    <span className="text-lg">🎯</span>
                    <h2 className="text-xs font-semibold uppercase tracking-widest" style={{ color: "hsl(175,70%,65%)" }}>
                      Résultat réel obtenu — Auto-correction
                    </h2>
                  </div>

                  <p className="text-xs mb-4" style={{ color: "hsl(215,20%,55%)" }}>
                    Après votre mise, entrez le multiplicateur affiché au crash. Si inférieur à <strong style={{ color: "hsl(265,70%,75%)" }}>{prediction.targetMultiplier}×</strong>, le modèle se corrige automatiquement pour les prochaines prédictions.
                  </p>

                  <div className="flex gap-3 items-end">
                    <div className="flex-1">
                      <label className="block text-xs mb-1.5" style={{ color: "hsl(215,20%,55%)" }}>
                        Multiplicateur obtenu au crash
                      </label>
                      <input
                        className="input-field"
                        inputMode="decimal"
                        placeholder={`Ex: 1.85 (cible: ${prediction.targetMultiplier}×)`}
                        value={actualInput}
                        onChange={e => setActualInput(e.target.value)}
                        onKeyDown={e => e.key === "Enter" && handleSubmitResult()}
                      />
                    </div>
                    <button
                      className="btn-primary"
                      style={{ whiteSpace: "nowrap", padding: "0.65rem 1.2rem" }}
                      onClick={handleSubmitResult}
                    >
                      Corriger →
                    </button>
                  </div>

                  {actualError && <p className="text-xs mt-2 animate-fade-in" style={{ color: "hsl(0,72%,62%)" }}>⚠ {actualError}</p>}

                  {/* Visual explanation */}
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <div className="rounded-lg p-3 text-xs"
                      style={{ background: "hsla(175,70%,40%,0.08)", border: "1px solid hsla(175,70%,45%,0.2)" }}>
                      <div className="font-semibold mb-1" style={{ color: "hsl(175,70%,65%)" }}>✓ Résultat ≥ {prediction.targetMultiplier}×</div>
                      <span style={{ color: "hsl(215,20%,50%)" }}>Prédiction validée — le buffer se réduit légèrement pour plus de précision</span>
                    </div>
                    <div className="rounded-lg p-3 text-xs"
                      style={{ background: "hsla(265,70%,50%,0.08)", border: "1px solid hsla(265,70%,50%,0.2)" }}>
                      <div className="font-semibold mb-1" style={{ color: "hsl(265,70%,75%)" }}>✗ Résultat &lt; {prediction.targetMultiplier}×</div>
                      <span style={{ color: "hsl(215,20%,50%)" }}>Le modèle augmente le buffer d'entrée et recalcule la prédiction</span>
                    </div>
                  </div>
                </div>

                {/* Calibration detail when active */}
                {calibration.adjustments >= 1 && (
                  <div className="glass-card rounded-xl p-5 animate-slide-in-up">
                    <h2 className="text-xs font-semibold uppercase tracking-widest mb-3" style={{ color: "hsl(265,70%,70%)" }}>
                      Paramètres du modèle calibré
                    </h2>
                    <div className="grid grid-cols-3 gap-3 text-center">
                      <div className="stat-card">
                        <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Buffer actuel</div>
                        <div className="font-mono font-bold text-lg" style={{ color: "hsl(265,70%,75%)" }}>{calibration.entryBuffer.toFixed(1)}s</div>
                        <div className="text-xs mt-0.5" style={{ color: "hsl(215,20%,40%)" }}>
                          {calibration.entryBuffer > DEFAULT_CALIBRATION.entryBuffer
                            ? `+${(calibration.entryBuffer - DEFAULT_CALIBRATION.entryBuffer).toFixed(1)}s corrigé`
                            : "Défaut"}
                        </div>
                      </div>
                      <div className="stat-card">
                        <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Taux succès</div>
                        <div className="font-mono font-bold text-lg" style={{ color: confidenceColor(calibration.successRate) }}>
                          {calibration.successRate}%
                        </div>
                        <div className="text-xs mt-0.5" style={{ color: "hsl(215,20%,40%)" }}>{feedbacks.length} mises</div>
                      </div>
                      <div className="stat-card">
                        <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Facteur K</div>
                        <div className="font-mono font-bold text-lg" style={{ color: "hsl(265,70%,75%)" }}>
                          {calibration.kFactor.toFixed(1)}
                        </div>
                        <div className="text-xs mt-0.5" style={{ color: "hsl(215,20%,40%)" }}>vitesse de croissance</div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Tip if few data */}
                {entries.length < 3 && (
                  <div className="rounded-xl p-4 animate-fade-in"
                    style={{ background: "hsla(265,60%,50%,0.08)", border: "1px solid hsla(265,60%,50%,0.2)" }}>
                    <p className="text-xs" style={{ color: "hsl(265,50%,70%)" }}>
                      💡 Ajoutez encore <strong>{3 - entries.length}</strong> crash(s) pour améliorer la précision. Plus vous soumettez de résultats réels, plus le modèle s'affine.
                    </p>
                  </div>
                )}
              </>
            ) : (
              <div className="glass-card rounded-xl flex flex-col items-center justify-center text-center p-12 animate-fade-in" style={{ minHeight: "320px" }}>
                <div className="text-5xl mb-4 rocket-icon">🚀</div>
                <h3 className="text-lg font-semibold mb-2" style={{ color: "hsl(265,60%,75%)" }}>Prêt à prédire</h3>
                <p className="text-sm mb-5" style={{ color: "hsl(215,20%,50%)" }}>
                  Entrez un crash observé sur CosmoX bet261.mg pour obtenir votre prédiction, puis soumettez le résultat réel pour auto-calibrer.
                </p>
                <div className="text-xs rounded-lg p-3"
                  style={{ background: "hsla(265,60%,50%,0.08)", border: "1px solid hsla(265,60%,50%,0.2)", color: "hsl(265,50%,70%)" }}>
                  Exemple: Crash <strong>2.36×</strong> à <strong>19:50:04</strong>
                  <br />→ Mise suggérée à <strong>19:52:40</strong> pour viser 3×+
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
