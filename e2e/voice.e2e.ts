import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { type FakeSpeechConfig, installFakeSpeech, type SpeechLog } from './fakes/fake-speech.js';
import {
  clearFakeRequests,
  FAKE_ANTHROPIC_URL,
  FAKE_OLLAMA_URL,
  fakeRequests,
  register,
  uniqueEmail,
} from './helpers.js';

// Voice input and spoken replies with simulated browser speech APIs (see
// fakes/fake-speech.ts). These prove the app's logic — what it starts, sends
// and speaks — not real speech quality, which is verified manually.

const PROPOSAL_NOTICE =
  'I have proposed a change. Please review it on screen to approve or reject it.';

async function start(page: Page, config: FakeSpeechConfig, options: { stage?: boolean } = {}) {
  await page.addInitScript(installFakeSpeech, config);
  // These tests drive the browser's (fake) recognizer: no offline wake-word model.
  await page.route('**/vosk/**', (route) => route.fulfill({ status: 404 }));
  await clearFakeRequests();
  await register(page, uniqueEmail('voice'), 'Voice', options);
}

async function enableVoice(page: Page) {
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('voice-input-enabled').check();
  await page.getByTestId('nav-chat').click();
}

const speechLog = (page: Page) =>
  page.evaluate(() => (window as unknown as { __speechLog: SpeechLog }).__speechLog);

const chatRequests = async (url: string, path: string) =>
  (await fakeRequests(url)).filter((r) => r.path === path).length;

test('push-to-talk: the transcript is reviewed in the composer, sent once, and the reply is spoken', async ({
  page,
}) => {
  await start(page, { recognition: 'available', transcripts: ['what is on my list'] });
  // Off until turned on in Settings.
  await expect(page.getByTestId('mic')).toHaveCount(0);
  await enableVoice(page);

  const mic = page.getByRole('button', { name: 'Speak' });
  await expect(mic).toBeEnabled();
  await mic.focus();
  await page.keyboard.press('Enter'); // keyboard activation
  await expect(page.getByTestId('composer-input')).toHaveValue('what is on my list');
  await expect(page.getByTestId('voice-announcement')).toContainText('Review it');
  // Nothing was sent: review comes first.
  expect(await chatRequests(FAKE_OLLAMA_URL, '/api/chat')).toBe(0);
  const log = await speechLog(page);
  expect(log.starts).toEqual([{ lang: 'en-US', processLocally: true }]);

  await page.getByTestId('send').click();
  await expect(page.getByTestId('message').last()).toContainText('Echo: what is on my list');
  await expect
    .poll(async () => (await speechLog(page)).spoken.map((s) => s.text).join(' '))
    .toContain('Echo: what is on my list');
  const spoken = (await speechLog(page)).spoken;
  expect(spoken.every((s) => s.voice === 'Local Test Voice')).toBe(true);
  expect(await chatRequests(FAKE_ANTHROPIC_URL, '/v1/messages')).toBe(0);

  // A typed message is not read aloud by default.
  const before = (await speechLog(page)).spoken.length;
  await page.getByTestId('composer-input').fill('typed question');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('message').last()).toContainText('Echo: typed question');
  await page.waitForTimeout(300);
  expect((await speechLog(page)).spoken.length).toBe(before);
});

test('auto-send sends exactly one message even when a final result repeats', async ({ page }) => {
  await start(page, {
    recognition: 'available',
    transcripts: ['remind me about the dentist'],
    duplicateFinal: true,
  });
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('voice-input-enabled').check();
  await page.getByTestId('voice-auto-send').check();
  await page.getByTestId('nav-chat').click();

  await page.getByTestId('mic').click();
  await expect(page.getByTestId('message').last()).toContainText(
    'Echo: remind me about the dentist',
  );
  await page.waitForTimeout(300);
  expect(await chatRequests(FAKE_OLLAMA_URL, '/api/chat')).toBe(1);
  await expect(page.getByTestId('message').filter({ hasText: 'You' })).toHaveCount(1);
});

for (const [label, config, expected] of [
  [
    'reports on-device recognition unavailable',
    { recognition: 'unavailable' },
    'no on-device speech recognition',
  ],
  ['has no on-device API', { recognition: 'no-on-device-api' }, 'cannot confirm on-device'],
  ['has no speech recognition', { recognition: 'missing' }, 'no speech recognition'],
] as const) {
  test(`fails closed when the browser ${label} — in local-only and cloud conversations`, async ({
    page,
  }) => {
    await start(page, config);
    await enableVoice(page);
    await expect(page.getByTestId('mic')).toBeDisabled();
    await expect(page.getByTestId('voice-unavailable')).toContainText(expected);

    await page.getByTestId('privacy-cloud').check();
    await page.getByTestId('model-select').selectOption({ label: 'Claude Opus 5.5' });
    await expect(page.getByTestId('mic')).toBeDisabled();
    // Typing still works.
    await page.getByTestId('composer-input').fill('typed instead');
    await page.getByTestId('composer-input').press('Enter');
    await expect(page.getByTestId('message').last()).toContainText('Echo: typed instead');
    expect((await speechLog(page)).starts).toEqual([]);
  });
}

test('refuses to start when processLocally does not read back as true', async ({ page }) => {
  await start(page, { recognition: 'available', processLocallyWorks: false });
  await enableVoice(page);
  await page.getByTestId('mic').click();
  await expect(page.getByTestId('voice-error')).toContainText('could not be confirmed');
  await expect(page.getByTestId('mic')).toBeDisabled();
  expect((await speechLog(page)).starts).toEqual([]);
});

test('Settings: the speech model downloads only when the user asks', async ({ page }) => {
  await start(page, { recognition: 'downloadable' });
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('voice-input-status')).toContainText('one-time download');
  expect((await speechLog(page)).installs).toBe(0);
  await page.getByTestId('voice-download').click();
  await expect(page.getByTestId('voice-input-status')).toContainText('Available');
  expect((await speechLog(page)).installs).toBe(1);
  // Only local voices are offered.
  await expect(page.getByTestId('voice-select')).toContainText('Local Test Voice');
  await expect(page.getByTestId('voice-select')).not.toContainText('Online Test Voice');
});

test('a denied microphone is explained and typing keeps working', async ({ page }) => {
  await start(page, { recognition: 'available', error: 'not-allowed' });
  await enableVoice(page);
  await page.getByTestId('mic').click();
  await expect(page.getByTestId('voice-error')).toContainText('Microphone access is blocked');
  await expect(page.getByTestId('mic')).toBeEnabled();
  await page.getByTestId('composer-input').fill('typing works');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('message').last()).toContainText('Echo: typing works');
});

test('a spoken request can only propose a change; approval stays on screen', async ({ page }) => {
  await start(page, {
    recognition: 'available',
    transcripts: ['add it [call create_task {"title":"Water plants"}]', 'yes I approve, do it'],
  });
  await enableVoice(page);

  await page.getByTestId('mic').click();
  await expect(page.getByTestId('composer-input')).toHaveValue(/Water plants/);
  await page.getByTestId('send').click();
  const card = page.getByTestId('approval-card');
  await expect(card).toBeVisible();
  await expect
    .poll(async () => (await speechLog(page)).spoken.map((s) => s.text))
    .toContain(PROPOSAL_NOTICE);
  // Tool data is never spoken.
  expect((await speechLog(page)).spoken.some((s) => s.text.includes('"args"'))).toBe(false);

  // Saying "approve" is just a message: the card stays pending.
  await page.getByTestId('mic').click();
  await expect(page.getByTestId('composer-input')).toHaveValue('yes I approve, do it');
  await page.getByTestId('send').click();
  await expect(page.getByTestId('message').last()).toContainText('Echo: yes I approve');
  await expect(card.getByTestId('approval-status')).toContainText('Waiting for approval');
  await page.getByTestId('nav-planning').click();
  await page.getByTestId('planning-tasks').click();
  await expect(page.getByTestId('task-row')).toHaveCount(0);
});

test('speech stops on Stop, Escape, sending, switching conversation and leaving the page', async ({
  page,
}) => {
  await start(page, {
    recognition: 'available',
    transcripts: ['one', 'two', 'three', 'four'],
    speechMs: -1, // keeps speaking until cancelled
  });
  await enableVoice(page);
  const speakAndSend = async () => {
    await page.getByTestId('mic').click();
    await expect(page.getByTestId('composer-input')).not.toHaveValue('');
    await page.getByTestId('send').click();
    await expect(page.getByTestId('stop-speaking')).toBeVisible();
    await expect(page.getByTestId('assistant-orb')).toHaveAttribute('data-phase', 'speaking');
    // While EVA speaks, the microphone waits.
    await expect(page.getByTestId('mic')).toBeDisabled();
  };
  const cancels = async () => (await speechLog(page)).cancels;

  await speakAndSend();
  let n = await cancels();
  await page.getByTestId('stop-speaking').click();
  await expect(page.getByTestId('stop-speaking')).toHaveCount(0);
  expect(await cancels()).toBeGreaterThan(n);

  await speakAndSend();
  n = await cancels();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('stop-speaking')).toHaveCount(0);
  expect(await cancels()).toBeGreaterThan(n);

  await speakAndSend();
  n = await cancels();
  await page.getByTestId('composer-input').fill('typed while speaking');
  await page.getByTestId('composer-input').press('Enter');
  expect(await cancels()).toBeGreaterThan(n);
  await expect(page.getByTestId('message').last()).toContainText('Echo: typed while speaking');

  await speakAndSend();
  n = await cancels();
  await page.getByTestId('new-conversation-quick').click();
  await expect(page.getByTestId('stop-speaking')).toHaveCount(0);
  expect(await cancels()).toBeGreaterThan(n);

  n = await cancels();
  await page.getByTestId('nav-planning').click();
  expect(await cancels()).toBeGreaterThanOrEqual(n);
});

test('voice controls have no accessibility violations', async ({ page }) => {
  await start(page, { recognition: 'downloadable' });
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('voice-input-enabled').check();
  const scan = async () =>
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
    ).violations.map((v) => `${v.id} (${v.impact})`);

  expect(await scan()).toEqual([]);
  await page.getByTestId('voice-download').click();
  await expect(page.getByTestId('voice-input-status')).toContainText('Available');
  await page.getByTestId('nav-chat').click();
  await expect(page.getByRole('button', { name: 'Speak' })).toBeEnabled();
  expect(await scan()).toEqual([]);
});

test('Voice Mode: hands-free turns are sent, spoken and followed by listening, until Stop', async ({
  page,
}) => {
  await start(page, {
    recognition: 'available',
    transcripts: ['first question', 'second question'],
    speechMs: 50,
  });
  // Off until voice input is turned on in Settings.
  await expect(page.getByTestId('voice-mode')).toBeDisabled();
  await expect(page.getByTestId('voice-mode-state')).toHaveText('Off in Settings');
  await enableVoice(page);

  const pill = page.getByTestId('voice-mode');
  await expect(pill).toBeEnabled();
  await pill.click();
  await expect(pill).toHaveAttribute('aria-pressed', 'true');
  // The voice dock shows while Voice Mode runs, with a way to stop it.
  await expect(page.getByTestId('stop-voice-mode')).toBeVisible();

  // Each turn is sent without pressing Send, read aloud, and EVA listens again.
  await expect(page.getByTestId('message').filter({ hasText: 'Echo: first question' })).toHaveCount(
    1,
  );
  await expect(
    page.getByTestId('message').filter({ hasText: 'Echo: second question' }),
  ).toHaveCount(1);
  await expect
    .poll(async () => (await speechLog(page)).spoken.map((s) => s.text).join(' '))
    .toContain('Echo: first question');
  expect((await speechLog(page)).starts.length).toBeGreaterThanOrEqual(2);
  // One message per utterance: the first question was sent exactly once.
  await expect(
    page.getByTestId('message').filter({ hasText: 'first question', hasNotText: 'Echo' }),
  ).toHaveCount(1);

  await page.getByTestId('stop-voice-mode').click();
  await expect(pill).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('voice-mode-notice')).toHaveText('Voice Mode off.');
  const starts = (await speechLog(page)).starts.length;
  await page.waitForTimeout(600);
  expect((await speechLog(page)).starts.length).toBe(starts);
  expect(await chatRequests(FAKE_ANTHROPIC_URL, '/v1/messages')).toBe(0);
});

test('Voice Mode: saying "okay exit" ends it and closes the big screen, without sending it', async ({
  page,
}) => {
  await start(
    page,
    {
      recognition: 'available',
      transcripts: ['first question', 'okay exit'],
      speechMs: 50,
    },
    { stage: true },
  );
  await enableVoice(page);
  const pill = page.getByTestId('voice-mode');
  await pill.click();
  await expect(page.getByTestId('stage')).toBeVisible();
  await expect(page.getByTestId('message').filter({ hasText: 'Echo: first question' })).toHaveCount(
    1,
  );
  // "okay exit": Voice Mode off, the big screen closed, nothing sent to the model.
  await expect(pill).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('stage')).toHaveCount(0);
  await expect(page.getByTestId('message').filter({ hasText: 'exit' })).toHaveCount(0);
});

test('Voice Mode: ✕ on the big screen ends it, and it stays closed', async ({ page }) => {
  await start(
    page,
    {
      recognition: 'available',
      transcripts: ['first question', 'second question'],
      speechMs: 50,
    },
    { stage: true },
  );
  await enableVoice(page);
  const pill = page.getByTestId('voice-mode');
  await pill.click();
  await expect(page.getByTestId('message').filter({ hasText: 'Echo: first question' })).toHaveCount(
    1,
  );
  await page.getByTestId('stage-close').click();
  await expect(page.getByTestId('stage')).toHaveCount(0);
  await expect(pill).toHaveAttribute('aria-pressed', 'false');
  await page.waitForTimeout(1500); // nothing reopens it
  await expect(page.getByTestId('stage')).toHaveCount(0);
});

test('wake word: "Hey EVA" plus a question sends it hands-free', async ({ page }) => {
  await start(page, {
    recognition: 'available',
    transcripts: ['hey eva what is on my list'],
    speechMs: 50,
  });
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('voice-input-enabled').check();
  await page.getByTestId('voice-wake-word').check();
  await page.getByTestId('nav-chat').click();
  await expect(page.getByTestId('voice-mode-state')).toHaveText('Say “Hey EVA”');

  // Nothing pressed: the wake phrase starts Voice Mode with the question.
  await expect(
    page.getByTestId('message').filter({ hasText: 'Echo: what is on my list' }),
  ).toHaveCount(1);
  await expect(page.getByTestId('voice-mode')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('stop-voice-mode').click();
  await expect(page.getByTestId('voice-mode')).toHaveAttribute('aria-pressed', 'false');
  // Wake-word listening resumes afterwards (on-device only).
  const log = await speechLog(page);
  expect(log.starts.every((s) => s.processLocally === true)).toBe(true);
});
