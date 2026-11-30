import { type Browser, expect, type Page, test } from '@playwright/test';
import { register, signIn, uniqueEmail } from './helpers.js';

async function newPage(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

test('anonymous visitors are sent to the login page', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login\?returnUrl=%2F$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('register, restore the session after reload, sign out', async ({ page }) => {
  const email = uniqueEmail('reg');
  await register(page, email, 'Ada');

  // Settings shows live API status and this device's session.
  await page.getByTestId('nav-settings').click();
  await expect(page.locator('[data-state="ok"]')).toBeVisible();
  await expect(page.getByTestId('session-item')).toHaveCount(1);
  await expect(page.getByTestId('session-item')).toContainText('This device');

  // The session cookie is HttpOnly: scripts can see the XSRF cookie but not the session.
  const cookieString = await page.evaluate(() => document.cookie);
  expect(cookieString).toContain('XSRF-TOKEN=');
  expect(cookieString).not.toContain('nova_session');
  const sessionCookie = (await page.context().cookies()).find((c) => c.name === 'nova_session');
  expect(sessionCookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });

  // Session restoration survives a full reload.
  await page.reload();
  await expect(page.getByTestId('account-name')).toHaveText('Ada');

  await page.getByTestId('sign-out').click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login\?returnUrl=/);
});

test('rejects wrong credentials, then signs in and returns to the requested page', async ({
  page,
  browser,
}) => {
  const email = uniqueEmail('login');
  const setup = await newPage(browser);
  await register(setup, email, 'Grace');
  await setup.context().close();

  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);

  await signIn(page, email, 'not the password');
  await expect(page.getByTestId('form-error')).toHaveText('Invalid email or password');
  await expect(page.getByLabel('Password')).toHaveValue('');

  await signIn(page, email);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('account-name')).toHaveText('Grace');
});

test('signing out another device ends that session there', async ({ page, browser }) => {
  const email = uniqueEmail('devices');
  await register(page, email, 'Linus');

  const phone = await newPage(browser);
  await phone.goto('/login');
  await signIn(phone, email);
  await expect(phone.getByTestId('account-name')).toHaveText('Linus');
  await phone.getByTestId('nav-settings').click();

  // First device revokes the second one.
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('session-item')).toHaveCount(2);
  await page
    .getByTestId('session-item')
    .filter({ hasNotText: 'This device' })
    .getByRole('button', { name: 'Sign out' })
    .click();
  await expect(page.getByTestId('session-item')).toHaveCount(1);

  // The revoked device is bounced to login on its next API call.
  await phone.getByRole('button', { name: 'Refresh' }).last().click();
  await expect(phone).toHaveURL(/\/login\?reason=expired/);
  await expect(phone.getByTestId('session-expired')).toBeVisible();

  await phone.context().close();
});
