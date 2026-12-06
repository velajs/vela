// @velajs/vela/throttler — rate limiting for routes.
import '../metadata';

export { ThrottlerModule } from './throttler.module';
export { ThrottlerGuard } from './throttler.guard';
export { ThrottlerStorage } from './throttler.storage';
export { FailureCounter } from './failure-counter';
export type { FailureCounterOptions, FailureState } from './failure-counter';
export type { ThrottlerStorageOptions } from './throttler.storage';
export { Throttle, SkipThrottle } from './throttler.decorators';
export {
  RATE_LIMIT,
  THROTTLER_OPTIONS,
  THROTTLER_STORAGE,
  THROTTLE_METADATA,
  SKIP_THROTTLE_METADATA,
} from './throttler.tokens';
export type {
  ThrottlerModuleOptions,
  ThrottlerOptions,
  ThrottleConfig,
  ThrottlerStore,
  ThrottlerStorageRecord,
  RateLimitInfo,
} from './throttler.types';
