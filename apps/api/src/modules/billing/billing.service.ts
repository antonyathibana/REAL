import type { BillingStatusView } from '@app/types';
import { Errors } from '../../core/errors';

/**
 * Billing abstraction.
 *
 * The platform is architected for monetisation (creator subscriptions,
 * business plans, promoted posts, advertising, premium profile features,
 * marketplace, paid creator content) but none of it is switched on, and
 * there is deliberately no payment processing here: no card handling, no
 * mock "successful" charges.
 *
 * To enable billing, implement `BillingProvider` against a real payment
 * provider (for India: one supporting UPI, cards and e-mandates, with the
 * RBI recurring-payment rules handled by the provider), register it in
 * `createBillingService`, and add the persistence described in
 * docs/architecture.md ("Monetisation").
 */

export type BillingProduct =
  | 'CREATOR_SUBSCRIPTION'
  | 'BUSINESS_PLAN'
  | 'PROMOTED_POST'
  | 'ADVERTISING'
  | 'PREMIUM_PROFILE'
  | 'MARKETPLACE'
  | 'PAID_CONTENT';

export interface CheckoutRequest {
  userId: string;
  product: BillingProduct;
  /** What is being bought, e.g. a creator's subscription tier id. */
  reference: string;
  /** Amount in paise (INR minor units). */
  amountMinor: number;
  currency: 'INR';
  returnUrl: string;
}

export interface CheckoutSession {
  providerSessionId: string;
  /** Provider-hosted payment page. Card / UPI details never touch our servers. */
  redirectUrl: string;
  expiresAt: Date;
}

export type PaymentOutcome =
  | { status: 'PENDING' }
  | { status: 'PAID'; providerPaymentId: string; paidAt: Date }
  | { status: 'FAILED'; reason: string }
  | { status: 'REFUNDED'; refundedAt: Date };

export interface BillingProvider {
  readonly name: string;
  createCheckout(request: CheckoutRequest): Promise<CheckoutSession>;
  /** Authoritative, server-to-server payment status. */
  getPayment(providerSessionId: string): Promise<PaymentOutcome>;
  cancelSubscription(providerSubscriptionId: string): Promise<void>;
  /** Verify a webhook signature and return the session it refers to. */
  verifyWebhook(headers: Record<string, string | undefined>, rawBody: Buffer): Promise<{ providerSessionId: string } | null>;
}

const PLANNED_PRODUCTS: BillingProduct[] = [
  'CREATOR_SUBSCRIPTION',
  'BUSINESS_PLAN',
  'PROMOTED_POST',
  'ADVERTISING',
  'PREMIUM_PROFILE',
  'MARKETPLACE',
  'PAID_CONTENT',
];

export class BillingService {
  constructor(private readonly provider: BillingProvider | null) {}

  get enabled(): boolean {
    return this.provider !== null;
  }

  status(): BillingStatusView {
    return {
      enabled: this.enabled,
      provider: this.provider?.name ?? 'none',
      plannedProducts: PLANNED_PRODUCTS,
      message: this.enabled
        ? 'Billing is enabled.'
        : 'Billing is not enabled. Nothing on this platform can currently be purchased.',
    };
  }

  private requireProvider(): BillingProvider {
    if (!this.provider) throw Errors.featureDisabled('Payments are not available yet.');
    return this.provider;
  }

  createCheckout(request: CheckoutRequest): Promise<CheckoutSession> {
    return this.requireProvider().createCheckout(request);
  }

  getPayment(providerSessionId: string): Promise<PaymentOutcome> {
    return this.requireProvider().getPayment(providerSessionId);
  }
}

/** The single place a payment provider is chosen. `none` = billing disabled. */
export function createBillingService(provider: 'none'): BillingService {
  switch (provider) {
    case 'none':
      return new BillingService(null);
  }
}
