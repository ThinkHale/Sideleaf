import { expect, test } from '@playwright/test';

test('asks for a reset link without saying whether the account exists', async ({ page }) => {
  await page.route('**/api/auth/request-password-reset', (route) =>
    route.fulfill({ json: { status: true } }),
  );
  await page.goto('/reset-password');
  await page.getByLabel('Email').fill('someone@example.test');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('status')).toContainText('If that address has a Sideleaf account');
});

test('chooses a new password from an emailed link and drops the token', async ({ page }) => {
  let sent: unknown;
  await page.route('**/api/auth/reset-password', (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { status: true } });
  });
  await page.goto('/reset-password#token=synthetic-token');
  await page.getByLabel('New password', { exact: false }).first().fill('synthetic-password-49');
  await page.getByLabel('Repeat new password').fill('synthetic-password-50');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByRole('alert')).toContainText('different');
  expect(sent).toBeUndefined();

  await page.getByLabel('Repeat new password').fill('synthetic-password-49');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByRole('status')).toContainText('Your password is changed');
  expect(sent).toMatchObject({ newPassword: 'synthetic-password-49', token: 'synthetic-token' });
  expect(new URL(page.url()).hash).toBe('');
});

test('offers a new link when the old one no longer works', async ({ page }) => {
  await page.route('**/api/auth/reset-password', (route) =>
    route.fulfill({ status: 400, json: { code: 'INVALID_TOKEN', message: 'Invalid token' } }),
  );
  await page.goto('/reset-password#token=expired');
  await page.getByLabel('New password', { exact: false }).first().fill('synthetic-password-49');
  await page.getByLabel('Repeat new password').fill('synthetic-password-49');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByRole('alert')).toContainText('expired or was already used');
  await expect(page.getByLabel('Email')).toBeVisible();
});
