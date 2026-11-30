import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ICONS } from '../home/home-cards';

/**
 * The welcome side of the sign-in and sign-up pages: the EVA bot artwork,
 * a one-line introduction and what EVA really does (colour-coded like the
 * command center). Decorative artwork; all text is real copy.
 */
@Component({
  selector: 'nova-auth-hero',
  template: `
    <img class="bot" src="brand/nova-bot.png" alt="" />
    <p class="kicker">Personal AI agent</p>
    <p class="title">Meet <span>EVA</span>.</p>
    <p class="lead">Plan your day, remember what matters and act — always with your approval.</p>
    <ul class="features">
      <li>
        <span class="cc-ico solid" data-hue="green" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.calendar" /></svg
        ></span>
        <span><strong>Plan</strong> tasks, goals and reminders</span>
      </li>
      <li>
        <span class="cc-ico solid" data-hue="violet" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.bookmark" /></svg
        ></span>
        <span><strong>Remember</strong> only what you approve</span>
      </li>
      <li>
        <span class="cc-ico solid" data-hue="amber" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.bolt" /></svg
        ></span>
        <span><strong>Act</strong> only after you approve each change</span>
      </li>
      <li>
        <span class="cc-ico solid" data-hue="cyan" aria-hidden="true"
          ><svg viewBox="0 0 24 24"><path [attr.d]="icons.lock" /></svg
        ></span>
        <span><strong>Private</strong> by default — local-only conversations</span>
      </li>
    </ul>
  `,
  styles: `
    :host {
      display: grid;
      align-content: center;
      justify-items: start;
      gap: var(--nova-space-3);
      padding: var(--nova-space-8);
      border: 1px solid var(--nova-glass-border);
      border-radius: var(--nova-radius-lg);
      background:
        radial-gradient(
          ellipse 70% 60% at 30% 25%,
          rgb(var(--nova-accent-2-rgb) / 26%),
          transparent 70%
        ),
        radial-gradient(
          ellipse 60% 50% at 80% 100%,
          rgb(var(--nova-indigo-rgb) / 24%),
          transparent 70%
        ),
        rgb(var(--nova-surface-rgb) / 60%);
      box-shadow: var(--nova-glow-card);
    }
    p {
      margin: 0;
    }
    .bot {
      width: 190px;
      filter: drop-shadow(0 0 24px rgb(var(--nova-accent-rgb) / 35%));
    }
    .kicker {
      color: var(--nova-accent);
      font-size: 0.75rem;
      letter-spacing: 0.2em;
      text-transform: uppercase;
    }
    .title {
      font-size: clamp(1.8rem, 3vw, 2.4rem);
      font-weight: 700;
      line-height: 1.1;
    }
    .title span {
      color: var(--nova-accent-2);
    }
    .lead {
      max-width: 34ch;
      color: var(--nova-text-muted);
    }
    .features {
      display: grid;
      gap: var(--nova-space-3);
      margin: var(--nova-space-2) 0 0;
      padding: 0;
      list-style: none;
      font-size: 0.9rem;
    }
    .features li {
      display: flex;
      align-items: center;
      gap: var(--nova-space-3);
    }
    @media (max-width: 899.98px) {
      :host {
        justify-items: center;
        padding: var(--nova-space-4);
        text-align: center;
      }
      .bot {
        width: 120px;
      }
      .features {
        display: none;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuthHero {
  protected readonly icons = ICONS;
}
