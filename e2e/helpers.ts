import { expect, type Page } from '@playwright/test';

/** Fake model servers started by the Playwright config (apps/api/test/fakes). */
export const FAKE_OLLAMA_URL = 'http://127.0.0.1:11435';
export const FAKE_ANTHROPIC_URL = 'http://127.0.0.1:11436';

export const PASSWORD = 'correct horse battery staple';

export function uniqueEmail(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/**
 * Registers through the UI and waits for the signed-in chat workspace. Tests
 * default to EVA asking before every change (autonomy off) unless
 * `autonomy: true` keeps the product default.
 */
export async function register(
  page: Page,
  email: string,
  displayName: string,
  options: { autonomy?: boolean; stage?: boolean } = {},
): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Display name').fill(displayName);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTestId('account-name')).toHaveText(displayName);
  if (!options.autonomy) await setAutonomy(page, false);
  if (!options.stage) await setVoiceSettings(page, { stage: false });
}

/**
 * Changes this device's voice settings for the signed-in user (browser storage,
 * as the Settings page does), then reloads so the app reads them. Tests turn the
 * big-screen replies off unless they are about them: the stage covers the chat.
 */
export async function setVoiceSettings(
  page: Page,
  changes: Record<string, unknown>,
): Promise<void> {
  await page.evaluate(async (values) => {
    const res = await fetch('/api/auth/session');
    const { user } = (await res.json()) as { user: { id: string } | null };
    if (!user) throw new Error('not signed in');
    const key = `nova.voice.v1.${user.id}`;
    const current = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
    localStorage.setItem(key, JSON.stringify({ ...current, ...values }));
  }, changes);
  await page.reload();
  await expect(page.getByTestId('account-name')).toBeVisible();
}

/** Turns EVA's automatic changes on or off for the signed-in user (through the API). */
export async function setAutonomy(page: Page, on: boolean): Promise<void> {
  const status = await page.evaluate(async (value) => {
    const token = document.cookie
      .split('; ')
      .find((c) => c.startsWith('XSRF-TOKEN='))
      ?.slice('XSRF-TOKEN='.length);
    const res = await fetch('/api/autonomy', {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        'X-XSRF-TOKEN': decodeURIComponent(token ?? ''),
      },
      body: JSON.stringify({ autoSaveMemories: value, autoCreatePlans: value }),
    });
    return res.status;
  }, on);
  expect(status).toBe(200);
}

/** Opens the open conversation's options (model, memories, tools, suggestions) if closed. */
export async function openConversationOptions(page: Page): Promise<void> {
  const toggle = page.getByTestId('conversation-options');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

/** Opens the conversations drawer. */
export async function openConversations(page: Page): Promise<void> {
  await page.getByTestId('toggle-conversations').click();
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toBeVisible();
}

export async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

interface RecordedRequest {
  path: string;
  body: unknown;
}

/** Requests a fake provider has received (to prove what did — or did not — leave the machine). */
export async function fakeRequests(baseUrl: string): Promise<RecordedRequest[]> {
  const res = await fetch(`${baseUrl}/__requests`);
  return ((await res.json()) as { requests: RecordedRequest[] }).requests;
}

export async function clearFakeRequests(): Promise<void> {
  await fetch(`${FAKE_OLLAMA_URL}/__requests`, { method: 'DELETE' });
  await fetch(`${FAKE_ANTHROPIC_URL}/__requests`, { method: 'DELETE' });
}
