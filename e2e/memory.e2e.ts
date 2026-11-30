import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import {
  openConversationOptions,
  openConversations,
  clearFakeRequests,
  FAKE_ANTHROPIC_URL,
  FAKE_OLLAMA_URL,
  fakeRequests,
  register,
  uniqueEmail,
} from './helpers.js';

async function sendMessage(page: Page, text: string) {
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('composer-input').press('Enter');
  // Wait for the reply to this message (the fake echoes it), so the fake's request
  // log holds this request — not the previous one.
  await expect(page.getByTestId('message').last()).toContainText(`Echo: ${text}`);
  await expect(page.getByTestId('send')).toBeVisible();
}

/**
 * Everything EVA told the model besides the conversation in the most recent chat
 * request: the system prompt, plus (Ollama) the per-reply context block that is
 * placed before the latest user message.
 */
async function lastChatSystem(url: string): Promise<string> {
  const requests = (await fakeRequests(url)).filter(
    (r) => r.path === '/api/chat' || r.path === '/v1/messages',
  );
  const body = requests.at(-1)?.body as
    { system?: string; messages?: { role: string; content: unknown }[] } | undefined;
  const text = (content: unknown) => (typeof content === 'string' ? content : '');
  const system = body?.system ?? text(body?.messages?.find((m) => m.role === 'system')?.content);
  const lastUser = text(body?.messages?.filter((m) => m.role === 'user').at(-1)?.content);
  const context = /^<context>\n([\s\S]*?)\n<\/context>/.exec(lastUser)?.[1] ?? '';
  return `${system}\n\n${context}`;
}

test('suggest, review, use, export and delete memories — local-only stays local', async ({
  page,
}) => {
  await clearFakeRequests();
  await register(page, uniqueEmail('memory'), 'Rememberer');

  // 1. A local-only conversation; EVA suggests memories from it on request.
  await sendMessage(page, 'remember: I prefer green tea. remember: I like loud jazz');
  await openConversationOptions(page);
  await page.getByTestId('suggest-memories').click();
  await expect(page.getByTestId('suggest-result')).toContainText('EVA suggested 2 memories');
  await expect(page.getByTestId('suggest-result')).toContainText(
    'Nothing is saved until you approve',
  );
  expect(await fakeRequests(FAKE_ANTHROPIC_URL)).toHaveLength(0);

  // 2. Review: suggestions are clearly unsaved and local-only in scope.
  await page.getByRole('link', { name: 'Review suggestions' }).click();
  await expect(page).toHaveURL(/\/memory\?tab=pending/);
  // Match on the card's own content (the source conversation title mentions both items).
  const card = (content: string) =>
    page
      .getByTestId('memory-card')
      .filter({ has: page.getByTestId('memory-content').getByText(content, { exact: true }) });
  const tea = card('I prefer green tea');
  const jazz = card('I like loud jazz');
  await expect(tea).toContainText('Suggested — not saved yet');
  await expect(tea).toContainText('Local only');
  await tea.getByTestId('memory-approve').click();
  await expect(page.getByTestId('memory-notice')).toContainText('Saved to your memories');
  await jazz.getByTestId('memory-reject').click();
  await expect(page.getByTestId('memory-notice')).toContainText('will not suggest it again');

  await page.getByTestId('tab-approved').click();
  await expect(page.getByTestId('memory-card')).toHaveCount(1);
  await expect(page.getByTestId('memory-card')).toContainText('I prefer green tea');
  await expect(page.getByTestId('memory-card')).toContainText('Not used in a reply yet');

  // 3. Back in the conversation: the approved memory is used (as data) for the next reply.
  await page.getByRole('link', { name: 'I prefer green tea' }).click();
  await expect(page.getByTestId('privacy-badge')).toHaveText('Local only');
  await sendMessage(page, 'Any drink ideas for the afternoon?');
  await expect(page.getByTestId('used-memories').last()).toContainText('Used 1 memory');
  const localSystem = await lastChatSystem(FAKE_OLLAMA_URL);
  expect(localSystem).toContain('- (preference) I prefer green tea');
  expect(localSystem).not.toContain('jazz');

  // 4. A cloud conversation never receives a local-only memory.
  await page.getByTestId('new-conversation-quick').click();
  await page.getByTestId('privacy-cloud').check();
  await sendMessage(page, 'Any drink ideas?');
  expect(await lastChatSystem(FAKE_ANTHROPIC_URL)).not.toContain('green tea');
  await expect(page.getByTestId('used-memories')).toHaveCount(0);

  // 5. Export downloads every memory as JSON.
  await page.getByTestId('nav-memory').click();
  await expect(page.getByTestId('memory-card')).toContainText('Used in 1 reply');
  const download = page.waitForEvent('download');
  await page.getByTestId('memory-export').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^nova-memories-\d{4}-\d{2}-\d{2}\.json$/);
  const exported = JSON.parse(await readFile(await file.path(), 'utf8')) as {
    format: string;
    memories: { content: string; status: string }[];
  };
  expect(exported.format).toBe('nova-memories');
  expect(exported.memories.map((m) => [m.content, m.status]).sort()).toEqual([
    ['I like loud jazz', 'rejected'],
    ['I prefer green tea', 'approved'],
  ]);

  // 6. Deleting a memory removes it from future prompts.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByTestId('memory-delete').click();
  await expect(page.locator('[data-state="empty"]')).toBeVisible();
  await page.getByTestId('nav-chat').click();
  await openConversations(page);
  await page.getByRole('link', { name: 'I prefer green tea' }).click();
  await sendMessage(page, 'Drink ideas again?');
  expect(await lastChatSystem(FAKE_OLLAMA_URL)).not.toContain('green tea');
});

test('search and manual memories', async ({ page }) => {
  await register(page, uniqueEmail('search'), 'Searcher');
  await page.getByTestId('nav-memory').click();
  await expect(page.locator('[data-state="empty"]')).toContainText('No memories yet');

  for (const text of ['Plans a trip to Japan', 'Learning the Rust language']) {
    await page.getByTestId('memory-new-content').fill(text);
    await page.getByTestId('memory-add').click();
    await expect(page.getByTestId('memory-notice')).toContainText('Memory added');
  }
  await page.getByTestId('memory-search').fill('japan');
  await expect(page.getByTestId('memory-card')).toHaveCount(1);
  await expect(page.getByTestId('memory-card')).toContainText('Plans a trip to Japan');

  // Duplicates are refused with a clear message, never overwriting.
  await page.getByTestId('memory-search').fill('');
  await page.getByTestId('memory-new-content').fill('plans a trip to JAPAN!');
  await page.getByTestId('memory-add').click();
  await expect(page.getByTestId('memory-error')).toContainText('already have a memory');
  await expect(page.getByTestId('memory-card')).toHaveCount(2);
});
