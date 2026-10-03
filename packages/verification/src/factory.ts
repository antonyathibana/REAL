import { DisabledVerificationProvider } from './disabled-provider';
import { HostedGatewayVerificationProvider } from './http-providers';
import { DevelopmentVerificationProvider } from './mock-provider';
import type { KeyValueStore, VerificationProvider } from './provider';

/**
 *   none        Identity verification is off. The product says so.
 *   mock        DEVELOPMENT ONLY. A fake hosted flow; refuses to start in production.
 *   sandbox     The gateway adapter against a provider's test environment.
 *   production  The gateway adapter against a provider's live environment.
 */
export type VerificationProviderName = 'none' | 'mock' | 'sandbox' | 'production';

export interface VerificationProviderConfig {
  provider: VerificationProviderName;
  nodeEnv: string;
  appUrl: string;
  baseUrl?: string;
  apiKey?: string;
  webhookSecret?: string;
}

/**
 * The single place a concrete provider is chosen. Everything else depends on
 * the VerificationProvider interface, so replacing the provider is a change
 * to this function and one adapter file.
 */
export function createVerificationProvider(config: VerificationProviderConfig, store: KeyValueStore): VerificationProvider {
  const gateway = { baseUrl: config.baseUrl, apiKey: config.apiKey, webhookSecret: config.webhookSecret };
  switch (config.provider) {
    case 'none':
      return new DisabledVerificationProvider(config.nodeEnv === 'production' ? 'production' : 'development');
    case 'mock':
      return new DevelopmentVerificationProvider({ store, appUrl: config.appUrl, nodeEnv: config.nodeEnv });
    case 'sandbox':
      return new HostedGatewayVerificationProvider('sandbox', 'sandbox', gateway);
    case 'production':
      return new HostedGatewayVerificationProvider('production', 'production', gateway);
  }
}
