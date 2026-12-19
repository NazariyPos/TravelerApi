/**
 * ============================================================================
 * ENDURANCE TEST — based on realistic-user-journey
 * ============================================================================
 *
 * Перевіряє стабільність API під тривалим навантаженням протягом 30 хвилин:
 * 1. 5 хвилин — поступовий вихід на 300 VU.
 * 2. 20 хвилин — стабільне навантаження 300 VU.
 * 3. 5 хвилин — поступове зниження до 0 VU.`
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
    endurance: {
      executor: 'ramping-vus',
      exec: 'realisticUserJourney',
      stages: [
        { duration: '5m', target: 300 },
        { duration: '20m', target: 300 },
        { duration: '5m', target: 0 },
      ],
      gracefulRampDown: '30s',
      gracefulStop: '30s',
    },
  },

  thresholds: {
    ...DEFAULT_THRESHOLDS,

    api_errors: ['rate<0.02'],
    checks: ['rate>0.95'],
    session_completion_rate: ['rate>0.90'],
    actions_per_session: ['avg>1', 'avg<20'],

    shared_plan_update_attempts: ['count>500'],
    shared_plan_conflict_409: ['count>500'],
    shared_plan_conflict_rate: ['rate>0.05'],
    shared_plan_conflict_retry_success_rate: ['rate>0.70'],

    'http_req_duration{type:read}': ['p(95)<500', 'p(99)<1000'],
    'http_req_duration{type:write}': ['p(95)<1000', 'p(99)<2000'],
  },

  noConnectionReuse: false,
  userAgent: 'K6-EnduranceTest/2.0-realistic-journey',
};

export function setup() {
  console.log('='.repeat(80));
  console.log('Starting 30-minute endurance test based on realistic-user-journey');
  console.log('Stages: 5m ramp-up → 20m at 300 VUs → 5m ramp-down');
  console.log('Analyze JSON time series for latency, conflict rate and errors over time');
  console.log('='.repeat(80));
  return journeySetup();
}

export function teardown(data) {
  console.log('='.repeat(80));
  console.log('30-minute endurance test completed');
  console.log('Compare early, middle and late steady-state metrics');
  console.log('Look for increasing latency, shared_plan_conflict_rate, or errors');
  console.log('='.repeat(80));
  return journeyTeardown(data);
}