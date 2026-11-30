import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import type { AssistantPhase } from './assistant-state';
import { MoodMusic } from './mood-music';

/**
 * The assistant's presence: the EVA bot artwork (public/brand/nova-bot.png)
 * inside holographic SVG rings. Each phase
 * shows a distinct set of elements (so phases stay distinguishable with
 * motion turned off); animation only adds movement. Purely decorative —
 * hidden from assistive technology; the phase is announced by the status text.
 *
 *   idle (Ready)      cyan core, tick ring and a slow orbiting arc; breathing
 *   thinking          violet, dashed inner ring; rings counter-rotate
 *   responding        cyan ripple rings; ripples flow outwards
 *   listening         bright cyan, thick outer ring; quick pulse
 *   speaking          waveform ring; ripples
 *   error (attention) amber notched ring; no motion
 *
 * EVA also has a mood by the time of day (props around the bot, emoji):
 *   morning   sunrise and a steaming coffee
 *   afternoon floating in rippling water, bubbles and a rubber duck
 *   evening   sunset glow, tea and the first star (5–8 pm)
 *   night     (8 pm–5 am) moon and stars; asleep (closed eyes, "z Z z") while idle. Woken (any
 *             other phase), it yawns ("awww", synthesized) and opens its eyes; after a
 *             minute of quiet it falls asleep again.
 * Preview a mood with ?mood=morning|afternoon|evening|night in the address.
 */
@Component({
  selector: 'nova-assistant-orb',
  host: {
    'aria-hidden': 'true',
    '[attr.data-phase]': 'phase()',
    '[attr.data-size]': 'size()',
    '[attr.data-mood]': 'mood()',
    '[attr.data-sleeping]': 'sleeping() || null',
    'data-testid': 'assistant-orb',
  },
  template: `
    <svg viewBox="0 0 200 200" focusable="false">
      <defs>
        <radialGradient [attr.id]="coreId" cx="40%" cy="36%" r="66%">
          <stop offset="0%" class="stop-hi" />
          <stop offset="48%" class="stop-mid" />
          <stop offset="100%" class="stop-lo" />
        </radialGradient>
        <radialGradient [attr.id]="haloId" cx="50%" cy="50%" r="50%">
          <stop offset="45%" class="halo-in" />
          <stop offset="100%" class="halo-out" />
        </radialGradient>
      </defs>
      <circle class="halo" cx="100" cy="100" r="99" [attr.fill]="'url(#' + haloId + ')'" />
      <circle class="ticks" cx="100" cy="100" r="92" />
      <circle class="ring" cx="100" cy="100" r="84" />
      <circle class="notch" cx="100" cy="100" r="84" />
      <circle class="arc" cx="100" cy="100" r="76" />
      <circle class="dashes" cx="100" cy="100" r="67" />
      <circle class="ripple r1" cx="100" cy="100" r="60" />
      <circle class="ripple r2" cx="100" cy="100" r="60" />
      <circle class="wave" cx="100" cy="100" r="61" />
      <circle class="core" cx="100" cy="100" r="52" [attr.fill]="'url(#' + coreId + ')'" />
      <ellipse class="orbit" cx="100" cy="156" rx="98" ry="16" />
    </svg>
    <img class="art" src="brand/nova-bot.png" alt="" />
    @if (sleeping() || waking()) {
      <!-- Covers the artwork's eyes (same box as .art) with sleepy or just-woken ones. -->
      <svg class="face" viewBox="0 0 252 208" focusable="false" [class.waking]="waking()">
        <defs>
          <radialGradient [attr.id]="patchId" cx="50%" cy="50%" r="50%">
            <stop offset="62%" class="patch-in" />
            <stop offset="100%" class="patch-out" />
          </radialGradient>
        </defs>
        <ellipse cx="127" cy="132" rx="52" ry="25" [attr.fill]="'url(#' + patchId + ')'" />
        <g class="eyes closed">
          <path d="M88 130 Q100 140 112 130" />
          <path d="M142 130 Q154 140 166 130" />
        </g>
        @if (waking()) {
          <g class="eyes open">
            <circle cx="100" cy="131" r="9" />
            <circle cx="154" cy="131" r="9" />
          </g>
          <ellipse class="mouth" cx="127" cy="158" rx="8" ry="9" />
        }
      </svg>
    }
    @if (size() !== 'compact') {
      <div class="props">
        @switch (mood()) {
          @case ('morning') {
            <span class="p sun">☀️</span>
            <span class="p coffee"
              >☕<i class="steam s1"></i><i class="steam s2"></i><i class="steam s3"></i
            ></span>
          }
          @case ('afternoon') {
            <div class="water">
              <svg viewBox="0 0 400 60" preserveAspectRatio="none" focusable="false">
                <path
                  class="w2"
                  d="M0 26 Q25 16 50 26 T100 26 T150 26 T200 26 T250 26 T300 26 T350 26 T400 26 V60 H0 Z"
                />
                <path
                  class="w1"
                  d="M0 20 Q25 10 50 20 T100 20 T150 20 T200 20 T250 20 T300 20 T350 20 T400 20 V60 H0 Z"
                />
              </svg>
              <i class="bubble b1"></i><i class="bubble b2"></i><i class="bubble b3"></i>
            </div>
            <span class="p duck">🦆</span>
            <span class="p splash">💦</span>
          }
          @case ('evening') {
            <span class="glow"></span>
            <span class="p tea">🍵</span>
            <span class="p star">⭐</span>
          }
          @default {
            <span class="p moon">🌙</span>
            <span class="p twinkle t1">✨</span>
            <span class="p twinkle t2">✨</span>
            @if (sleeping()) {
              <span class="z z1">z</span><span class="z z2">Z</span><span class="z z3">z</span>
            }
          }
        }
        @if (music.playing()) {
          <span class="note n1">♪</span><span class="note n2">♫</span><span class="note n3">♪</span>
        }
      </div>
    }
  `,
  styles: `
    :host {
      --orb-a: var(--nova-accent-rgb);
      --orb-b: var(--nova-accent-2-rgb);
      display: block;
      flex: none;
      width: clamp(180px, 28vh, 280px);
      height: clamp(180px, 28vh, 280px);
    }
    :host([data-size='stage']) {
      width: clamp(200px, 36vh, 400px);
      height: clamp(200px, 36vh, 400px);
    }
    :host([data-size='docked']) {
      width: 112px;
      height: 112px;
    }
    :host([data-size='compact']) {
      width: 48px;
      height: 48px;
    }
    :host([data-phase='thinking']) {
      --orb-a: var(--nova-accent-2-rgb);
      --orb-b: var(--nova-accent-rgb);
    }
    :host([data-phase='listening']) {
      --orb-b: var(--nova-accent-rgb);
    }
    :host([data-phase='error']) {
      --orb-a: var(--nova-warning-rgb);
      --orb-b: var(--nova-danger-rgb);
    }
    :host {
      position: relative;
      container-type: size;
    }
    .art {
      position: absolute;
      top: 50%;
      left: 50%;
      width: 98%;
      transform: translate(-50%, -52%);
      pointer-events: none;
      filter: drop-shadow(0 0 10px rgb(var(--orb-a) / 45%));
    }
    svg {
      width: 100%;
      height: 100%;
      overflow: visible;
    }
    circle {
      transform-origin: 100px 100px;
    }
    .stop-hi {
      stop-color: rgb(var(--orb-a) / 95%);
    }
    .stop-mid {
      stop-color: rgb(var(--orb-b) / 70%);
    }
    .stop-lo {
      stop-color: rgb(var(--nova-bg-elevated-rgb) / 95%);
    }
    .halo-in {
      stop-color: rgb(var(--orb-a) / 16%);
    }
    .halo-out {
      stop-color: rgb(var(--orb-a) / 0%);
    }
    .orbit {
      fill: none;
      stroke: rgb(var(--orb-b) / 45%);
      stroke-width: 1.5;
    }
    .ticks {
      fill: none;
      stroke: rgb(var(--orb-a) / 45%);
      stroke-width: 3;
      stroke-dasharray: 1 5.5;
    }
    .ring {
      fill: none;
      stroke: rgb(var(--orb-a) / 30%);
      stroke-width: 1;
    }
    .notch,
    .dashes,
    .ripple,
    .wave {
      fill: none;
      opacity: 0;
    }
    .arc {
      fill: none;
      stroke: rgb(var(--orb-b) / 75%);
      stroke-width: 2.5;
      stroke-linecap: round;
      stroke-dasharray: 70 408;
    }
    .dashes {
      stroke: rgb(var(--orb-a) / 70%);
      stroke-width: 2;
      stroke-dasharray: 18 10;
    }
    .ripple {
      stroke: rgb(var(--orb-a) / 55%);
      stroke-width: 1.5;
    }
    .wave {
      stroke: rgb(var(--orb-a) / 80%);
      stroke-width: 4;
      stroke-dasharray: 2 4 6 4 3 5;
    }
    .notch {
      stroke: rgb(var(--orb-a) / 90%);
      stroke-width: 3;
      stroke-dasharray: 120 12 120 12 150 114;
    }
    .core {
      filter: drop-shadow(0 0 18px rgb(var(--orb-a) / 55%));
    }
    .spark {
      fill: rgb(var(--nova-text-rgb) / 35%);
      filter: blur(3px);
    }

    /* Night: sleepy or just-woken eyes over the artwork's own. */
    .patch-in {
      stop-color: rgb(var(--nova-mood-face-rgb));
    }
    .patch-out {
      stop-color: rgb(var(--nova-mood-face-rgb) / 0%);
    }
    .face {
      position: absolute;
      top: 50%;
      left: 50%;
      width: 98%;
      height: auto;
      aspect-ratio: 252 / 208;
      transform: translate(-50%, -52%);
      pointer-events: none;
    }
    .face circle {
      transform-origin: 127px 131px;
    }
    .eyes path,
    .eyes circle,
    .mouth {
      fill: none;
      stroke: rgb(var(--nova-mood-eye-rgb));
      stroke-width: 4.5;
      stroke-linecap: round;
      filter: drop-shadow(0 0 4px rgb(var(--nova-mood-eye-rgb)));
    }
    .face.waking .closed {
      animation: eyes-shut 1.8s var(--nova-ease) forwards;
    }
    .face .open {
      opacity: 0;
      transform-origin: 127px 131px;
      animation: eyes-pop 1.8s var(--nova-ease) forwards;
    }
    .face .mouth {
      transform-origin: 127px 158px;
      transform: scale(0);
      animation: yawn 1.8s var(--nova-ease) forwards;
    }

    /* Moods: props around the bot (emoji), sized with the orb. */
    .props {
      position: absolute;
      inset: 0;
      pointer-events: none;
    }
    .p {
      position: absolute;
      font-size: 14cqw;
      line-height: 1;
      filter: drop-shadow(0 0 6px rgb(var(--nova-mood-shade-rgb) / 45%));
    }
    :host([data-size='docked']) .p {
      font-size: 18cqw;
    }
    .sun {
      top: 2%;
      right: 4%;
      font-size: 17cqw;
      animation:
        sun-rise 2.4s var(--nova-ease) both,
        sun-glow 5s ease-in-out 2.4s infinite;
    }
    .coffee {
      right: 2%;
      bottom: 10%;
      animation: bob 4s ease-in-out infinite;
    }
    .steam {
      position: absolute;
      bottom: 85%;
      width: 2.2cqw;
      height: 9cqw;
      border-radius: 50%;
      background: rgb(var(--nova-mood-light-rgb) / 55%);
      filter: blur(1.5px);
      opacity: 0;
      animation: steam 2.6s ease-out infinite;
    }
    .s1 {
      left: 22%;
    }
    .s2 {
      left: 46%;
      animation-delay: 0.8s;
    }
    .s3 {
      left: 68%;
      animation-delay: 1.6s;
    }
    .water {
      position: absolute;
      left: 6%;
      right: 6%;
      bottom: 4%;
      height: 34%;
      overflow: hidden;
      border-radius: 0 0 50% 50% / 0 0 70% 70%;
    }
    .water svg {
      width: 200%;
      height: 100%;
      animation: waves 5s linear infinite;
    }
    .w1 {
      fill: rgb(var(--nova-mood-water-rgb) / 50%);
    }
    .w2 {
      fill: rgb(var(--nova-mood-deep-water-rgb) / 45%);
    }
    .bubble {
      position: absolute;
      bottom: 0;
      width: 3cqw;
      height: 3cqw;
      border: 1px solid rgb(var(--nova-mood-light-rgb) / 70%);
      border-radius: 50%;
      opacity: 0;
      animation: bubble 3.2s ease-in infinite;
    }
    .b1 {
      left: 28%;
    }
    .b2 {
      left: 55%;
      animation-delay: 1.1s;
    }
    .b3 {
      left: 74%;
      animation-delay: 2.2s;
    }
    .duck {
      right: 6%;
      bottom: 16%;
      font-size: 13cqw;
      animation: duck 3s ease-in-out infinite;
    }
    .glow {
      position: absolute;
      inset: 30% 0 -6%;
      border-radius: 50%;
      background: radial-gradient(
        ellipse at 50% 100%,
        rgb(var(--nova-mood-sunset-rgb) / 45%),
        rgb(var(--nova-mood-rose-rgb) / 18%) 45%,
        transparent 70%
      );
    }
    .tea {
      left: 2%;
      bottom: 10%;
      animation: bob 4.5s ease-in-out infinite;
    }
    .star {
      top: 4%;
      right: 10%;
      font-size: 9cqw;
      animation: twinkle 3s ease-in-out infinite;
    }
    .moon {
      top: 2%;
      left: 4%;
      font-size: 16cqw;
      animation: bob 6s ease-in-out infinite;
    }
    .twinkle {
      font-size: 7cqw;
      animation: twinkle 2.4s ease-in-out infinite;
    }
    .t1 {
      top: 8%;
      right: 12%;
    }
    .t2 {
      bottom: 22%;
      left: 6%;
      animation-delay: 1.2s;
    }
    .z {
      position: absolute;
      top: 18%;
      right: 18%;
      color: rgb(var(--nova-mood-z-rgb));
      font-weight: 800;
      font-size: 9cqw;
      text-shadow: 0 0 8px rgb(var(--nova-mood-eye-rgb) / 80%);
      opacity: 0;
      animation: snooze 3.6s ease-out infinite;
    }
    .z2 {
      font-size: 12cqw;
      animation-delay: 1.2s;
    }
    .z3 {
      animation-delay: 2.4s;
    }

    /* Mood scenes, while EVA is idle (busy, it concentrates). */
    :host([data-phase='idle'][data-mood='morning']) .coffee {
      animation: sip-right 12s ease-in-out infinite;
    }
    :host([data-phase='idle'][data-mood='evening']) .tea {
      animation: sip-left 13s ease-in-out infinite;
    }
    :host([data-phase='idle'][data-mood='morning']) .art {
      animation: stretch 12s ease-in-out infinite;
    }
    :host([data-phase='idle'][data-mood='evening']) .art {
      animation: sway 13s ease-in-out infinite;
    }
    :host([data-phase='idle'][data-mood='afternoon']) .art {
      animation: float 3.4s ease-in-out infinite;
    }
    :host([data-sleeping]) .art,
    :host([data-sleeping]) .face {
      animation: sleep-breath 5s ease-in-out infinite;
    }
    :host([data-phase='idle'][data-mood='afternoon']) .duck {
      animation: swim 14s linear infinite;
    }
    :host([data-phase='idle'][data-mood='night']) .moon {
      animation: rock 6s ease-in-out infinite;
    }
    .sun::before {
      content: '';
      position: absolute;
      inset: -45%;
      z-index: -1;
      border-radius: 50%;
      background: repeating-conic-gradient(
        rgb(var(--nova-mood-sun-rgb) / 30%) 0deg 10deg,
        transparent 10deg 30deg
      );
      mask: radial-gradient(
        circle,
        transparent 30%,
        rgb(var(--nova-mood-shade-rgb)) 32%,
        transparent 70%
      );
      animation: spin 16s linear infinite;
    }
    .splash {
      left: 22%;
      bottom: 30%;
      font-size: 9cqw;
      opacity: 0;
      animation: splash 5s ease-out 1s infinite;
    }
    .note {
      position: absolute;
      bottom: 30%;
      color: rgb(var(--nova-mood-note-rgb));
      font-size: 9cqw;
      text-shadow: 0 0 8px rgb(var(--nova-accent-2-rgb) / 80%);
      opacity: 0;
      animation: note 4.5s ease-out infinite;
    }
    .n1 {
      left: 6%;
    }
    .n2 {
      right: 8%;
      animation-delay: 1.5s;
    }
    .n3 {
      left: 20%;
      animation-delay: 3s;
    }

    /* Static state markers (visible with or without motion). */
    :host([data-phase='thinking']) .dashes {
      opacity: 1;
    }
    :host([data-phase='responding']) .r1 {
      opacity: 0.8;
      transform: scale(1.12);
    }
    :host([data-phase='responding']) .r2 {
      opacity: 0.5;
      transform: scale(1.28);
    }
    :host([data-phase='listening']) .ticks {
      stroke: rgb(var(--orb-a) / 90%);
      stroke-width: 5;
    }
    :host([data-phase='speaking']) .wave {
      opacity: 1;
    }
    :host([data-phase='error']) .notch {
      opacity: 1;
    }
    :host([data-phase='error']) .arc,
    :host([data-phase='error']) .ticks {
      opacity: 0.35;
    }

    /* Motion. */
    :host([data-phase='idle']) .core {
      animation: breathe 6s var(--nova-ease) infinite;
    }
    :host([data-phase='idle']) .arc {
      animation: spin 14s linear infinite;
    }
    :host([data-phase='idle']) .ticks {
      animation: spin 90s linear infinite;
    }
    :host([data-sleeping]) .core {
      animation: breathe 9s var(--nova-ease) infinite;
    }
    :host([data-sleeping]) .art {
      filter: drop-shadow(0 0 6px rgb(var(--orb-a) / 25%)) brightness(0.8);
    }
    :host([data-phase='thinking']) .arc {
      animation: spin 1.6s linear infinite;
    }
    :host([data-phase='thinking']) .dashes {
      animation: spin 4s linear infinite reverse;
    }
    :host([data-phase='thinking']) .core {
      animation: breathe 2.4s var(--nova-ease) infinite;
    }
    :host([data-phase='responding']) .r1,
    :host([data-phase='speaking']) .r1 {
      animation: ripple 1.8s var(--nova-ease) infinite;
    }
    :host([data-phase='responding']) .r2,
    :host([data-phase='speaking']) .r2 {
      animation: ripple 1.8s var(--nova-ease) 0.9s infinite;
    }
    :host([data-phase='responding']) .arc,
    :host([data-phase='speaking']) .arc {
      animation: spin 6s linear infinite;
    }
    :host([data-phase='speaking']) .wave {
      animation: spin 3s linear infinite;
    }
    :host([data-phase='listening']) .core {
      animation: breathe 1.2s var(--nova-ease) infinite;
    }
    :host([data-phase='listening']) .ticks {
      animation: spin 20s linear infinite reverse;
    }

    @keyframes breathe {
      50% {
        transform: scale(1.06);
      }
    }
    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }
    @keyframes ripple {
      0% {
        opacity: 0.9;
        transform: scale(1);
      }
      100% {
        opacity: 0;
        transform: scale(1.65);
      }
    }
    @keyframes eyes-shut {
      0%,
      55% {
        opacity: 1;
      }
      65%,
      100% {
        opacity: 0;
      }
    }
    @keyframes eyes-pop {
      0%,
      58% {
        opacity: 0;
        transform: scale(0.4);
      }
      70% {
        opacity: 1;
        transform: scale(1.25);
      }
      85% {
        opacity: 1;
        transform: scale(1);
      }
      100% {
        opacity: 0;
      }
    }
    @keyframes yawn {
      0% {
        transform: scale(0);
      }
      20%,
      50% {
        transform: scale(1.3, 1.6);
      }
      65%,
      100% {
        transform: scale(0);
      }
    }
    @keyframes sun-rise {
      from {
        opacity: 0;
        transform: translateY(40%);
      }
    }
    @keyframes sun-glow {
      50% {
        filter: drop-shadow(0 0 14px rgb(var(--nova-mood-sun-rgb) / 85%));
      }
    }
    @keyframes bob {
      50% {
        transform: translateY(-6%);
      }
    }
    @keyframes steam {
      0% {
        opacity: 0;
        transform: translateY(0) scaleX(1);
      }
      30% {
        opacity: 0.8;
      }
      100% {
        opacity: 0;
        transform: translateY(-120%) scaleX(1.8);
      }
    }
    @keyframes waves {
      to {
        transform: translateX(-50%);
      }
    }
    @keyframes bubble {
      0% {
        opacity: 0;
        transform: translateY(0);
      }
      20% {
        opacity: 0.9;
      }
      100% {
        opacity: 0;
        transform: translateY(-900%);
      }
    }
    @keyframes duck {
      50% {
        transform: translateY(-8%) rotate(-8deg);
      }
    }
    @keyframes twinkle {
      50% {
        opacity: 0.25;
        transform: scale(0.7);
      }
    }
    /* The cup travels to EVA's mouth, tips for a sip, and goes back. */
    @keyframes sip-right {
      0%,
      40% {
        transform: translate(0, 0) rotate(0);
      }
      52% {
        transform: translate(-30cqw, -8cqw) rotate(-12deg);
      }
      57%,
      73% {
        transform: translate(-33cqw, -9cqw) rotate(-34deg);
      }
      88%,
      100% {
        transform: translate(0, 0) rotate(0);
      }
    }
    @keyframes sip-left {
      0%,
      40% {
        transform: translate(0, 0) rotate(0);
      }
      52% {
        transform: translate(30cqw, -8cqw) rotate(12deg);
      }
      57%,
      73% {
        transform: translate(33cqw, -9cqw) rotate(34deg);
      }
      88%,
      100% {
        transform: translate(0, 0) rotate(0);
      }
    }
    /* EVA leans into the sip, and stretches in the morning. */
    @keyframes stretch {
      0%,
      20%,
      48%,
      100% {
        transform: translate(-50%, -52%) rotate(0) scale(1);
      }
      30% {
        transform: translate(-50%, -55%) rotate(-4deg) scale(1.04, 1.06);
      }
      38% {
        transform: translate(-50%, -54%) rotate(4deg) scale(1.04, 1.06);
      }
      57%,
      73% {
        transform: translate(-48%, -51%) rotate(5deg);
      }
    }
    @keyframes sway {
      0%,
      100% {
        transform: translate(-50%, -52%) rotate(-2.5deg);
      }
      50% {
        transform: translate(-50%, -52%) rotate(2.5deg);
      }
      57%,
      73% {
        transform: translate(-52%, -51%) rotate(-5deg);
      }
    }
    @keyframes float {
      0%,
      100% {
        transform: translate(-50%, -52%) rotate(-1.5deg);
      }
      50% {
        transform: translate(-50%, -46%) rotate(1.5deg);
      }
    }
    @keyframes sleep-breath {
      0%,
      100% {
        transform: translate(-50%, -52%) scale(1);
      }
      50% {
        transform: translate(-50%, -51%) scale(1.035, 0.98);
      }
    }
    @keyframes swim {
      0% {
        transform: translateX(0) scaleX(1);
      }
      45% {
        transform: translateX(-62cqw) scaleX(1);
      }
      50% {
        transform: translateX(-62cqw) scaleX(-1);
      }
      95% {
        transform: translateX(0) scaleX(-1);
      }
      100% {
        transform: translateX(0) scaleX(1);
      }
    }
    @keyframes rock {
      50% {
        transform: rotate(-14deg) translateY(-4%);
      }
    }
    @keyframes splash {
      0% {
        opacity: 0;
        transform: translateY(0) scale(0.5);
      }
      12% {
        opacity: 1;
        transform: translateY(-40%) scale(1);
      }
      30%,
      100% {
        opacity: 0;
        transform: translateY(10%) scale(0.8);
      }
    }
    @keyframes note {
      0% {
        opacity: 0;
        transform: translate(0, 0) rotate(-10deg);
      }
      20% {
        opacity: 1;
      }
      100% {
        opacity: 0;
        transform: translate(20%, -260%) rotate(14deg);
      }
    }
    @keyframes snooze {
      0% {
        opacity: 0;
        transform: translate(0, 0) rotate(-10deg);
      }
      25% {
        opacity: 1;
      }
      100% {
        opacity: 0;
        transform: translate(60%, -180%) rotate(12deg);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      circle,
      .art,
      .p,
      .z,
      .steam,
      .bubble,
      .water svg,
      .face,
      .face *,
      .note,
      .sun::before {
        animation: none !important;
      }
      .z {
        opacity: 0.8;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssistantOrb {
  private static instances = 0;
  /** Gradient ids must be unique in the document. */
  private readonly uid = ++AssistantOrb.instances;
  protected readonly coreId = `nova-orb-core-${this.uid}`;
  protected readonly haloId = `nova-orb-halo-${this.uid}`;
  protected readonly patchId = `nova-orb-patch-${this.uid}`;

  readonly phase = input<AssistantPhase>('idle');
  readonly size = input<'hero' | 'docked' | 'compact' | 'stage'>('hero');

  /** The time of day, re-read every 15 s (moods change by the hour). */
  private readonly now = signal(Date.now());
  /** Last time EVA was doing something (not idle); at night it sleeps after a quiet minute. */
  private readonly lastActive = signal(0);
  protected readonly waking = signal(false);
  private readonly preview = previewMood();

  readonly mood = computed<Mood>(() => this.preview ?? moodAt(new Date(this.now())));
  protected readonly sleeping = computed(
    () =>
      this.mood() === 'night' &&
      this.phase() === 'idle' &&
      !this.waking() &&
      this.now() - this.lastActive() > SLEEP_AFTER_MS,
  );

  protected readonly music = inject(MoodMusic);

  constructor() {
    const tick = setInterval(() => this.now.set(Date.now()), 15_000);
    let wake: ReturnType<typeof setTimeout> | undefined;
    inject(DestroyRef).onDestroy(() => {
      clearInterval(tick);
      clearTimeout(wake);
      this.music.setBusy(this.uid, false);
    });
    // The music follows the mood and pauses while EVA listens or speaks.
    effect(() => {
      const mood = this.mood();
      const busy = this.phase() === 'listening' || this.phase() === 'speaking';
      untracked(() => {
        this.music.setMood(mood);
        this.music.setBusy(this.uid, busy);
      });
    });
    effect(() => {
      if (this.phase() === 'idle') return;
      untracked(() => {
        // Woken from sleep: eyes open with a yawn.
        if (this.mood() === 'night' && Date.now() - this.lastActive() > SLEEP_AFTER_MS) {
          this.waking.set(true);
          clearTimeout(wake);
          wake = setTimeout(() => this.waking.set(false), WAKE_MS);
          if (this.size() !== 'compact') yawn();
        }
        this.lastActive.set(Date.now());
        this.now.set(Date.now());
      });
    });
  }
}

export type Mood = 'morning' | 'afternoon' | 'evening' | 'night';

/** Quiet this long at night, and EVA falls asleep. */
const SLEEP_AFTER_MS = 60_000;
/** The wake-up animation (yawn, eyes pop open). */
const WAKE_MS = 1800;

/** EVA's mood at this local time. */
export function moodAt(date: Date): Mood {
  const h = date.getHours();
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 17) return 'afternoon';
  if (h >= 17 && h < 20) return 'evening';
  return 'night';
}

const MOODS: readonly Mood[] = ['morning', 'afternoon', 'evening', 'night'];

/** ?mood=… in the address previews a mood (for trying them out). */
function previewMood(): Mood | null {
  try {
    const value = new URLSearchParams(globalThis.location?.search ?? '').get('mood');
    return MOODS.includes(value as Mood) ? (value as Mood) : null;
  } catch {
    return null;
  }
}

let lastYawn = 0;

/**
 * A short, cute "awww" yawn, synthesized (no sound file): a voice-like buzz whose
 * pitch rises then sinks, shaped by two vowel resonances gliding from "ah" to "oo".
 * At most one per few seconds (several orbs may wake together); silent if the
 * browser does not allow sound yet.
 */
function yawn(): void {
  if (Date.now() - lastYawn < 4000 || typeof AudioContext === 'undefined') return;
  lastYawn = Date.now();
  try {
    const ctx = new AudioContext();
    void ctx.resume().catch(() => undefined);
    const t = ctx.currentTime;
    const voice = ctx.createOscillator();
    voice.type = 'sawtooth';
    voice.frequency.setValueAtTime(240, t);
    voice.frequency.linearRampToValueAtTime(330, t + 0.35);
    voice.frequency.linearRampToValueAtTime(290, t + 0.9);
    voice.frequency.exponentialRampToValueAtTime(150, t + 1.5);
    const vibrato = ctx.createOscillator();
    const depth = ctx.createGain();
    vibrato.frequency.value = 5.5;
    depth.gain.value = 5;
    vibrato.connect(depth).connect(voice.frequency);

    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, t);
    out.gain.exponentialRampToValueAtTime(0.22, t + 0.15);
    out.gain.setValueAtTime(0.22, t + 0.9);
    out.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
    const formant = (from: number, to: number, q: number, level: number) => {
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.Q.value = q;
      band.frequency.setValueAtTime(from, t);
      band.frequency.linearRampToValueAtTime(from, t + 0.5);
      band.frequency.exponentialRampToValueAtTime(to, t + 1.4);
      const gain = ctx.createGain();
      gain.gain.value = level;
      voice.connect(band).connect(gain).connect(out);
    };
    formant(780, 320, 6, 1); // "ah" → "oo"
    formant(1200, 760, 8, 0.6);
    out.connect(ctx.destination);
    voice.start(t);
    vibrato.start(t);
    voice.stop(t + 1.7);
    vibrato.stop(t + 1.7);
    voice.onended = () => void ctx.close().catch(() => undefined);
  } catch {
    // No sound: the yawn is only seen.
  }
}
