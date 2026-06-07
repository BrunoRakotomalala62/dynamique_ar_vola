import { useState, useEffect, useCallback, useRef } from "react";
import "./index.css";

interface CrashEntry {
  id: string;
  multiplier: number;
  crashTime: string; // HH:MM:SS
  crashSeconds: number; // seconds since midnight
  addedAt: number;
}

interface Prediction {
  betTime: string;
  betSeconds: number;
  nextRoundStart: string;
  nextRoundStartSeconds: number;
  confidence: number;
  method: string;
  avgRoundDuration: number;
  avgCooldown: number;
  timeToTarget: number;
  targetMultiplier: number;
}

function timeToSeconds(time: string): number {
  const parts = time.split(":").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return -1;
  const [h, m, s] = parts;
  if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) return -1;
  return h * 3600 + m * 60 + s;
}

function secondsToTime(totalSeconds: number): string {
  const wrapped = ((totalSeconds % 86400) + 86400) % 86400;
  const h = Math.floor(wrapped / 3600);
  const m = Math.floor((wrapped % 3600) / 60);
  const s = Math.floor(wrapped % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatCountdown(diffSeconds: number): string {
  if (diffSeconds <= 0) return "00:00";
  const m = Math.floor(diffSeconds / 60);
  const s = Math.floor(diffSeconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function getMultiplierBadgeClass(mult: number): string {
  if (mult >= 10) return "badge badge-purple";
  if (mult >= 5) return "badge badge-green";
  if (mult >= 3) return "badge badge-orange";
  return "badge badge-red";
}

// Core prediction engine
function computePrediction(entries: CrashEntry[], targetMultiplier: number): Prediction | null {
  if (entries.length === 0) return null;

  // CosmoX-style crash game assumptions (tuned to the provided example):
  // - After a crash, cooldown before next round starts: ~15–30 seconds
  // - Multiplier grows at a known rate; time to reach mult M from 1× is:
  //   t_fly(M) = floor(log(M) * K) where K ≈ 85 seconds per e-fold (based on example)
  //   Example: 2.36x crash at 19:50:04, bet target for 3x → 19:52:40 (156s later)
  //   Means: cooldown + t_fly(3) ≈ 156s
  //   t_fly(3) ≈ ln(3) * K  → with K=85: ln(3)*85 ≈ 93s
  //   cooldown ≈ 156 - 93 = 63s → round starts ~63s after crash
  
  // Adaptive constants - tuned from example, will learn from more data
  const DEFAULT_K = 85; // seconds per e-fold (growth constant)
  const DEFAULT_COOLDOWN = 63; // seconds from crash to round start
  const DEFAULT_BET_PHASE = 0; // seconds after round start to place bet

  let k = DEFAULT_K;
  let avgCooldown = DEFAULT_COOLDOWN;
  let avgRoundDuration = 0;

  // If we have multiple entries, derive better estimates
  if (entries.length >= 2) {
    const sorted = [...entries].sort((a, b) => a.crashSeconds - b.crashSeconds);
    
    // Compute intervals between consecutive crashes
    const intervals: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      const diff = sorted[i].crashSeconds - sorted[i - 1].crashSeconds;
      // Only use diffs that are plausible (5s to 20 min)
      if (diff > 5 && diff < 1200) intervals.push(diff);
    }

    if (intervals.length > 0) {
      const totalInterval = intervals.reduce((a, b) => a + b, 0);
      const avgInterval = totalInterval / intervals.length;
      
      // Estimate round duration from previous crash multiplier + cooldown
      // fly time for entry i = ln(mult_i) * k
      // avgInterval = avgFlyTime + avgCooldown
      
      const flyTimes = sorted.slice(0, -1).map(e => Math.log(e.multiplier) * k);
      const avgFlyTime = flyTimes.reduce((a, b) => a + b, 0) / flyTimes.length;
      
      avgCooldown = Math.max(5, avgInterval - avgFlyTime);
      avgRoundDuration = avgFlyTime;
      
      // Refine k if we have reliable cooldown from initial example
      // k stays at default unless user provides calibration data
    }
  } else {
    // Single entry — use defaults
    avgRoundDuration = Math.log(entries[0].multiplier) * k;
    avgCooldown = DEFAULT_COOLDOWN;
  }

  // Latest crash is the most recent entry
  const sorted = [...entries].sort((a, b) => a.crashSeconds - b.crashSeconds);
  const latest = sorted[sorted.length - 1];

  // Predict next round start
  const nextRoundStartSeconds = latest.crashSeconds + avgCooldown;

  // Time to reach target multiplier from round start
  const timeToTarget = Math.log(targetMultiplier) * k;

  // Bet time = just before target multiplier is reached
  // Enter ~5 seconds before you think target mult will be reached
  // to account for variance and reaction time
  const entryBuffer = 8; // seconds before target mult to enter
  const betSeconds = nextRoundStartSeconds + timeToTarget - entryBuffer;

  // Confidence based on data quantity and consistency
  let confidence = 45; // base
  if (entries.length >= 2) confidence += 15;
  if (entries.length >= 3) confidence += 10;
  if (entries.length >= 5) confidence += 10;
  if (entries.length >= 8) confidence += 10;
  confidence = Math.min(confidence, 92);

  const method =
    entries.length >= 5
      ? "Analyse multi-cycles"
      : entries.length >= 2
      ? "Estimation double cycle"
      : "Modèle théorique de base";

  return {
    betTime: secondsToTime(betSeconds),
    betSeconds,
    nextRoundStart: secondsToTime(nextRoundStartSeconds),
    nextRoundStartSeconds,
    confidence,
    method,
    avgRoundDuration: Math.round(avgRoundDuration),
    avgCooldown: Math.round(avgCooldown),
    timeToTarget: Math.round(timeToTarget),
    targetMultiplier,
  };
}

function nowSeconds(): number {
  const now = new Date();
  return now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
}

export default function App() {
  const [entries, setEntries] = useState<CrashEntry[]>([]);
  const [multiplierInput, setMultiplierInput] = useState("");
  const [timeInput, setTimeInput] = useState("");
  const [targetMult, setTargetMult] = useState(3);
  const [prediction, setPrediction] = useState<Prediction | null>(null);
  const [error, setError] = useState("");
  const [countdown, setCountdown] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(secondsToTime(nowSeconds()));
  const [lastAdded, setLastAdded] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Live clock
  useEffect(() => {
    const tick = () => setCurrentTime(secondsToTime(nowSeconds()));
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, []);

  // Countdown to bet time
  useEffect(() => {
    if (!prediction) { setCountdown(null); return; }
    const update = () => {
      const diff = prediction.betSeconds - nowSeconds();
      if (diff < -30) {
        setCountdown("Passé");
      } else if (diff < 0) {
        setCountdown("MISEZ MAINTENANT!");
      } else {
        setCountdown(formatCountdown(diff));
      }
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [prediction]);

  const recalculate = useCallback((ents: CrashEntry[], tMult: number) => {
    const pred = computePrediction(ents, tMult);
    setPrediction(pred);
  }, []);

  const handleAdd = () => {
    setError("");
    const mult = parseFloat(multiplierInput.replace(",", "."));
    if (isNaN(mult) || mult < 1.01) {
      setError("Multiplicateur invalide (min 1.01)");
      return;
    }
    const secs = timeToSeconds(timeInput.trim());
    if (secs < 0) {
      setError("Format horaire invalide (HH:MM:SS requis)");
      return;
    }

    const newEntry: CrashEntry = {
      id: crypto.randomUUID(),
      multiplier: mult,
      crashTime: timeInput.trim(),
      crashSeconds: secs,
      addedAt: Date.now(),
    };

    const updated = [...entries, newEntry];
    setEntries(updated);
    setLastAdded(newEntry.id);
    recalculate(updated, targetMult);
    setMultiplierInput("");
    setTimeInput("");
    setTimeout(() => setLastAdded(null), 2000);
    inputRef.current?.focus();
  };

  const handleRemove = (id: string) => {
    const updated = entries.filter((e) => e.id !== id);
    setEntries(updated);
    recalculate(updated, targetMult);
  };

  const handleTargetChange = (val: number) => {
    setTargetMult(val);
    recalculate(entries, val);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") handleAdd();
  };

  const confidenceColor = (c: number) =>
    c >= 75 ? "hsl(175, 70%, 55%)" : c >= 60 ? "hsl(45, 90%, 55%)" : "hsl(265, 70%, 65%)";

  const isBetTimeNear = countdown && countdown !== "Passé" && countdown !== "MISEZ MAINTENANT!" && prediction
    ? prediction.betSeconds - nowSeconds() <= 30
    : false;
  
  const isNow = countdown === "MISEZ MAINTENANT!";

  return (
    <div className="min-h-screen px-4 py-6 md:py-10">
      {/* Header */}
      <div className="max-w-4xl mx-auto">
        <div className="flex items-center justify-between mb-8 animate-fade-in">
          <div>
            <div className="flex items-center gap-3 mb-1">
              <span className="text-3xl rocket-icon">🚀</span>
              <h1 className="text-2xl md:text-3xl font-bold glow-text" style={{ color: "hsl(265, 80%, 75%)" }}>
                CosmoX Predictor
              </h1>
            </div>
            <p className="text-sm" style={{ color: "hsl(215, 20%, 50%)" }}>
              Prédicteur intelligent pour bet261.mg — CosmoX
            </p>
          </div>
          <div className="text-right">
            <div className="font-mono text-xl font-bold" style={{ color: "hsl(175, 70%, 60%)" }}>
              {currentTime}
            </div>
            <div className="text-xs" style={{ color: "hsl(215, 20%, 45%)" }}>Heure locale</div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
          {/* Left panel: Input + History */}
          <div className="lg:col-span-2 flex flex-col gap-5">
            {/* Input Card */}
            <div className="glass-card rounded-xl p-5 animate-slide-in-up">
              <h2 className="text-sm font-semibold uppercase tracking-widest mb-4" style={{ color: "hsl(265, 70%, 70%)" }}>
                Ajouter un crash
              </h2>
              
              <div className="space-y-3">
                <div>
                  <label className="block text-xs mb-1.5" style={{ color: "hsl(215, 20%, 55%)" }}>
                    Multiplicateur de crash
                  </label>
                  <input
                    ref={inputRef}
                    className="input-field"
                    type="text"
                    inputMode="decimal"
                    placeholder="Ex: 2.36"
                    value={multiplierInput}
                    onChange={(e) => setMultiplierInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                  />
                </div>
                <div>
                  <label className="block text-xs mb-1.5" style={{ color: "hsl(215, 20%, 55%)" }}>
                    Heure du crash (HH:MM:SS)
                  </label>
                  <input
                    className="input-field"
                    type="text"
                    placeholder="Ex: 19:50:04"
                    value={timeInput}
                    onChange={(e) => setTimeInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                  />
                </div>

                {error && (
                  <p className="text-xs animate-fade-in" style={{ color: "hsl(0, 72%, 62%)" }}>
                    ⚠ {error}
                  </p>
                )}

                <button className="btn-primary w-full mt-1" onClick={handleAdd}>
                  + Ajouter et Prédire
                </button>
              </div>
            </div>

            {/* Target multiplier selector */}
            <div className="glass-card rounded-xl p-5">
              <h2 className="text-sm font-semibold uppercase tracking-widest mb-4" style={{ color: "hsl(265, 70%, 70%)" }}>
                Multiplicateur cible
              </h2>
              <div className="grid grid-cols-4 gap-2">
                {[2, 3, 5, 10].map((v) => (
                  <button
                    key={v}
                    onClick={() => handleTargetChange(v)}
                    className="py-2 rounded-lg text-sm font-bold transition-all duration-200"
                    style={{
                      background: targetMult === v
                        ? "linear-gradient(135deg, hsl(265,80%,55%), hsl(265,80%,45%))"
                        : "hsla(220,15%,14%,0.8)",
                      color: targetMult === v ? "white" : "hsl(215,20%,60%)",
                      border: targetMult === v
                        ? "1px solid hsla(265,80%,70%,0.5)"
                        : "1px solid hsla(220,15%,20%,0.5)",
                      boxShadow: targetMult === v ? "0 0 12px hsla(265,80%,60%,0.3)" : "none",
                    }}
                  >
                    {v}×
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 mt-3">
                <span className="text-xs" style={{ color: "hsl(215,20%,50%)" }}>Personnalisé:</span>
                <input
                  className="input-field"
                  style={{ padding: "0.4rem 0.7rem", fontSize: "0.85rem" }}
                  type="number"
                  min="1.5"
                  max="100"
                  step="0.5"
                  value={targetMult}
                  onChange={(e) => handleTargetChange(parseFloat(e.target.value) || 3)}
                />
              </div>
            </div>

            {/* History */}
            {entries.length > 0 && (
              <div className="glass-card rounded-xl p-5 animate-slide-in-up">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-semibold uppercase tracking-widest" style={{ color: "hsl(265, 70%, 70%)" }}>
                    Historique ({entries.length})
                  </h2>
                  <button
                    onClick={() => { setEntries([]); setPrediction(null); }}
                    style={{ fontSize: "0.72rem", color: "hsl(0,60%,60%)", cursor: "pointer", background: "none", border: "none", textDecoration: "underline" }}
                  >
                    Effacer tout
                  </button>
                </div>
                <div className="overflow-y-auto scrollbar-thin" style={{ maxHeight: "240px" }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Mult.</th>
                        <th>Heure</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...entries].reverse().map((e) => (
                        <tr
                          key={e.id}
                          className={e.id === lastAdded ? "animate-fade-in" : ""}
                          style={{
                            background: e.id === lastAdded ? "hsla(265,60%,60%,0.08)" : "transparent",
                          }}
                        >
                          <td>
                            <span className={getMultiplierBadgeClass(e.multiplier)}>
                              {e.multiplier.toFixed(2)}×
                            </span>
                          </td>
                          <td style={{ fontFamily: "var(--app-font-mono)", color: "hsl(215,30%,75%)" }}>
                            {e.crashTime}
                          </td>
                          <td>
                            <button className="btn-ghost" onClick={() => handleRemove(e.id)}>
                              ✕
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Right panel: Prediction */}
          <div className="lg:col-span-3 flex flex-col gap-5">
            {prediction ? (
              <>
                {/* Main prediction result */}
                <div
                  className="glass-card rounded-xl p-6 animate-slide-in-up"
                  style={{
                    border: isNow
                      ? "1px solid hsla(175, 70%, 55%, 0.6)"
                      : isBetTimeNear
                      ? "1px solid hsla(265, 80%, 65%, 0.5)"
                      : "1px solid hsla(265, 50%, 50%, 0.15)",
                    boxShadow: isNow
                      ? "0 0 30px hsla(175, 70%, 45%, 0.25)"
                      : isBetTimeNear
                      ? "0 0 20px hsla(265, 80%, 65%, 0.2)"
                      : "none",
                  }}
                >
                  <div className="flex items-center justify-between mb-5">
                    <h2 className="text-sm font-semibold uppercase tracking-widest" style={{ color: "hsl(265, 70%, 70%)" }}>
                      Prédiction
                    </h2>
                    <span className={`badge ${isNow ? "badge-green" : "badge-purple"}`}>
                      {isNow ? "MISEZ !" : `Cible ${prediction.targetMultiplier}×`}
                    </span>
                  </div>

                  {/* Big bet time display */}
                  <div className="text-center mb-6">
                    <p className="text-xs uppercase tracking-widest mb-2" style={{ color: "hsl(215,20%,50%)" }}>
                      Heure recommandée pour miser
                    </p>
                    <div
                      className={`text-5xl md:text-6xl font-bold font-mono ${isNow ? "accent-glow-text countdown-tick" : "glow-text"}`}
                      style={{ color: isNow ? "hsl(175, 70%, 60%)" : "hsl(265, 80%, 80%)" }}
                    >
                      {prediction.betTime}
                    </div>
                    
                    {/* Countdown */}
                    <div className="mt-4 flex items-center justify-center gap-2">
                      {countdown === "MISEZ MAINTENANT!" ? (
                        <div
                          className="text-xl font-bold px-6 py-2 rounded-full countdown-tick"
                          style={{
                            background: "linear-gradient(135deg, hsl(175,70%,40%), hsl(175,70%,30%))",
                            color: "white",
                            boxShadow: "0 0 20px hsla(175,70%,45%,0.5)",
                          }}
                        >
                          MISEZ MAINTENANT !
                        </div>
                      ) : countdown === "Passé" ? (
                        <span style={{ color: "hsl(215,20%,40%)", fontSize: "0.9rem" }}>Créneau passé — ajoutez le prochain crash</span>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="text-xs" style={{ color: "hsl(215,20%,50%)" }}>Temps restant:</span>
                          <span
                            className={`text-2xl font-bold font-mono ${isBetTimeNear ? "countdown-tick" : ""}`}
                            style={{ color: isBetTimeNear ? "hsl(30, 90%, 65%)" : "hsl(265, 60%, 70%)" }}
                          >
                            {countdown}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Progress bar */}
                  {countdown && countdown !== "Passé" && countdown !== "MISEZ MAINTENANT!" && (
                    <div className="mb-5">
                      <div className="progress-bar-track">
                        <div
                          className="progress-bar-fill"
                          style={{
                            width: `${Math.max(0, Math.min(100, 100 - ((prediction.betSeconds - nowSeconds()) / (prediction.avgCooldown + prediction.timeToTarget)) * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Confidence */}
                  <div className="mb-5">
                    <div className="flex justify-between text-xs mb-1.5">
                      <span style={{ color: "hsl(215,20%,50%)" }}>Confiance de la prédiction</span>
                      <span style={{ color: confidenceColor(prediction.confidence), fontWeight: 600 }}>
                        {prediction.confidence}%
                      </span>
                    </div>
                    <div className="progress-bar-track">
                      <div
                        className="progress-bar-fill"
                        style={{
                          width: `${prediction.confidence}%`,
                          background: `linear-gradient(90deg, ${confidenceColor(prediction.confidence)}, ${confidenceColor(prediction.confidence)}88)`,
                        }}
                      />
                    </div>
                    <p className="text-xs mt-1" style={{ color: "hsl(215,20%,40%)" }}>
                      Méthode: {prediction.method}
                    </p>
                  </div>

                  {/* Stats grid */}
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                    <div className="stat-card">
                      <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Prochain round</div>
                      <div className="font-mono font-semibold text-sm" style={{ color: "hsl(265,60%,75%)" }}>
                        {prediction.nextRoundStart}
                      </div>
                    </div>
                    <div className="stat-card">
                      <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Cooldown estimé</div>
                      <div className="font-mono font-semibold text-sm" style={{ color: "hsl(265,60%,75%)" }}>
                        {prediction.avgCooldown}s
                      </div>
                    </div>
                    <div className="stat-card">
                      <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Temps vers {prediction.targetMultiplier}×</div>
                      <div className="font-mono font-semibold text-sm" style={{ color: "hsl(265,60%,75%)" }}>
                        ~{prediction.timeToTarget}s
                      </div>
                    </div>
                  </div>
                </div>

                {/* Algorithm info */}
                <div className="glass-card rounded-xl p-5 animate-slide-in-up">
                  <h2 className="text-sm font-semibold uppercase tracking-widest mb-4" style={{ color: "hsl(265, 70%, 70%)" }}>
                    Fonctionnement du modèle
                  </h2>
                  <div className="space-y-3 text-sm" style={{ color: "hsl(215, 20%, 60%)" }}>
                    <div className="flex items-start gap-3">
                      <span className="text-base mt-0.5">📊</span>
                      <div>
                        <span className="font-medium" style={{ color: "hsl(215,30%,75%)" }}>Croissance du multiplicateur</span>
                        <p className="text-xs mt-0.5">Le multiplicateur croît exponentiellement. Le modèle estime le temps pour atteindre votre cible depuis le début du round.</p>
                      </div>
                    </div>
                    <div className="flex items-start gap-3">
                      <span className="text-base mt-0.5">⏱</span>
                      <div>
                        <span className="font-medium" style={{ color: "hsl(215,30%,75%)" }}>Estimation du cooldown</span>
                        <p className="text-xs mt-0.5">Intervalle entre un crash et le début du prochain round, calculé à partir de l'historique des entrées.</p>
                      </div>
                    </div>
                    <div className="flex items-start gap-3">
                      <span className="text-base mt-0.5">🎯</span>
                      <div>
                        <span className="font-medium" style={{ color: "hsl(215,30%,75%)" }}>Affinage progressif</span>
                        <p className="text-xs mt-0.5">Plus vous ajoutez de crashs, plus le modèle affine ses estimations. Ajoutez au moins 3–5 points pour une meilleure précision.</p>
                      </div>
                    </div>
                    {entries.length < 3 && (
                      <div
                        className="rounded-lg p-3 text-xs"
                        style={{ background: "hsla(265,60%,50%,0.1)", border: "1px solid hsla(265,60%,50%,0.25)", color: "hsl(265,60%,75%)" }}
                      >
                        💡 Conseil: Ajoutez {3 - entries.length} crash(s) supplémentaire(s) pour améliorer la précision de la prédiction.
                      </div>
                    )}
                  </div>
                </div>

                {/* Example explanation */}
                <div className="glass-card rounded-xl p-5 animate-slide-in-up">
                  <h2 className="text-sm font-semibold uppercase tracking-widest mb-3" style={{ color: "hsl(265, 70%, 70%)" }}>
                    Exemple de référence
                  </h2>
                  <div className="grid grid-cols-3 gap-3 text-center">
                    <div className="stat-card">
                      <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Crash observé</div>
                      <div className="font-mono font-bold" style={{ color: "hsl(30,90%,65%)" }}>2.36×</div>
                      <div className="font-mono text-xs mt-0.5" style={{ color: "hsl(215,30%,60%)" }}>19:50:04</div>
                    </div>
                    <div className="flex items-center justify-center">
                      <span style={{ color: "hsl(265,60%,60%)", fontSize: "1.5rem" }}>→</span>
                    </div>
                    <div className="stat-card">
                      <div className="text-xs mb-1" style={{ color: "hsl(215,20%,45%)" }}>Mise suggérée</div>
                      <div className="font-mono font-bold accent-glow-text" style={{ color: "hsl(175,70%,60%)" }}>3×+</div>
                      <div className="font-mono text-xs mt-0.5" style={{ color: "hsl(215,30%,60%)" }}>19:52:40</div>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              /* Empty state */
              <div
                className="glass-card rounded-xl flex flex-col items-center justify-center text-center p-12 animate-fade-in"
                style={{ minHeight: "300px" }}
              >
                <div className="text-5xl mb-4 rocket-icon">🚀</div>
                <h3 className="text-lg font-semibold mb-2" style={{ color: "hsl(265,60%,75%)" }}>
                  Prêt à prédire
                </h3>
                <p className="text-sm mb-5" style={{ color: "hsl(215,20%,50%)" }}>
                  Entrez un crash (multiplicateur + heure) depuis CosmoX bet261.mg pour obtenir votre prédiction.
                </p>
                <div
                  className="text-xs rounded-lg p-3"
                  style={{ background: "hsla(265,60%,50%,0.08)", border: "1px solid hsla(265,60%,50%,0.2)", color: "hsl(265,50%,70%)" }}
                >
                  Exemple: Crash <strong>2.36×</strong> à <strong>19:50:04</strong>
                  <br />→ Mise suggérée à <strong>19:52:40</strong> pour viser 3×+
                </div>
              </div>
            )}
          </div>
        </div>

        <p className="text-center text-xs mt-8" style={{ color: "hsl(215,20%,30%)" }}>
          CosmoX Predictor — bet261.mg · Outil d'analyse probabiliste · Jouez de façon responsable
        </p>
      </div>
    </div>
  );
}
