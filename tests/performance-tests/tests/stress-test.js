/**
 * ============================================================================
 * STRESS TEST — based on load-test
 * ============================================================================
 *
 * Кожен рівень навантаження — окремий сценарій з тегом phase.
 *
 * Фази: 100 → 200 → 400 → 600 → 800 → 1000 VU + recovery.
 * Кожна фаза: 30s ramp-up + 60s hold + 10s ramp-down (100s per phase).
 *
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

const warmup = 30;
const hold = 60;
const cooldown = 10;

const PHASE_DURATION = warmup + hold + cooldown;

function phaseStages(target) {
  return [
    { duration: `${warmup}s`, target },
    { duration: `${hold}s`, target },
    { duration: `${cooldown}s`, target: 0 },
  ];
}

function phaseScenario(name, startTime, target) {
  return {
    executor: 'ramping-vus',
    exec: 'realisticUserJourney',
    startTime,
    stages: phaseStages(target),
    gracefulRampDown: '30s',
    gracefulStop: '30s',
    tags: { phase: name },
  };
}

function phaseThresholds(phase) {
  const s = (metric, extraTags = '') =>
    `${metric}{phase:${phase}${extraTags ? `,${extraTags}` : ''}}`;

  return {
    [s('checks')]: ['rate>0.90'],
    [s('http_req_failed')]: ['rate<0.02'],
    [s('http_req_duration')]: ['p(99)<2000'],
    [s('http_req_duration', 'type:read')]: ['p(95)<500', 'p(99)<1000'],
    [s('http_req_duration', 'type:write')]: ['p(95)<1000', 'p(99)<2000'],
    [s('shared_plan_update_attempts')]: ['count>0'],
    [s('shared_plan_conflict_409')]: ['count>0'],
  };
}

const RECOVERY_START = '610s';

export const options = {
  teardownTimeout: '10m',


  scenarios: {
    stress_100:  phaseScenario('stress-100-vus',  '0s',   100),
    stress_200:  phaseScenario('stress-200-vus',  `${PHASE_DURATION}s`, 200),
    stress_400:  phaseScenario('stress-400-vus',  `${PHASE_DURATION * 2}s`, 400),
    stress_600:  phaseScenario('stress-600-vus',  `${PHASE_DURATION * 3}s`, 600),
    stress_800:  phaseScenario('stress-800-vus',  `${PHASE_DURATION * 4}s`, 800),
    stress_1000: phaseScenario('stress-1000-vus', `${PHASE_DURATION * 5}s`, 1000),
    recovery: {
      executor: 'constant-vus',
      exec: 'realisticUserJourney',
      startTime: RECOVERY_START,
      vus: 10,
      duration: '60s',
      gracefulStop: '30s',
      tags: { phase: 'recovery-10-vus' },
    },
  },

  thresholds: {
    ...DEFAULT_THRESHOLDS,

    session_completion_rate: ['rate>0.85'],
    actions_per_session: ['avg>1', 'avg<20'],

    // Global conflict thresholds (across all phases)
    shared_plan_conflict_409: ['count>100'],
    shared_plan_conflict_rate: ['rate>0.05'],

    ...phaseThresholds('stress-100-vus'),
    ...phaseThresholds('stress-200-vus'),
    ...phaseThresholds('stress-400-vus'),
    ...phaseThresholds('stress-600-vus'),
    ...phaseThresholds('stress-800-vus'),
    ...phaseThresholds('stress-1000-vus'),
    ...phaseThresholds('recovery-10-vus'),
  },

  userAgent: 'K6-StressTest/3.1-realistic-journey',
};

export function setup() {
  console.log('='.repeat(80));
  console.log('Stress test based on realistic-user-journey');
  console.log('Each phase: 30s ramp-up + 60s hold + 10s ramp-down');
  console.log('Phases: 100 → 200 → 400 → 600 → 800 → 1000 VUs');
  console.log(`Recovery phase (10 VUs, 60s) starts at ${RECOVERY_START}`);
  console.log('discardResponseBodies: true — reduced k6 RAM footprint');
  console.log('Metrics are grouped by the phase tag');
  console.log('='.repeat(80));
  return journeySetup();
}

export function teardown(data) {
  console.log('='.repeat(80));
  console.log('Stress test completed');
  console.log('Compare per-phase shared_plan_conflict_409 / shared_plan_conflict_rate');
  console.log('Recovery is successful only if recovery-10-vus returns to normal');
  console.log('='.repeat(80));
  return journeyTeardown(data);
}