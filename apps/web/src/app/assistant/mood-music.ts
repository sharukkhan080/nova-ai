import { Injectable, signal } from '@angular/core';
import type { Mood } from './assistant-orb';

const STORAGE_KEY = 'nova.moodMusic';
const VOLUME = 0.22;

/** Each mood's music: chords (MIDI notes) that slowly follow each other, and a calm melody. */
const SCORES: Record<
  Mood,
  { chords: number[][]; scale: number[]; chordSec: number; noteSec: [number, number] }
> = {
  // Bright and gentle: Cmaj9 → Fmaj7 → Am7 → G6.
  morning: {
    chords: [
      [48, 55, 64, 71, 74],
      [53, 57, 64, 69, 72],
      [45, 52, 60, 67, 71],
      [43, 50, 59, 64, 67],
    ],
    scale: [72, 74, 76, 79, 81, 84],
    chordSec: 7,
    noteSec: [1.4, 2.8],
  },
  // Airy, like floating: Fmaj7#11 ↔ Dm9.
  afternoon: {
    chords: [
      [41, 53, 57, 64, 71],
      [38, 50, 57, 64, 65],
    ],
    scale: [69, 71, 72, 76, 77, 81],
    chordSec: 9,
    noteSec: [2, 4],
  },
  // Warm, a little wistful: Am9 → Fmaj7 → Cmaj7 → Em7.
  evening: {
    chords: [
      [45, 52, 60, 64, 71],
      [41, 53, 57, 64, 69],
      [48, 55, 59, 64, 67],
      [40, 52, 55, 62, 67],
    ],
    scale: [64, 67, 69, 72, 74, 76],
    chordSec: 8,
    noteSec: [1.8, 3.4],
  },
  // A slow music-box lullaby: Cmaj7 ↔ Am7, low and soft.
  night: {
    chords: [
      [36, 48, 55, 59, 64],
      [33, 45, 52, 57, 60],
    ],
    scale: [67, 69, 72, 76, 79],
    chordSec: 11,
    noteSec: [2.6, 5],
  },
};

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/**
 * Soothing background music for EVA's moods, synthesized in the browser (no
 * files): soft chord pads that change slowly and a few music-box notes, through
 * a gentle echo. On by default (browsers let it start at the first click or key
 * press); the user can turn it off (remembered on this device). Paused while
 * EVA listens or speaks, so the microphone does not hear it.
 */
@Injectable({ providedIn: 'root' })
export class MoodMusic {
  /** The user wants music (remembered). */
  readonly on = signal(readOn());
  /** Music is audible right now (on, and EVA is not busy). */
  readonly playing = signal(false);

  private mood: Mood = 'morning';
  private readonly busy = new Set<number>();
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private bus: GainNode | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private chord = 0;

  toggle(): void {
    this.on.set(!this.on());
    try {
      localStorage.setItem(STORAGE_KEY, this.on() ? '1' : '0');
    } catch {
      // Not remembered on this device.
    }
    this.update();
  }

  /** The mood to play (from the orb on screen). */
  setMood(mood: Mood): void {
    if (mood === this.mood) return;
    this.mood = mood;
    if (this.playing()) {
      this.stopScore();
      this.startScore();
    }
  }

  /** An orb reports that EVA is listening or speaking (music would be in the way), or not. */
  setBusy(id: number, busy: boolean): void {
    if (busy) this.busy.add(id);
    else this.busy.delete(id);
    this.update();
  }

  private update(): void {
    const audible = this.on() && this.busy.size === 0;
    if (audible === this.playing()) return;
    if (audible) this.start();
    else this.fadeOut();
  }

  private start(): void {
    if (typeof AudioContext === 'undefined') return;
    try {
      if (!this.ctx) {
        this.ctx = new AudioContext();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0;
        // A soft echo gives the notes space.
        this.bus = this.ctx.createGain();
        const delay = this.ctx.createDelay(2);
        delay.delayTime.value = 0.42;
        const feedback = this.ctx.createGain();
        feedback.gain.value = 0.32;
        const tone = this.ctx.createBiquadFilter();
        tone.type = 'lowpass';
        tone.frequency.value = 2400;
        this.bus.connect(this.master);
        this.bus.connect(delay);
        delay.connect(feedback).connect(tone).connect(delay);
        tone.connect(this.master);
        this.master.connect(this.ctx.destination);
      }
      void this.ctx.resume().catch(() => undefined);
      if (this.ctx.state !== 'running' && typeof document !== 'undefined') {
        // Browsers allow sound only after the user's first click or key press.
        const resume = () => void this.ctx?.resume().catch(() => undefined);
        document.addEventListener('pointerdown', resume, { once: true });
        document.addEventListener('keydown', resume, { once: true });
      }
      const t = this.ctx.currentTime;
      this.master!.gain.cancelScheduledValues(t);
      this.master!.gain.setValueAtTime(this.master!.gain.value, t);
      this.master!.gain.linearRampToValueAtTime(VOLUME, t + 2.5);
      this.playing.set(true);
      this.startScore();
    } catch {
      this.playing.set(false);
    }
  }

  private fadeOut(): void {
    this.playing.set(false);
    this.stopScore();
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(this.master.gain.value, t);
    this.master.gain.linearRampToValueAtTime(0, t + 0.6);
  }

  private startScore(): void {
    const score = SCORES[this.mood];
    const nextChord = () => {
      this.pad(score.chords[this.chord % score.chords.length], score.chordSec);
      this.chord++;
      this.timers.push(setTimeout(nextChord, score.chordSec * 1000));
    };
    const nextNote = () => {
      const note = score.scale[Math.floor(Math.random() * score.scale.length)];
      this.bell(note);
      const [lo, hi] = score.noteSec;
      this.timers.push(setTimeout(nextNote, (lo + Math.random() * (hi - lo)) * 1000));
    };
    nextChord();
    this.timers.push(setTimeout(nextNote, 1200));
  }

  private stopScore(): void {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  /** A soft chord: slow swell and fade, slightly detuned voices, overlapping the next. */
  private pad(notes: number[], seconds: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.bus) return;
    const t = ctx.currentTime;
    const end = t + seconds + 2.5;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.16, t + 2.2);
    env.gain.setValueAtTime(0.16, t + seconds - 0.5);
    env.gain.linearRampToValueAtTime(0, end);
    const warm = ctx.createBiquadFilter();
    warm.type = 'lowpass';
    warm.frequency.value = 1100;
    env.connect(warm).connect(this.bus);
    for (const [i, note] of notes.entries()) {
      const osc = ctx.createOscillator();
      osc.type = i === 0 ? 'sine' : 'triangle';
      osc.frequency.value = hz(note);
      osc.detune.value = (i % 2 ? 1 : -1) * 6;
      const level = ctx.createGain();
      level.gain.value = i === 0 ? 0.5 : 0.22;
      osc.connect(level).connect(env);
      osc.start(t);
      osc.stop(end);
    }
  }

  /** A music-box note: quick strike, long gentle ring. */
  private bell(note: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.bus) return;
    const t = ctx.currentTime;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.12, t + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 2.4);
    env.connect(this.bus);
    for (const [ratio, level] of [
      [1, 1],
      [2, 0.25],
      [3.01, 0.08],
    ]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = hz(note) * ratio;
      const g = ctx.createGain();
      g.gain.value = level;
      osc.connect(g).connect(env);
      osc.start(t);
      osc.stop(t + 2.5);
    }
  }
}

function readOn(): boolean {
  try {
    // On unless the user turned it off.
    return localStorage.getItem(STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}
