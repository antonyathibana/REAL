import { brand } from '@app/config';
import type { EmailTemplate, SmsTemplate } from '@app/jobs';

/**
 * Message templates. Plain strings, no template engine: every parameter is
 * HTML-escaped on the way into the HTML body, and links are restricted to
 * http(s), so a parameter can never inject markup or a script URL.
 */

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const safeLink = (url: string) => (/^https?:\/\//i.test(url) ? url : '#');

function layout(heading: string, paragraphs: string[], action?: { label: string; url: string }): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 14px;line-height:1.55">${escapeHtml(p)}</p>`).join('');
  const button = action
    ? `<p style="margin:22px 0"><a href="${escapeHtml(safeLink(action.url))}" style="background:${brand.colors.primary};color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600;display:inline-block">${escapeHtml(action.label)}</a></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f2ee;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1b1a17">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:28px">
<div style="font-weight:700;font-size:18px;color:${brand.colors.primary};margin-bottom:18px">${escapeHtml(brand.name)}</div>
<h1 style="font-size:20px;margin:0 0 14px">${escapeHtml(heading)}</h1>${body}${button}
<p style="margin:22px 0 0;font-size:12px;color:#6b665d">If you did not expect this email you can ignore it. Need help? ${escapeHtml(brand.supportEmail)}</p>
</div></body></html>`;
}

function email(subject: string, heading: string, paragraphs: string[], action?: { label: string; url: string }): RenderedEmail {
  const text = [heading, '', ...paragraphs, ...(action ? ['', `${action.label}: ${safeLink(action.url)}`] : []), '', `— ${brand.name}`].join('\n');
  return { subject, text, html: layout(heading, paragraphs, action) };
}

export function renderEmail(template: EmailTemplate, p: Record<string, string>): RenderedEmail {
  const name = p.name ?? 'there';
  switch (template) {
    case 'college-signup-code':
      // The code is in the body only, never the subject line: subjects show up
      // in notification previews and in logs.
      return email(`Your ${brand.name} verification code`, 'Your verification code', [
        `Your verification code is ${p.code ?? ''}.`,
        `This code expires in ${p.minutes ?? '10'} minutes. Use it only to verify your college email for ${brand.name}.`,
        'If you did not request this, you can ignore this email.',
      ]);
    case 'college-signup-existing':
      return email(
        `You already have a ${brand.name} account`,
        'You already have an account',
        ['Someone tried to sign up with this email address, which already has an account. If that was you, just log in.', 'Forgotten your password? You can reset it from the log-in page.'],
        { label: 'Log in', url: p.link ?? '' },
      );
    case 'verify-email':
      return email(`Your ${brand.name} verification code`, 'Verify your email address', [
        `Your ${brand.name} verification code is ${p.code ?? ''}.`,
        `It is valid for 15 minutes and can be used once. Never share this code with anyone — our team will never ask for it.`,
        'If you did not request this, you can ignore this email.',
      ]);
    case 'reset-password':
      return email(
        `Reset your ${brand.name} password`,
        'Reset your password',
        [`Hi ${name}, we received a request to reset your password.`, 'This link is valid for 1 hour and can be used once. If you did not ask for it, you can ignore this email — your password stays the same.'],
        { label: 'Choose a new password', url: p.link ?? '' },
      );
    case 'recovery-code':
      return email(`Your ${brand.name} recovery code`, 'Account recovery', [
        `Your recovery code is ${p.code ?? ''}.`,
        'It is valid for 15 minutes. Never share this code with anyone — our team will never ask for it.',
      ]);
    case 'new-login':
      return email(`New sign-in to your ${brand.name} account`, 'New sign-in detected', [
        `Your account was signed in to from a device we have not seen before (${p.device ?? 'unknown device'}) at ${p.time ?? ''} UTC.`,
        'If this was you, no action is needed. If not, change your password now and review your devices in Settings → Security.',
      ]);
    case 'password-changed':
      return email(`Your ${brand.name} password was changed`, 'Password changed', [
        `Your password was changed at ${p.time ?? ''} UTC and all other sessions were signed out.`,
        'If you did not do this, use account recovery straight away.',
      ]);
    case 'account-deletion-scheduled':
      return email(`Your ${brand.name} account is scheduled for deletion`, 'Account deletion scheduled', [
        `Your account and its data will be permanently erased on ${p.date ?? ''}.`,
        'Changed your mind? Sign in before then and cancel the deletion in Settings.',
      ]);
    case 'data-export-ready':
      return email(`Your ${brand.name} data export is ready`, 'Your data export is ready', [
        'The archive of your data is ready to download from Settings → Privacy.',
        'The download link expires in 7 days.',
      ]);
    case 'verification-result':
      return email(`Your ${brand.name} verification`, 'Identity verification update', [
        p.status === 'verified'
          ? 'Your identity is verified. The Verified Identity badge now appears on your profile.'
          : 'We could not complete your identity verification. You can try again from Settings → Verification.',
      ]);
    case 'moderation-notice':
      return email(`A notice about your ${brand.name} account`, 'Account notice', [p.message ?? 'There is an update about your account.']);
  }
}

export function renderSms(template: SmsTemplate, p: Record<string, string>): string {
  switch (template) {
    case 'phone-otp':
      return `${p.code ?? ''} is your ${brand.name} verification code. It expires in 10 minutes. Do not share it with anyone.`;
    case 'recovery-code':
      return `${p.code ?? ''} is your ${brand.name} account recovery code. It expires in 15 minutes. Do not share it with anyone.`;
  }
}
