import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { appendFileSync } from 'node:fs';
import { clearFakeRequests, openConversationOptions, register, uniqueEmail } from './helpers.js';

// The command center: layout at desktop / tablet / mobile widths (one screen,
// no scrolling, at 1440 × 900), approval visibility, orb states (with and without motion), keyboard access and an
// automated accessibility scan (axe-core: WCAG 2.x A/AA rules).

const DESKTOP = { width: 1440, height: 900 };
const TABLET = { width: 1024, height: 768 };
const MOBILE = { width: 390, height: 844 };

/** Set NOVA_SCREENSHOTS=<dir> to save screenshots as visual evidence. */
async function snap(page: Page, name: string) {
  const dir = process.env['NOVA_SCREENSHOTS'];
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: false });
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector('main');
    return {
      document: document.documentElement.scrollWidth - window.innerWidth,
      main: main ? main.scrollWidth - main.clientWidth : 0,
    };
  });
  expect(overflow.document).toBeLessThanOrEqual(0);
  expect(overflow.main).toBeLessThanOrEqual(0);
}

async function sendMessage(page: Page, text: string) {
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('composer-input').press('Enter');
}

async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  // Set NOVA_AXE_REPORT=<file> to record every finding (all impact levels).
  const report = process.env['NOVA_AXE_REPORT'];
  if (report) {
    for (const v of results.violations) {
      appendFileSync(report, `${label}\t${v.impact}\t${v.id}\t${v.nodes.length}\t${v.help}\n`);
    }
  }
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

/** Opacity of an orb element (static state markers), as rendered. */
const orbPart = (page: Page, selector: string) =>
  page
    .getByTestId('assistant-orb')
    .locator(selector)
    .first()
    .evaluate((el) => Number(getComputedStyle(el).opacity));

test.beforeEach(async () => {
  await clearFakeRequests();
});

test('desktop: command center, cards and the assistant panel fit one screen', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await register(page, uniqueEmail('layout'), 'Ada Lovelace');

  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link')).toHaveText([
    'Home',
    'Overview',
    'Planning',
    'Memory',
    'Activity',
    'Actions',
    'Privacy',
    'Settings',
  ]);
  await expect(nav.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);

  // Home is the assistant alone, with EVA's welcome in the middle and no cards.
  await expect(page.getByTestId('command-center')).toBeHidden();
  await expect(page.getByTestId('welcome')).toBeVisible();

  // Overview: the assistant panel beside the cards; drawers stay closed.
  await nav.getByRole('link', { name: 'Overview' }).click();
  await expect(page).toHaveURL(/view=overview/);
  await expect(nav.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
  const assistant = page.getByRole('complementary', { name: 'Assistant' });
  await expect(assistant).toBeVisible();
  await expect(page.getByTestId('open-assistant')).toBeHidden();
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toBeHidden();
  await expect(page.getByRole('complementary', { name: 'Approvals and activity' })).toBeHidden();

  // Status bar: privacy, model, Voice Mode (not yet available) and approvals.
  await expect(page.getByTestId('pill-privacy')).toContainText('Local');
  await expect(page.getByTestId('telemetry')).toHaveText(/local · llama3\.2:fake/i);
  // Voice Mode needs voice input turned on in Settings first.
  await expect(page.getByTestId('voice-mode')).toBeDisabled();
  await expect(page.getByTestId('voice-mode-state')).toHaveText('Off in Settings');
  await expect(page.getByTestId('toggle-panel-count')).toHaveText('0');

  // Hero and real-data cards with honest empty states (a brand-new account).
  const orb = page.getByTestId('assistant-orb');
  await expect(orb).toHaveCount(1);
  await expect(orb).toHaveAttribute('data-size', 'hero');
  await expect(page.getByTestId('greeting')).toHaveText(
    /^Good (morning|afternoon|evening), Ada\.$/,
  );
  await expect(page.getByTestId('assistant-status')).toHaveText('Ready');
  await expect(page.getByTestId('state-list').locator('[aria-current="true"]')).toHaveText('Ready');
  await expect(page.getByTestId('hero-timezone')).toHaveText('UTC');
  await expect(page.getByTestId('planning-due')).toHaveText('0');
  await expect(page.getByTestId('card-actions-empty')).toBeVisible();
  await expect(page.getByTestId('card-memory')).toContainText('No memories yet');
  await expect(page.getByTestId('card-activity')).toContainText('No activity yet');
  await expect(page.getByTestId('card-tools')).toContainText('Search');
  await expect(page.getByTestId('card-privacy')).toContainText('Stays on this device');
  await expect(page.getByTestId('card-status')).toContainText('EVA is ready');
  // EVA's welcome (shown only; nothing is sent until the user does).
  await expect(assistant.getByTestId('welcome')).toContainText('How can I help you today?');

  // Everything is visible up front: no page or card-area scrolling at 1440 × 900.
  // The layout is tuned with Segoe UI (Windows). Elsewhere the system fallback font is
  // taller, so a few pixels of card-area scrolling are tolerated (see README limitations).
  await noHorizontalScroll(page);
  const overflow = await page.evaluate(() => {
    const center = document.querySelector('.cc-center')!;
    return center.scrollHeight - center.clientHeight;
  });
  expect(overflow).toBeLessThanOrEqual(process.platform === 'win32' ? 0 : 24);
  await snap(page, '1-desktop-command-center');

  // A suggested prompt only fills the composer.
  await page.getByTestId('suggestion').first().click();
  await expect(page.getByTestId('composer-input')).toHaveValue('What’s due today?');
  await expect(page.getByTestId('composer-input')).toBeFocused();

  // During a reply the hero orb and the state list follow it.
  await sendMessage(page, '[slow] tell me a story');
  await expect(page.getByTestId('assistant-status')).toHaveText(/Responding…|Thinking…/);
  await expect(orb).toHaveAttribute('data-phase', /responding|thinking/);
  await expect(page.getByTestId('state-list').locator('[aria-current="true"]')).toHaveText(
    'Processing',
  );
  await snap(page, '2-desktop-responding');
  await page.getByTestId('stop').click();
  await expect(page.getByTestId('assistant-status')).toHaveText('Ready');

  // Conversation options open in place and keep every control.
  await openConversationOptions(page);
  const options = page.getByRole('region', { name: 'Conversation options' });
  for (const id of [
    'model-select',
    'use-memories',
    'tools-enabled',
    'suggest-memories',
    'suggest-tasks',
  ]) {
    await expect(options.getByTestId(id)).toBeVisible();
  }
  await page.getByTestId('conversation-options').click();
  await expect(options).toBeHidden();

  // Hide the overview: back to Home, the conversation alone and centred.
  await page.getByTestId('toggle-focus').click();
  await expect(page).not.toHaveURL(/view=overview/);
  await expect(page.getByTestId('command-center')).toBeHidden();
  expect((await assistant.boundingBox())!.width).toBeGreaterThan(700);
  await expect(nav.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('message')).toHaveCount(2); // the same conversation
  await snap(page, '3-desktop-focus');
  await page.getByTestId('toggle-focus').click();
  await expect(page.getByTestId('command-center')).toBeVisible();

  // The Approvals pill opens the approvals drawer; Escape closes it.
  await page.getByTestId('toggle-panel').click();
  const drawer = page.getByRole('complementary', { name: 'Approvals and activity' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('today-glance')).toBeVisible();
  await expect(drawer.getByTestId('recent-activity')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(page.getByTestId('toggle-panel')).toBeFocused();

  // Privacy has its own route: a Settings section.
  await nav.getByRole('link', { name: 'Privacy' }).click();
  await expect(page.getByTestId('privacy-section')).toBeFocused();
  await expect(nav.locator('[aria-current="page"]')).toHaveText('Privacy');
});

test('pending approvals are counted everywhere and only the card approves', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await register(page, uniqueEmail('approvals'), 'Approver');
  await page.getByTestId('nav-overview').click();
  await sendMessage(page, 'Add it [call create_task {"title":"Book flights"}]');
  await expect(page.getByTestId('approval-card')).toHaveCount(1);

  // The pill, the rail and the Action Center all show it.
  await expect(page.getByTestId('toggle-panel-count')).toHaveText('1');
  await expect(page.getByTestId('toggle-panel')).toHaveClass(/alert/);
  await expect(page.getByTestId('nav-actions-count')).toContainText('1');
  await expect(page.getByTestId('card-actions-count')).toHaveText('1 pending');
  await expect(page.getByTestId('card-actions')).toContainText('Book flights');
  await expect(page.getByTestId('card-activity')).toContainText('Waiting for approval');
  await expect(page.getByTestId('pending-notice')).toContainText('1 change awaiting your approval');
  await page.getByTestId('pending-notice').click();
  await expect(page.getByTestId('approve')).toBeFocused();
  await snap(page, '4-desktop-pending');

  // From a new conversation, the card's Review opens the proposing conversation.
  await page.getByTestId('new-conversation-quick').click();
  const assistant = page.getByRole('complementary', { name: 'Assistant' });
  await expect(assistant.getByTestId('approval-card')).toHaveCount(0);
  await page.getByTestId('card-review').click();
  await expect(page).toHaveURL(/conversation=/);
  await expect(page.getByTestId('approve')).toBeFocused();

  // The rail's Actions item lists what waits (read-only; approving stays in the card).
  await page.getByTestId('nav-actions').click();
  await expect(page.getByTestId('activity-filter')).toHaveValue('pending_approval');
  await expect(page.getByTestId('activity-row')).toHaveCount(1);
  await page.getByTestId('nav-overview').click();

  for (const size of [TABLET, MOBILE]) {
    await page.setViewportSize(size);
    await expect(page.getByTestId('toggle-panel')).toBeVisible();
    await expect(page.getByTestId('toggle-panel-count')).toHaveText('1');
  }

  // Mobile: approving from the drawer works and every count updates.
  await page.getByTestId('toggle-panel').click();
  const drawer = page.getByRole('complementary', { name: 'Approvals and activity' });
  await expect(drawer.getByTestId('approval-card')).toBeVisible();
  await snap(page, '5-mobile-approvals-drawer');
  await drawer.getByTestId('approve').click();
  await expect(drawer.getByTestId('pending-empty')).toBeVisible();
  await expect(page.getByTestId('toggle-panel-count')).toHaveText('0');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('card-actions-empty')).toBeVisible();
  await expect(page.getByTestId('nav-actions-count')).toHaveCount(0);
});

test('tablet and mobile: the assistant opens from a floating button; no sideways scrolling', async ({
  page,
}) => {
  await page.setViewportSize(TABLET);
  await register(page, uniqueEmail('mobile'), 'Mobile');
  await page.goto('/?view=overview');
  const assistant = page.getByRole('complementary', { name: 'Assistant' });
  const fab = page.getByTestId('open-assistant');
  await expect(assistant).toBeHidden();
  await expect(page.getByTestId('card-planning')).toBeVisible();
  await noHorizontalScroll(page);
  await snap(page, '6-tablet-command-center');

  await fab.click();
  await expect(assistant).toBeVisible();
  await expect(assistant).toBeFocused();
  await snap(page, '7-tablet-assistant');
  await page.keyboard.press('Escape');
  await expect(assistant).toBeHidden();
  await expect(fab).toBeFocused();

  await page.setViewportSize(MOBILE);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(page.getByTestId('nav-privacy')).toBeHidden(); // reachable from Settings
  await noHorizontalScroll(page);
  await snap(page, '8-mobile-command-center');

  await fab.click();
  await expect(assistant).toBeVisible();
  await sendMessage(page, 'hello from my phone');
  await expect(page.getByTestId('message').last()).toContainText('Echo: hello from my phone');
  await noHorizontalScroll(page);
  await snap(page, '9-mobile-conversation');

  await page.getByTestId('toggle-conversations').click();
  const list = page.getByRole('complementary', { name: 'Conversations' });
  await expect(list).toBeVisible();
  await expect(list.getByTestId('conversation-link')).toHaveCount(1);
  await snap(page, '10-mobile-conversations-drawer');
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await page.getByTestId('close-assistant').click();
  await expect(assistant).toBeHidden();

  for (const [testId, name] of [
    ['nav-planning', 'planning'],
    ['nav-memory', 'memory'],
    ['nav-activity', 'activity'],
    ['nav-settings', 'settings'],
  ] as const) {
    await page.getByTestId(testId).click();
    await expect(page.getByTestId(testId)).toHaveAttribute('aria-current', 'page');
    await noHorizontalScroll(page);
    await snap(page, `11-mobile-${name}`);
  }
});

test('orb states stay distinct when reduced motion stops all animation', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await register(page, uniqueEmail('motion'), 'Motion');
  // Overview has one orb (the hero); Home's welcome adds a second, smaller one.
  await page.goto('/?view=overview');
  const animation = () =>
    page
      .getByTestId('assistant-orb')
      .locator('.core')
      .evaluate((el) => getComputedStyle(el).animationName);
  expect(await animation()).not.toBe('none');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await animation()).toBe('none');
  // Ready: no ripple, no notch.
  expect(await orbPart(page, '.r1')).toBe(0);
  expect(await orbPart(page, '.notch')).toBe(0);

  // Responding: ripple rings are drawn, still.
  await sendMessage(page, '[slow] keep going');
  await expect(page.getByTestId('assistant-orb')).toHaveAttribute('data-phase', 'responding');
  // Poll: the computed style can lag the phase attribute by a frame.
  await expect.poll(() => orbPart(page, '.r1')).toBeGreaterThan(0);
  expect(await animation()).toBe('none');
  await snap(page, '12-reduced-motion-responding');
  await page.getByTestId('stop').click();

  // Needs attention (offline): the notched ring is drawn.
  await page.context().setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.getByTestId('assistant-orb')).toHaveAttribute('data-phase', 'error');
  await expect(page.getByTestId('assistant-status')).toHaveText('Needs attention');
  await expect.poll(() => orbPart(page, '.notch')).toBe(1);
  await page.context().setOffline(false);
});

test('keyboard: the skip link moves focus to the page content', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await register(page, uniqueEmail('keys'), 'Keys');
  await page.reload();
  await expect(page.getByTestId('composer-input')).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to main content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();
});

test('no serious or critical accessibility violations on any page', async ({ page }) => {
  test.setTimeout(90_000); // many full-page scans
  const findings: string[] = [];
  const scan = async (label: string) => {
    for (const violation of await axe(page, label)) findings.push(`${label}: ${violation}`);
    await snap(page, `a11y-${label.replace(/[^a-z]+/g, '-')}`);
  };

  await page.setViewportSize(DESKTOP);
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await scan('login');
  await page.goto('/register');
  await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible();
  await scan('register');

  await register(page, uniqueEmail('axe'), 'Axe');
  await scan('assistant (new)');
  await sendMessage(page, 'Plan [call create_task {"title":"Check accessibility"}]');
  await expect(page.getByTestId('approval-card')).toBeVisible();
  await scan('assistant (with approval)');
  await openConversationOptions(page);
  await scan('assistant (options)');
  await page.getByTestId('toggle-panel').click();
  await scan('assistant (command panel)');
  await page.keyboard.press('Escape');
  await page.getByTestId('toggle-conversations').click();
  await scan('assistant (conversations)');
  await page.keyboard.press('Escape');
  await page.getByTestId('toggle-focus').click();
  await expect(page.getByTestId('command-center')).toBeVisible();
  await scan('overview');
  await page.getByTestId('toggle-focus').click();

  for (const [testId, label] of [
    ['nav-planning', 'planning'],
    ['nav-memory', 'memory'],
    ['nav-activity', 'activity'],
    ['nav-settings', 'settings'],
  ] as const) {
    await page.getByTestId(testId).click();
    await expect(page.getByTestId(testId)).toHaveAttribute('aria-current', 'page');
    await page.waitForLoadState('networkidle');
    await scan(label);
  }

  await page.setViewportSize(MOBILE);
  await page.getByTestId('nav-chat').click();
  await expect(page.getByTestId('composer-input')).toBeVisible();
  await scan('assistant (mobile)');
  // Overview on a phone: the cards, with the assistant behind a floating button.
  await page.goto('/?view=overview');
  await page.getByTestId('open-assistant').click();
  await expect(page.getByRole('complementary', { name: 'Assistant' })).toBeVisible();
  await scan('assistant (mobile panel)');

  expect(findings).toEqual([]);
});
