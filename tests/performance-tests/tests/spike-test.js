/**
 * ============================================================================
 * SPIKE TEST — based on realistic-user-journey
 * ============================================================================
 *
 * Перевіряє реакцію API на різке збільшення навантаження:
 * 1. Нормальний рівень: 100 VU протягом 2 хвилин.
 * 2. Сплеск: швидке збільшення до 2000 VU протягом 2 хвилин.
 * 3. Відновлення (ramp-down): швидке зниження до 0 VU протягом 1 хвилини.
 * 4. Recovery: 10 VU протягом 2 хвилин для спостереження за поверненням
 *    latency до baseline після сплеску (аналогічно стрес-тесту).
 *
 * ============================================================================
 */

import { DEFAULT_THRESHOLDS } from '../config/endpoints.js';
import {
  realisticUserJourney,
  setup as journeySetup,
  teardown as journeyTeardown,
} from './load-test.js';

export { realisticUserJourney };

export const options = {
  teardownTimeout: '10m',

  scenarios: {
    spike: {
      executor: 'ramping-vus',
      exec: 'realisticUserJourney',
      stages: [
        { duration: '2m', target: 100 },
        { duration: '2m', target: 2000 },
        { duration: '1m', target: 0 },
      ],
      gracefulRampDown: '30s',
      gracefulStop: '30s',
    },
    recovery: {
      executor: 'constant-vus',
      exec: 'realisticUserJourney',
      startTime: '6m',
      vus: 10,
      duration: '2m',
      gracefulStop: '30s',
      tags: { phase: 'recovery-10-vus' },
    },
  },

  thresholds: {
    ...DEFAULT_THRESHOLDS,

    api_errors: ['rate<0.02'],
    checks: ['rate>0.95'],
    session_completion_rate: ['rate>0.85'],
    actions_per_session: ['avg>1', 'avg<20'],

    shared_plan_update_attempts: ['count>50'],
    shared_plan_conflict_409: ['count>50'],
    shared_plan_conflict_rate: ['rate>0.05'],
    shared_plan_conflict_retry_success_rate: ['rate>0.70'],

    'http_req_duration{type:read}': ['p(95)<500', 'p(99)<1000'],
    'http_req_duration{type:write}': ['p(95)<1000', 'p(99)<2000'],

    'http_req_duration{phase:recovery-10-vus,type:read}': [
      'p(95)<500',
      'p(99)<1000',
    ],
    'http_req_duration{phase:recovery-10-vus,type:write}': [
      'p(95)<1000',
      'p(99)<2000',
    ],
    'checks{phase:recovery-10-vus}': ['rate>0.90'],
    'http_req_failed{phase:recovery-10-vus}': ['rate<0.02'],
  },

  noConnectionReuse: false,
  userAgent: 'K6-SpikeTest/2.1-realistic-journey',
};

export function setup() {
  console.log('='.repeat(80));
  console.log('Spike test based on realistic-user-journey');
  console.log('Stages: 100 VUs (2m) → 2000 VUs (2m) → 0 VUs (1m)');
  console.log('Recovery: 10 VUs (2m) starts at 6m — measures latency return to baseline');
  console.log('Analyze request loss, shared_plan_conflict_rate, latency and recovery');
  console.log('='.repeat(80));
  return journeySetup();
}

export function teardown(data) {
  console.log('='.repeat(80));
  console.log('Spike test completed');
  console.log('Compare p95/p99 latency, shared_plan_conflict_rate, session_completion_rate');
  console.log('Recovery is successful when recovery-10-vus latency ≈ baseline load-test');
  console.log('='.repeat(80));
  return journeyTeardown(data);
}