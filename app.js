const SOLFEGE_NAMES = ["Do", "Do#", "Re", "Re#", "Mi", "Fa", "Fa#", "Sol", "Sol#", "La", "La#", "Si"];

const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11];
const NATURAL_MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10];
const HARMONIC_MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 11];
const MELODIC_MINOR_INTERVALS = [0, 2, 3, 5, 7, 9, 11];

const ROMAN_BASE = ["I", "II", "III", "IV", "V", "VI", "VII"];
const QUALITY_SUFFIX = { major: "Mayor", minor: "menor", diminished: "disminuido", augmented: "aumentado" };

function mkNat(degrees) {
  return degrees.map((d) => ({ d, s: "natural" }));
}
function mkSteps(pairs) {
  return pairs.map(([d, s]) => ({ d, s }));
}

const MAJOR_PROGRESSIONS = [
  { name: "I – IV – V – I", steps: mkNat([0, 3, 4, 0]) },
  { name: "I – V – vi – IV", steps: mkNat([0, 4, 5, 3]) },
  { name: "I – vi – IV – V", steps: mkNat([0, 5, 3, 4]) },
  { name: "ii – V – I", steps: mkNat([1, 4, 0]) },
  { name: "vi – IV – I – V", steps: mkNat([5, 3, 0, 4]) },
];

const MINOR_PROGRESSIONS = [
  { name: "i – iv – V – i", steps: mkSteps([[0, "natural"], [3, "natural"], [4, "harmonic"], [0, "natural"]]) },
  { name: "i – VI – III – VII", steps: mkNat([0, 5, 2, 6]) },
  { name: "i – iv – VII – III", steps: mkNat([0, 3, 6, 2]) },
  { name: "ii° – V – i", steps: mkSteps([[1, "harmonic"], [4, "harmonic"], [0, "natural"]]) },
  { name: "i – V – i (cadencia)", steps: mkSteps([[0, "natural"], [4, "harmonic"], [0, "natural"]]) },
];

const state = { tonicPc: 0, mode: "major" };

function midiToLabel(midi) {
  const pc = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  return `${SOLFEGE_NAMES[pc]}${octave}`;
}

function notesListStr(midis) {
  return midis.map(midiToLabel).join(" - ");
}

// Two octaves of the scale so triad-building (root/third/fifth) never needs
// modulo arithmetic or manual octave bookkeeping.
function buildExtendedScale(tonicMidi, intervals) {
  const extended = [];
  for (let oct = 0; oct < 2; oct++) {
    intervals.forEach((iv) => extended.push(tonicMidi + iv + oct * 12));
  }
  return extended;
}

function scaleAscending(tonicMidi, intervals) {
  const ext = buildExtendedScale(tonicMidi, intervals);
  return ext.slice(0, 7).concat([tonicMidi + 12]);
}

function triadQuality(thirdSemitones, fifthSemitones) {
  if (thirdSemitones === 4 && fifthSemitones === 7) return "major";
  if (thirdSemitones === 3 && fifthSemitones === 7) return "minor";
  if (thirdSemitones === 3 && fifthSemitones === 6) return "diminished";
  if (thirdSemitones === 4 && fifthSemitones === 8) return "augmented";
  return "major";
}

function romanFor(index, quality) {
  const base = ROMAN_BASE[index];
  if (quality === "minor") return base.toLowerCase();
  if (quality === "diminished") return base.toLowerCase() + "°";
  if (quality === "augmented") return base + "+";
  return base;
}

function chordDisplayName(root, quality) {
  const pc = ((root % 12) + 12) % 12;
  return `${SOLFEGE_NAMES[pc]} ${QUALITY_SUFFIX[quality]}`;
}

function buildTriads(tonicMidi, intervals) {
  const ext = buildExtendedScale(tonicMidi, intervals);
  const triads = [];
  for (let d = 0; d < 7; d++) {
    const root = ext[d];
    const third = ext[d + 2];
    const fifth = ext[d + 4];
    const quality = triadQuality(third - root, fifth - root);
    triads.push({
      degree: d,
      roman: romanFor(d, quality),
      quality,
      root,
      rootPosition: [root, third, fifth],
      firstInversion: [third, fifth, root + 12],
      secondInversion: [fifth, root + 12, third + 12],
    });
  }
  return triads;
}

// Pick, for each chord in a progression, whichever inversion (and octave
// placement) keeps the hand closest to where it just was — so playing the
// progression means small finger movements instead of jumping around.
function voicingDistance(a, b) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

function bestVoicing(triad, prevVoicing) {
  const shapes = [
    { midis: triad.rootPosition, label: "Fundamental" },
    { midis: triad.firstInversion, label: "1ª inversión" },
    { midis: triad.secondInversion, label: "2ª inversión" },
  ];

  let best = null;
  let bestDist = Infinity;
  let bestLabel = "Fundamental";

  shapes.forEach((shape) => {
    [-12, 0, 12].forEach((shift) => {
      const shifted = shape.midis.map((n) => n + shift).sort((a, b) => a - b);
      const dist = prevVoicing ? voicingDistance(shifted, prevVoicing) : shifted[0];
      if (dist < bestDist) {
        bestDist = dist;
        best = shifted;
        bestLabel = shape.label;
      }
    });
  });

  return { voicing: best, label: bestLabel };
}

// ---- Audio (additive piano-ish synth, shared shape with the note recognizer app) ----

const PIANO_HARMONICS = [
  { mult: 1, gain: 1.0, decayMult: 1.0 },
  { mult: 2, gain: 0.5, decayMult: 1.5 },
  { mult: 3, gain: 0.22, decayMult: 2.0 },
  { mult: 4, gain: 0.12, decayMult: 2.6 },
  { mult: 5, gain: 0.06, decayMult: 3.2 },
];

let audioCtx = null;
let limiterNode = null;

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function ensureAudioCtx() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    limiterNode = audioCtx.createDynamicsCompressor();
    limiterNode.threshold.value = -12;
    limiterNode.knee.value = 20;
    limiterNode.ratio.value = 8;
    limiterNode.attack.value = 0.003;
    limiterNode.release.value = 0.15;
    limiterNode.connect(audioCtx.destination);
  }
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
}

function playPianoNote(ctx, destination, freq, startTime, duration) {
  const attack = 0.006;
  const tail = 0.35;
  const ringTime = duration + tail;
  const peakGain = 0.22;

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = Math.min(9000, freq * 9);
  filter.Q.value = 0.6;
  filter.connect(destination);

  const detunes = [0, 1.0025, 0.9975];
  detunes.forEach((detune) => {
    PIANO_HARMONICS.forEach((h) => {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq * h.mult * detune;

      const decayTime = Math.max(0.08, ringTime / h.decayMult);
      const peak = (peakGain * h.gain) / detunes.length;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, startTime);
      gain.gain.linearRampToValueAtTime(peak, startTime + attack);
      gain.gain.exponentialRampToValueAtTime(0.0004, startTime + decayTime);

      osc.connect(gain).connect(filter);
      osc.start(startTime);
      osc.stop(startTime + decayTime + 0.05);
    });
  });
}

function playNotesSequence(midis, noteDur = 0.45, gap = 0.05) {
  const ctx = ensureAudioCtx();
  let t = ctx.currentTime + 0.05;
  midis.forEach((m) => {
    playPianoNote(ctx, limiterNode, midiToFreq(m), t, noteDur);
    t += noteDur + gap;
  });
}

function playChordNotes(midis, dur = 1.1) {
  const ctx = ensureAudioCtx();
  const t = ctx.currentTime + 0.05;
  midis.forEach((m) => playPianoNote(ctx, limiterNode, midiToFreq(m), t, dur));
}

function playProgressionChords(chordGroups, chordDur = 0.9, gap = 0.1) {
  const ctx = ensureAudioCtx();
  let t = ctx.currentTime + 0.05;
  chordGroups.forEach((group) => {
    group.forEach((m) => playPianoNote(ctx, limiterNode, midiToFreq(m), t, chordDur));
    t += chordDur + gap;
  });
}

// ---- Rendering ----

function scaleRowHtml(label, midis) {
  return `
    <div class="scale-row">
      <button class="play-btn" data-play-type="sequence" data-midis="${midis.join(",")}">▶</button>
      <span class="scale-label">${label}</span>
      <span class="scale-notes">${notesListStr(midis)}</span>
    </div>
  `;
}

function renderScaleSection(tonicMidi, mode) {
  let rows = "";
  if (mode === "major") {
    rows += scaleRowHtml("Mayor", scaleAscending(tonicMidi, MAJOR_INTERVALS));
  } else {
    rows += scaleRowHtml("Natural", scaleAscending(tonicMidi, NATURAL_MINOR_INTERVALS));
    rows += scaleRowHtml("Armónica", scaleAscending(tonicMidi, HARMONIC_MINOR_INTERVALS));
    rows += scaleRowHtml("Melódica (asc.)", scaleAscending(tonicMidi, MELODIC_MINOR_INTERVALS));
  }
  return `
    <section>
      <h3>Escala${mode === "minor" ? "s" : ""}</h3>
      ${mode === "minor" ? '<p class="section-note">El modo menor tiene tres formas. Los acordes de abajo se construyen sobre la menor natural, salvo el V (dominante), que toma la 7ª elevada de la armónica para resolver mejor hacia la tónica.</p>' : ""}
      ${rows}
    </section>
  `;
}

function inversionRowHtml(label, midis) {
  return `
    <div class="inversion-row">
      <button class="play-btn" data-play-type="chord" data-midis="${midis.join(",")}">▶</button>
      <span class="inv-label">${label}</span>
      <span class="inv-notes">${notesListStr(midis)}</span>
    </div>
  `;
}

function renderChordsSection(tonicMidi, mode) {
  const naturalIntervals = mode === "major" ? MAJOR_INTERVALS : NATURAL_MINOR_INTERVALS;
  const triads = buildTriads(tonicMidi, naturalIntervals);
  const harmonicTriads = mode === "minor" ? buildTriads(tonicMidi, HARMONIC_MINOR_INTERVALS) : null;

  const rows = triads
    .map((t, i) => {
      let altHtml = "";
      if (harmonicTriads && (i === 4 || i === 6)) {
        const alt = harmonicTriads[i];
        altHtml = `
          <div class="chord-alt">
            <button class="play-btn" data-play-type="chord" data-midis="${alt.rootPosition.join(",")}">▶</button>
            <span>Alterado (armónica): <strong>${alt.roman}</strong> — ${chordDisplayName(alt.root, alt.quality)} (${notesListStr(alt.rootPosition)})</span>
          </div>
        `;
      }
      return `
        <div class="chord-row">
          <div class="chord-head">
            <button class="play-btn" data-play-type="chord" data-midis="${t.rootPosition.join(",")}">▶</button>
            <span class="chord-roman ${t.quality}">${t.roman}</span>
            <span class="chord-name">${chordDisplayName(t.root, t.quality)} <span class="quality">(${notesListStr(t.rootPosition)})</span></span>
          </div>
          ${altHtml}
          <div class="inversions">
            ${inversionRowHtml("Fundamental", t.rootPosition)}
            ${inversionRowHtml("1ª inversión", t.firstInversion)}
            ${inversionRowHtml("2ª inversión", t.secondInversion)}
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <section>
      <h3>Acordes de la tonalidad</h3>
      <p class="section-note">Toca ▶ para escuchar cada acorde y cada una de sus inversiones.</p>
      ${rows}
    </section>
  `;
}

function renderProgressionsSection(tonicMidi, mode) {
  const naturalIntervals = mode === "major" ? MAJOR_INTERVALS : NATURAL_MINOR_INTERVALS;
  const naturalTriads = buildTriads(tonicMidi, naturalIntervals);
  const harmonicTriads = mode === "minor" ? buildTriads(tonicMidi, HARMONIC_MINOR_INTERVALS) : null;
  const progressions = mode === "major" ? MAJOR_PROGRESSIONS : MINOR_PROGRESSIONS;

  const rows = progressions
    .map((prog) => {
      const chords = prog.steps.map((step) => (step.s === "harmonic" ? harmonicTriads[step.d] : naturalTriads[step.d]));

      let prevVoicing = null;
      const voicedSteps = chords.map((t) => {
        const { voicing, label } = bestVoicing(t, prevVoicing);
        prevVoicing = voicing;
        return { t, voicing, label };
      });

      const chordNames = voicedSteps.map(({ t, label }) => `${t.roman} (${chordDisplayName(t.root, t.quality)}, ${label})`).join("  –  ");
      const notesLine = voicedSteps.map(({ voicing }) => notesListStr(voicing)).join("  →  ");
      const groups = voicedSteps.map(({ voicing }) => voicing.join(",")).join("|");

      return `
        <div class="progression-row">
          <button class="play-btn" data-play-type="progression" data-groups="${groups}">▶</button>
          <div class="progression-body">
            <div class="progression-name">${prog.name}</div>
            <div class="progression-chords">${chordNames}</div>
            <div class="progression-notes">${notesLine}</div>
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <section>
      <h3>Progresiones más usadas</h3>
      <p class="section-note">Para cada acorde se elige automáticamente la inversión que queda más cerca de la anterior, así mueves lo menos posible la mano al pasar de un acorde al siguiente.</p>
      ${rows}
    </section>
  `;
}

function renderResults() {
  const tonicMidi = 60 + state.tonicPc;
  const resultsEl = document.getElementById("results");
  resultsEl.innerHTML =
    renderScaleSection(tonicMidi, state.mode) +
    renderChordsSection(tonicMidi, state.mode) +
    renderProgressionsSection(tonicMidi, state.mode);
}

function renderTonicButtons() {
  const container = document.getElementById("tonicButtons");
  container.innerHTML = SOLFEGE_NAMES.map(
    (name, i) => `<button class="tonic-btn${state.tonicPc === i ? " active" : ""}" data-pc="${i}">${name}</button>`
  ).join("");
}

document.getElementById("tonicButtons").addEventListener("click", (e) => {
  const btn = e.target.closest(".tonic-btn");
  if (!btn) return;
  state.tonicPc = Number(btn.dataset.pc);
  renderTonicButtons();
  renderResults();
});

document.getElementById("modeButtons").addEventListener("click", (e) => {
  const btn = e.target.closest(".mode-btn");
  if (!btn) return;
  state.mode = btn.dataset.mode;
  document.querySelectorAll(".mode-btn").forEach((b) => b.classList.toggle("active", b === btn));
  renderResults();
});

document.getElementById("results").addEventListener("click", (e) => {
  const playBtn = e.target.closest(".play-btn");
  if (!playBtn) return;
  const type = playBtn.dataset.playType;
  if (type === "sequence") {
    playNotesSequence(playBtn.dataset.midis.split(",").map(Number));
  } else if (type === "chord") {
    playChordNotes(playBtn.dataset.midis.split(",").map(Number));
  } else if (type === "progression") {
    const groups = playBtn.dataset.groups.split("|").map((g) => g.split(",").map(Number));
    playProgressionChords(groups);
  }
});

renderTonicButtons();
renderResults();
