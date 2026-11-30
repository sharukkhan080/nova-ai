import { expect, type Page, test } from '@playwright/test';
import {
  clearFakeRequests,
  FAKE_ANTHROPIC_URL,
  FAKE_OLLAMA_URL,
  fakeRequests,
  openConversations,
  register,
  uniqueEmail,
} from './helpers.js';

// The API runs against fake Ollama (local) and fake Anthropic (cloud) servers,
// using the real adapters and the real Anthropic SDK.

async function sendMessage(page: Page, text: string) {
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('composer-input').press('Enter');
}

const lastReply = (page: Page) => page.getByTestId('message').last();

test.beforeEach(async ({ page }) => {
  await clearFakeRequests();
  await register(page, uniqueEmail('chat'), 'Chatter');
});

test('local-only chat streams from the local model and never contacts the cloud', async ({
  page,
}) => {
  await expect(page.getByTestId('privacy-local')).toBeChecked();
  // Cloud models are not even offered for a local-only conversation.
  await expect(page.getByTestId('model-select')).not.toContainText('Claude');

  await sendMessage(page, 'my private journal entry');

  await expect(lastReply(page).getByTestId('message-content')).toHaveText(
    'Echo: my private journal entry',
  );
  await expect(page.getByTestId('privacy-badge')).toHaveText('Local only');
  await expect(page).toHaveURL(/\?conversation=[0-9a-f-]{36}$/);

  const local = await fakeRequests(FAKE_OLLAMA_URL);
  expect(local.filter((r) => r.path === '/api/chat')).toHaveLength(1);
  expect(await fakeRequests(FAKE_ANTHROPIC_URL)).toHaveLength(0);

  // Persisted: survives a full reload, and shows in the sidebar as Local.
  await page.reload();
  await expect(lastReply(page).getByTestId('message-content')).toHaveText(
    'Echo: my private journal entry',
  );
  await expect(page.getByTestId('conversation-link')).toContainText('my private journal entry');
  await expect(page.getByTestId('conversation-link')).toContainText('Local');
  expect(await fakeRequests(FAKE_ANTHROPIC_URL)).toHaveLength(0);
});

test('cloud conversation streams from Claude', async ({ page }) => {
  await page.getByTestId('privacy-cloud').check();
  await page.getByTestId('model-select').selectOption({ label: 'Claude Opus 5.5' });

  await sendMessage(page, 'what is the capital of France?');

  await expect(lastReply(page).getByTestId('message-content')).toHaveText(
    'Echo: what is the capital of France?',
  );
  await expect(lastReply(page)).toContainText('claude-opus-5-5');
  await expect(page.getByTestId('privacy-badge')).toHaveText('Cloud allowed');
  const cloud = await fakeRequests(FAKE_ANTHROPIC_URL);
  expect(cloud).toHaveLength(1);
  expect(JSON.stringify(cloud[0].body)).toContain('what is the capital of France?');
});

test('stop a streaming reply, then see it persisted as stopped', async ({ page }) => {
  await sendMessage(page, '[slow] tell me a long story');

  await expect(lastReply(page).getByTestId('message-content')).toContainText('word2');
  await page.getByTestId('stop').click();

  await expect(lastReply(page)).toContainText('Stopped.');
  await expect(page.getByTestId('retry')).toBeVisible();
  await expect(page.getByTestId('send')).toBeVisible();

  await page.reload();
  await expect(lastReply(page)).toContainText('Stopped.');
  await expect(lastReply(page).getByTestId('message-content')).toContainText('word0');
});

test('a provider failure is shown with a retry option, and the draft composer stays usable', async ({
  page,
}) => {
  await sendMessage(page, '[fail-midstream] this will break');

  await expect(lastReply(page)).toContainText('could not be reached');
  await expect(page.getByTestId('send-error')).toBeVisible();
  await expect(page.getByTestId('retry')).toBeVisible();
  await expect(page.getByTestId('composer-input')).toBeEnabled();
});

test('model output is displayed as text, not executed', async ({ page }) => {
  let dialogs = 0;
  page.on('dialog', (dialog) => {
    dialogs++;
    void dialog.dismiss();
  });

  await sendMessage(page, '<img src=x onerror="alert(1)">');

  await expect(lastReply(page).getByTestId('message-content')).toHaveText(
    'Echo: <img src=x onerror="alert(1)">',
  );
  await expect(page.locator('[data-testid="message-content"] img')).toHaveCount(0);
  expect(dialogs).toBe(0);
});

test('delete a conversation', async ({ page }) => {
  await sendMessage(page, 'temporary');
  await expect(lastReply(page).getByTestId('message-content')).toHaveText('Echo: temporary');

  page.once('dialog', (dialog) => void dialog.accept());
  await openConversations(page);
  await page.getByRole('button', { name: 'Delete conversation temporary' }).click();

  await expect(page.getByTestId('conversation-link')).toHaveCount(0);
  // Back to an empty conversation: Home shows EVA's welcome again.
  await expect(page.getByTestId('welcome')).toBeVisible();
});
