import { UnrecoverableError, type Job } from 'bullmq';
import nodemailer, { type Transporter } from 'nodemailer';
import webpush from 'web-push';
import { brand } from '@app/config';
import { Prisma } from '@app/database';
import { DEV_OUTBOX_KEY, DEV_OUTBOX_MAX, type DevOutboxEntry, type JobData } from '@app/jobs';
import type { WorkerContext } from '../context';
import { renderEmail, renderSms } from '../lib/templates';

// ------------------------------------------------------------------- email --

async function recordInDevOutbox(ctx: WorkerContext, entry: DevOutboxEntry): Promise<void> {
  await ctx.redis.multi().lpush(DEV_OUTBOX_KEY, JSON.stringify(entry)).ltrim(DEV_OUTBOX_KEY, 0, DEV_OUTBOX_MAX - 1).expire(DEV_OUTBOX_KEY, 24 * 3600).exec();
}

let transporter: Transporter | undefined;

/** Real delivery over SMTP. Works with any transactional email provider. */
function smtp(ctx: WorkerContext): Transporter {
  const { env } = ctx;
  transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.EMAIL_PROVIDER_KEY } : undefined,
  });
  return transporter;
}

export async function sendEmail(ctx: WorkerContext, job: Job<JobData<'email', 'send'>>): Promise<void> {
  const { to, template, params } = job.data;
  const message = renderEmail(template, params);

  if (ctx.env.EMAIL_PROVIDER === 'smtp') {
    if (!ctx.env.SMTP_HOST) throw new UnrecoverableError('EMAIL_PROVIDER=smtp but SMTP_HOST is not set');
    await smtp(ctx).sendMail({ from: ctx.env.EMAIL_FROM, to, subject: message.subject, text: message.text, html: message.html });
    ctx.logger.info({ template }, 'email sent');
    return;
  }

  // DEVELOPMENT ONLY console provider: nothing leaves the machine. The
  // message goes to the log and the dev outbox so links and codes can be read.
  if (ctx.env.isProduction) throw new UnrecoverableError('console email provider cannot be used in production');
  await recordInDevOutbox(ctx, {
    channel: 'email',
    to,
    template,
    subject: message.subject,
    body: message.text,
    params,
    sentAt: new Date().toISOString(),
  });
  ctx.logger.info({ to, template, subject: message.subject }, '[DEV ONLY] email not sent — recorded in dev outbox');
}

// --------------------------------------------------------------------- sms --

const SMS_TEMPLATE_ENV = { 'phone-otp': 'SMS_TEMPLATE_PHONE_OTP', 'recovery-code': 'SMS_TEMPLATE_RECOVERY_CODE' } as const;

/**
 * Real SMS delivery through an HTTPS gateway (SMS_PROVIDER=http).
 *
 * One JSON POST per message, authenticated with a bearer key:
 *
 *   POST {SMS_HTTP_URL}
 *   Authorization: Bearer {SMS_PROVIDER_KEY}
 *   { "to": "+9198…", "message": "…", "template": "phone-otp",
 *     "senderId": "{SMS_SENDER_ID}", "templateId": "{SMS_TEMPLATE_…}" }
 *
 * Any 2xx response means "accepted for delivery"; anything else is retried by
 * the queue. Sending SMS in India requires a DLT-registered sender id and
 * approved templates: `senderId` and `templateId` carry those registrations
 * to the gateway, which is either an SMS provider's own HTTP API or a small
 * bridge in front of it (see docs/deployment/README.md).
 */
async function sendSmsOverHttp(ctx: WorkerContext, to: string, template: keyof typeof SMS_TEMPLATE_ENV, message: string): Promise<void> {
  const { env } = ctx;
  if (!env.SMS_HTTP_URL || !env.SMS_PROVIDER_KEY) throw new UnrecoverableError('SMS_PROVIDER=http but SMS_HTTP_URL / SMS_PROVIDER_KEY are not set');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(env.SMS_HTTP_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.SMS_PROVIDER_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, message, template, senderId: env.SMS_SENDER_ID ?? null, templateId: env[SMS_TEMPLATE_ENV[template]] ?? null }),
      signal: controller.signal,
    });
    if (response.status >= 400 && response.status < 500 && response.status !== 429) {
      // The gateway refused the request itself (bad number, bad template): retrying cannot help.
      throw new UnrecoverableError(`SMS gateway rejected the message (HTTP ${response.status})`);
    }
    if (!response.ok) throw new Error(`SMS gateway responded HTTP ${response.status}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function sendSms(ctx: WorkerContext, job: Job<JobData<'sms', 'send'>>): Promise<void> {
  const { to, template, params } = job.data;
  const body = renderSms(template, params);

  switch (ctx.env.SMS_PROVIDER) {
    case 'http':
      await sendSmsOverHttp(ctx, to, template, body);
      // The number is not logged: it is personal data.
      ctx.logger.info({ template }, 'sms sent');
      return;
    case 'console':
      // DEVELOPMENT ONLY: no SMS is sent.
      if (ctx.env.isProduction) throw new UnrecoverableError('console SMS provider cannot be used in production');
      await recordInDevOutbox(ctx, { channel: 'sms', to, template, body, params, sentAt: new Date().toISOString() });
      ctx.logger.info({ to, template }, '[DEV ONLY] SMS not sent — recorded in dev outbox');
      return;
    case 'none':
      // The API does not enqueue SMS when the provider is off; if a job still
      // arrives it fails loudly instead of being silently dropped.
      throw new UnrecoverableError('SMS_PROVIDER=none: no SMS can be delivered');
  }
}

// -------------------------------------------------------------------- push --

const PUSH_TEXT: Record<string, (actor: string) => string> = {
  LIKE: (a) => `${a} liked your post`,
  REACTION: (a) => `${a} reacted to your post`,
  COMMENT: (a) => `${a} commented on your post`,
  REPLY: (a) => `${a} replied to your comment`,
  COMMENT_LIKE: (a) => `${a} liked your comment`,
  FOLLOW: (a) => `${a} started following you`,
  FOLLOW_REQUEST: (a) => `${a} asked to follow you`,
  FOLLOW_ACCEPTED: (a) => `${a} accepted your follow request`,
  MENTION: (a) => `${a} mentioned you`,
  REPOST: (a) => `${a} reposted your post`,
  QUOTE: (a) => `${a} quoted your post`,
  MESSAGE: (a) => `New message from ${a}`,
  STORY_REACTION: (a) => `${a} reacted to your story`,
  VERIFICATION: () => 'Your verification status changed',
  MODERATION: () => 'There is a notice about your account',
  SYSTEM: () => `You have a new notification`,
};

let vapidConfigured = false;

/**
 * Deliver a stored notification as a Web Push message to the recipient's
 * subscribed devices. A no-op until VAPID keys are configured. The push
 * payload is deliberately generic: message text and post content are not
 * included, because push payloads transit third-party push services.
 */
export async function sendPush(ctx: WorkerContext, job: Job<JobData<'notifications', 'push'>>): Promise<void> {
  const { env, prisma } = ctx;
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return;
  if (!vapidConfigured) {
    webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    vapidConfigured = true;
  }

  const notification = await prisma.notification.findUnique({
    where: { id: job.data.notificationId },
    select: {
      type: true,
      readAt: true,
      recipientId: true,
      entityType: true,
      entityId: true,
      actor: { select: { username: true, profile: { select: { displayName: true } } } },
    },
  });
  if (!notification || notification.readAt) return; // already seen in-app

  const devices = await prisma.userDevice.findMany({
    where: { userId: notification.recipientId, pushSubscription: { not: Prisma.DbNull } },
    select: { id: true, pushSubscription: true },
  });
  if (devices.length === 0) return;

  const actor = notification.actor?.profile?.displayName ?? notification.actor?.username ?? 'Someone';
  const url =
    notification.entityType === 'POST' && notification.entityId
      ? `/post/${notification.entityId}`
      : notification.entityType === 'CONVERSATION'
        ? '/messages'
        : '/notifications';
  const payload = JSON.stringify({ title: brand.name, body: (PUSH_TEXT[notification.type] ?? PUSH_TEXT.SYSTEM!)(actor), url });

  for (const device of devices) {
    try {
      await webpush.sendNotification(device.pushSubscription as unknown as webpush.PushSubscription, payload, { TTL: 3600 });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        // The browser unsubscribed; stop sending to this device.
        await prisma.userDevice.update({ where: { id: device.id }, data: { pushSubscription: Prisma.DbNull } });
      } else {
        ctx.logger.warn({ err, deviceId: device.id }, 'web push failed');
      }
    }
  }
}
