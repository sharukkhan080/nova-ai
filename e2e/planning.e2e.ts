import { expect, type Page, test } from '@playwright/test';
import {
  openConversationOptions,
  clearFakeRequests,
  FAKE_ANTHROPIC_URL,
  fakeRequests,
  register,
  uniqueEmail,
} from './helpers.js';

// The test user keeps the default timezone (UTC), so dates are computed in UTC.
const utcDate = (offsetDays = 0) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

async function addTask(page: Page, title: string, due?: string, goal?: string) {
  await page.getByTestId('task-title').fill(title);
  if (due) await page.getByTestId('task-due').fill(due);
  if (goal) await page.getByTestId('task-goal').selectOption({ label: goal });
  await page.getByTestId('task-add').click();
  await expect(page.getByTestId('task-row').filter({ hasText: title })).toBeVisible();
}

test('goals, tasks, briefing and a confirmed weekly plan', async ({ page }) => {
  await register(page, uniqueEmail('plan'), 'Planner');
  await page.getByTestId('nav-planning').click();
  await expect(page.locator('[data-state="empty"]')).toContainText('Nothing planned yet');

  await page.getByTestId('planning-goals').click();
  await page.getByTestId('goal-title').fill('Learn Rust');
  await page.getByTestId('goal-add').click();
  await expect(page.getByTestId('goal-row')).toContainText('0/0 tasks');

  await page.getByTestId('planning-tasks').click();
  await addTask(page, 'Read the Rust book', utcDate(-1), 'Learn Rust');
  await addTask(page, 'Write notes', utcDate(0));
  await addTask(page, 'Plan the project');
  await expect(
    page.getByTestId('task-row').filter({ hasText: 'Read the Rust book' }),
  ).toContainText('Overdue');

  // Today's briefing reflects the database exactly.
  await page.getByTestId('planning-today').click();
  await expect(page.getByTestId('briefing-counts')).toContainText('1 overdue');
  await expect(page.getByTestId('briefing-counts')).toContainText('1 due today');
  await expect(page.getByTestId('briefing-overdue')).toContainText('Read the Rust book');

  // Completing a task updates goal progress (from the database, not estimated).
  await page.getByTestId('planning-tasks').click();
  await page
    .getByTestId('task-row')
    .filter({ hasText: 'Read the Rust book' })
    .getByTestId('task-done')
    .check();
  await page.getByTestId('filter-completed').click();
  await expect(page.getByTestId('task-row')).toContainText('Read the Rust book');
  await page.getByTestId('planning-goals').click();
  await expect(page.getByTestId('goal-progress')).toHaveText('1/1 tasks');

  // The week view proposes a date for the undated task; nothing changes until confirmed.
  await page.getByTestId('planning-week').click();
  const proposal = page.getByTestId('proposal').filter({ hasText: 'Plan the project' });
  await expect(proposal).toContainText('No date');
  page.once('dialog', (dialog) => void dialog.dismiss());
  await page.getByTestId('apply-plan').click();
  await expect(page.getByTestId('apply-result')).toHaveCount(0);
  await expect(proposal).toBeVisible();

  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByTestId('apply-plan').click();
  await expect(page.getByTestId('apply-result')).toContainText('Updated');
  await page.getByTestId('planning-tasks').click();
  await expect(
    page.getByTestId('task-row').filter({ hasText: 'Plan the project' }),
  ).not.toContainText('No date');

  // Ask EVA (local model) adds a clearly labelled AI summary; the cloud is not contacted.
  await clearFakeRequests();
  await page.getByTestId('planning-today').click();
  await page.getByTestId('assist-run').click();
  await expect(page.getByTestId('assist-summary')).toHaveText(
    'Fake planning summary from your facts.',
  );
  await expect(page.getByTestId('assist-result')).toContainText('AI summary');
  expect(await fakeRequests(FAKE_ANTHROPIC_URL)).toHaveLength(0);
});

test('a due reminder is delivered once as an in-app notification', async ({ page }) => {
  await register(page, uniqueEmail('remind'), 'Reminded');
  await page.getByTestId('nav-planning').click();
  await page.getByTestId('planning-reminders').click();
  await expect(page.locator('[data-state="empty"]')).toBeVisible();

  const now = new Date();
  await page.getByTestId('reminder-title').fill('Stretch your legs');
  await page.getByTestId('reminder-date').fill(now.toISOString().slice(0, 10));
  await page.getByTestId('reminder-time').fill(now.toISOString().slice(11, 16));
  await page.getByTestId('reminder-add').click();
  await expect(page.getByTestId('reminder-row')).toContainText('Stretch your legs');

  // The scheduler runs every 2 s in this environment; the bell refreshes on load.
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId('bell-count')).toHaveText('1', { timeout: 1000 });
  }).toPass({ timeout: 20_000 });

  await page.getByTestId('bell').click();
  await expect(page.getByTestId('notification')).toHaveCount(1);
  await expect(page.getByTestId('notification')).toContainText('Stretch your legs');
  await page.getByTestId('notification').getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('bell-count')).toHaveCount(0);

  // Still exactly one notification after more scheduler runs.
  await page.waitForTimeout(4500);
  await page.reload();
  await page.getByTestId('bell').click();
  await expect(page.getByTestId('notification')).toHaveCount(1);
  await expect(page.getByTestId('reminder-row')).toContainText('completed');
});

test('tasks suggested from a local-only chat are created only after confirmation', async ({
  page,
}) => {
  await clearFakeRequests();
  await register(page, uniqueEmail('suggest'), 'Suggester');

  await page.getByTestId('composer-input').fill('todo: Buy train tickets. todo: Pack the tent');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('send')).toBeVisible();
  await expect(page.getByTestId('privacy-badge')).toHaveText('Local only');

  await openConversationOptions(page);
  await page.getByTestId('suggest-tasks').click();
  const box = page.getByTestId('task-suggestions');
  await expect(box).toContainText('not created yet');
  await expect(box).toContainText('Buy train tickets');
  await expect(box).toContainText('Pack the tent');

  // Nothing exists yet.
  await page.goto('/planning?view=tasks');
  await expect(page.locator('[data-state="empty"]')).toBeVisible();
  await page.goBack();

  await openConversationOptions(page);
  await page.getByTestId('suggest-tasks').click();
  await page.getByRole('checkbox', { name: 'Create Buy train tickets' }).check();
  await page.getByTestId('create-tasks').click();
  await expect(page.getByTestId('tasks-created')).toContainText('Created 1 task');

  await page.getByRole('link', { name: 'View tasks' }).click();
  await expect(page.getByTestId('task-row')).toHaveCount(1);
  await expect(page.getByTestId('task-row')).toContainText('Buy train tickets');
  await expect(page.getByTestId('task-row')).toContainText('from a conversation');
  expect(await fakeRequests(FAKE_ANTHROPIC_URL)).toHaveLength(0);
});
