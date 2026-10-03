import { getEnv } from '@app/config';
import { S3ObjectStorage, type StorageConfig } from './storage';

export * from './storage';
export * from './keys';
export * from './media-view';

export function storageConfigFromEnv(): StorageConfig {
  const env = getEnv();
  return {
    endpoint: env.STORAGE_ENDPOINT,
    region: env.STORAGE_REGION,
    accessKey: env.STORAGE_ACCESS_KEY,
    secretKey: env.STORAGE_SECRET_KEY,
    forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
    buckets: env.buckets,
    cdnUrl: env.CDN_URL,
  };
}

let instance: S3ObjectStorage | undefined;

/** Process-wide storage client built from the environment. */
export function getStorage(): S3ObjectStorage {
  instance ??= new S3ObjectStorage(storageConfigFromEnv());
  return instance;
}
