/**
 * ============================================================================
 * LOAD TEST
 * ============================================================================
 *
 * Session mix is configurable; defaults are an initial assumption:
 * browse 25%, create 20%, edit 25%, add locations 15%, shared edit 10%,
 * delete 5%. Override shared edit weight via SHARED_EDIT_WEIGHT env var.
 *
 * Added "hot_shared_plans" scenario to concentrate contention on 2 plans.
 * Added conflict metrics and retry-on-409 for shared updates.
 *
 * This file is also used as the base for stress, spike and endurance tests.
 * ============================================================================
 */

import { sleep } from 'k6';
import { Rate, Counter, Trend } from 'k6/metrics';
import { DEFAULT_THRESHOLDS } from '../config/endpoints.js';
import {
  addLocation,
  createTravelPlan,
  deleteTravelPlan,
  getTravelPlan,
  listTravelPlans,
  thinkTime,
  updateTravelPlan,
} from '../utils/api-client.js';
import {
  generateLocationWithDates,
  generateTravelPlan,
} from '../utils/data-generator.js';
import {
  cleanupSharedPlanPool,
  createSharedPlanPool,
  selectSharedPlanId,
  updateSharedPlan,
} from '../utils/shared-plan-contention.js';

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------
const sessionCompleted = new Rate('session_completion_rate');
const sessionInterrupted = new Rate('session_interruption_rate');
const sessionDuration = new Trend('session_duration_seconds');
const actionsPerSession = new Trend('actions_per_session');
const sessionTypeDistribution = new Counter('session_type_distribution');
const journeyReadActions = new Counter('journey_read_actions');
const journeyWriteActions = new Counter('journey_write_actions');
const retryAttempts = new Counter('journey_retry_attempts');
const retrySuccessRate = new Rate('journey_retry_success_rate');
const sharedLocationAdds = new Counter('shared_plan_location_additions');

// Conflict-specific metrics
const sharedPlanConflict409 = new Counter('shared_plan_conflict_409');
const sharedPlanConflictRate = new Rate('shared_plan_conflict_rate');
const conflictRetryAttempts = new Counter('shared_plan_conflict_retry_attempts');
const conflictRetrySuccess = new Rate('shared_plan_conflict_retry_success_rate');

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const READ_RETRY_LIMIT = 1;
const SESSION_INTERRUPT_PROBABILITY = 0.03;

const SHARED_EDIT_WEIGHT = clamp(
  parseFloat(__ENV.SHARED_EDIT_WEIGHT || '0.10'),
  0.05,
  0.50,
);
const CREATE_PUBLIC_PROBABILITY = clamp(
  parseFloat(__ENV.CREATE_PUBLIC_PROBABILITY || '0.70'),
  0.0,
  1.0,
);
const HOT_PLAN_RATE = Math.max(0, parseFloat(__ENV.HOT_PLAN_RATE || '5'));
const HOT_PLAN_DURATION = __ENV.HOT_PLAN_DURATION || '10m';
const HOT_PLAN_VUS = Math.max(1, parseInt(__ENV.HOT_PLAN_VUS || '30', 10));
const HOT_PLAN_START = __ENV.HOT_PLAN_START || '1m';

// Each VU keeps its own last visited plan between iterations.
let lastVisitedPlanId = null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function clamp(value, min, max) {
  if (Number.isNaN(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function randomIntBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function isConflictResponse(resp) {
  if (!resp || typeof resp !== 'object') return false;
  if (resp.conflict === true) return true;
  if (resp.status === 409) return true;
  if (resp.statusCode === 409) return true;
  return false;
}

/**
 * Build the session mix with bounds that sum to exactly 1.0.
 * Changing SHARED_EDIT_WEIGHT proportionally rescales the rest.
 */
function buildSessionTypes() {
  const otherBase = {
    browse: 0.25,
    create: 0.20,
    edit: 0.25,
    add_location: 0.15,
    delete: 0.05,
  };
  const otherSum = 0.90;
  const scale = (1 - SHARED_EDIT_WEIGHT) / otherSum;

  const weights = {
    browse: otherBase.browse * scale,
    create: otherBase.create * scale,
    edit: otherBase.edit * scale,
    add_location: otherBase.add_location * scale,
    shared_edit: SHARED_EDIT_WEIGHT,
    delete: otherBase.delete * scale,
  };

  const order = ['browse', 'create', 'edit', 'add_location', 'shared_edit', 'delete'];
  let acc = 0;
  const result = order.map((name) => {
    acc += weights[name];
    return { name, upperBound: acc };
  });
  result[result.length - 1].upperBound = 1.0;
  return result;
}

const SESSION_TYPES = buildSessionTypes();

// ---------------------------------------------------------------------------
// k6 options (only used when this file is the entry script)
// ---------------------------------------------------------------------------
export const options = {
  teardownTimeout: '10m',
  scenarios: {
    realistic_users: {
      executor: 'ramping-arrival-rate',
      startRate: 5,
      timeUnit: '1s',
      preAllocatedVUs: 300,
      maxVUs: 400,
      stages: [
        { duration: '3m', target: 10 },
        { duration: '7m', target: 20 },
        { duration: '5m', target: 15 },
        { duration: '3m', target: 5 },
      ],
      exec: 'realisticUserJourney',
    },
    hot_shared_plans: {
      executor: 'constant-arrival-rate',
      rate: HOT_PLAN_RATE,
      timeUnit: '1s',
      duration: HOT_PLAN_DURATION,
      preAllocatedVUs: HOT_PLAN_VUS,
      maxVUs: HOT_PLAN_VUS * 2,
      startTime: HOT_PLAN_START,
      exec: 'hotSharedEditJourney',
    },
  },

  thresholds: {
    ...DEFAULT_THRESHOLDS,
    http_req_duration: ['p(95)<800', 'p(99)<1500'],
    session_completion_rate: ['rate>0.90'],
    actions_per_session: ['avg>1', 'avg<20'],
    checks: ['rate>0.93'],
    shared_plan_update_attempts: ['count>200'],
    shared_plan_conflict_409: ['count>50'],
    shared_plan_conflict_rate: ['rate>0.05'],
    shared_plan_conflict_retry_success_rate: ['rate>0.70'],
  },

  userAgent: 'K6-RealisticUser-LoadTest/2.1',
};

// ---------------------------------------------------------------------------
// Main journeys
// ---------------------------------------------------------------------------
export function realisticUserJourney(data) {
  const start = Date.now();
  const sessionType = chooseSessionType();
  const shouldInterrupt = Math.random() < SESSION_INTERRUPT_PROBABILITY;
  sessionTypeDistribution.add(1, { type: sessionType });

  let result;
  switch (sessionType) {
    case 'browse':
      result = browseSession(data, shouldInterrupt);
      break;
    case 'create':
      result = createSession(data, shouldInterrupt);
      break;
    case 'edit':
      result = editSession(data, shouldInterrupt);
      break;
    case 'add_location':
      result = addLocationSession(data, shouldInterrupt);
      break;
    case 'shared_edit':
      result = sharedEditSession(data, shouldInterrupt);
      break;
    case 'delete':
      result = deleteSession(data, shouldInterrupt);
      break;
    default:
      throw new Error(`Unknown journey session type: ${sessionType}`);
  }

  sessionCompleted.add(result.completed ? 1 : 0);
  sessionInterrupted.add(result.interrupted ? 1 : 0);
  actionsPerSession.add(result.actions);
  sessionDuration.add((Date.now() - start) / 1000);
}

export function hotSharedEditJourney(data) {
  const start = Date.now();
  sessionTypeDistribution.add(1, { type: 'hot_shared_edit' });

  const result = hotSharedEditSession(data);

  sessionCompleted.add(result.completed ? 1 : 0);
  sessionInterrupted.add(result.interrupted ? 1 : 0);
  actionsPerSession.add(result.actions);
  sessionDuration.add((Date.now() - start) / 1000);
}

function chooseSessionType() {
  const value = Math.random();
  return SESSION_TYPES.find((type) => value < type.upperBound).name;
}

// ---------------------------------------------------------------------------
// Shared session helpers
// ---------------------------------------------------------------------------
function beginSession(data, shouldInterrupt) {
  if (!data || !Array.isArray(data.sharedPlanIds) || !data.runPrefix) {
    throw new Error('Journey setup data is missing sharedPlanIds or runPrefix');
  }

  const plans = readPlanList(data);
  if (!plans) {
    return { plans: [], actions: 1, completed: false, interrupted: false };
  }

  thinkTime(1, 3);
  if (shouldInterrupt) {
    return { plans, actions: 1, completed: false, interrupted: true };
  }

  return { plans, actions: 1, completed: true, interrupted: false };
}

function readPlanList(data) {
  journeyReadActions.add(1);
  let plans = listTravelPlans();

  if (!plans) {
    for (let attempt = 0; attempt < READ_RETRY_LIMIT; attempt++) {
      retryAttempts.add(1);
      plans = listTravelPlans();
      retrySuccessRate.add(plans ? 1 : 0);
      if (plans) break;
    }
  }

  if (!plans) return null;

  return getAvailablePlans(plans, data);
}

function getAvailablePlans(plans, data) {
  const fixtureIds = new Set(data.sharedPlanIds);
  const vuPlanPrefix = `${data.runPrefix} user plan VU${__VU}-`;

  return plans.filter((plan) => {
    if (!plan || typeof plan !== 'object' || typeof plan.id !== 'string') {
      return false;
    }

    return fixtureIds.has(plan.id)
      || (typeof plan.title === 'string' && plan.title.startsWith(vuPlanPrefix));
  });
}

function readPlan(planId) {
  if (typeof planId !== 'string' || planId.length === 0) {
    return null;
  }

  journeyReadActions.add(1);
  let plan = getTravelPlan(planId);

  if (!plan) {
    for (let attempt = 0; attempt < READ_RETRY_LIMIT; attempt++) {
      retryAttempts.add(1);
      plan = getTravelPlan(planId);
      retrySuccessRate.add(plan ? 1 : 0);
      if (plan) break;
    }
  }

  return plan;
}

function choosePlan(plans, sharedPlanIds, allowRevisit = true) {
  if (!Array.isArray(plans) || plans.length === 0) {
    return null;
  }

  if (!Array.isArray(sharedPlanIds)) {
    sharedPlanIds = [];
  }

  if (allowRevisit && lastVisitedPlanId && Math.random() < 0.25) {
    const previous = plans.find((plan) => plan && plan.id === lastVisitedPlanId);
    if (previous) return previous;
  }

  const availableSharedIds = sharedPlanIds.filter((id) =>
    plans.some((plan) => plan && plan.id === id)
  );
  if (availableSharedIds.length > 0 && Math.random() < 0.8) {
    const selectedId = selectSharedPlanId(availableSharedIds);
    return plans.find((plan) => plan && plan.id === selectedId) || null;
  }

  const validPlans = plans.filter((plan) => plan && typeof plan.id === 'string');
  return validPlans.length > 0
    ? validPlans[Math.floor(Math.random() * validPlans.length)]
    : null;
}

function performSharedUpdate(plan, session) {
  const updateData = {
    title: plan.title,
    description: plan.description || '',
    start_date: plan.start_date,
    end_date: plan.end_date,
    budget: Math.round(((Number(plan.budget) || 500) + randomIntBetween(5, 25)) * 100) / 100,
    currency: plan.currency,
    is_public: plan.is_public,
    version: plan.version,
  };

  journeyWriteActions.add(1);
  const update = updateSharedPlan(plan.id, updateData);
  session.actions++;

  const isConflict = isConflictResponse(update);
  if (isConflict) {
    sharedPlanConflict409.add(1);
    sharedPlanConflictRate.add(1);
  } else {
    sharedPlanConflictRate.add(0);
  }

  return { update, isConflict };
}

function retrySharedUpdateOnce(plan, session) {
  conflictRetryAttempts.add(1);
  thinkTime(1, 3);

  const freshPlan = readPlan(plan.id);
  session.actions++;
  if (!freshPlan) {
    conflictRetrySuccess.add(0);
    return { success: false, updated: null };
  }

  const retryData = {
    title: freshPlan.title,
    description: freshPlan.description || '',
    start_date: freshPlan.start_date,
    end_date: freshPlan.end_date,
    budget: Math.round(((Number(freshPlan.budget) || 500) + randomIntBetween(5, 25)) * 100) / 100,
    currency: freshPlan.currency,
    is_public: freshPlan.is_public,
    version: freshPlan.version,
  };

  journeyWriteActions.add(1);
  const retry = updateSharedPlan(freshPlan.id, retryData);
  session.actions++;

  const retryConflict = isConflictResponse(retry);
  const succeeded = Boolean(retry) && !retryConflict;
  conflictRetrySuccess.add(succeeded ? 1 : 0);

  return { success: succeeded, updated: retry };
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------
function browseSession(data, shouldInterrupt) {
  const session = beginSession(data, shouldInterrupt);
  if (!session.completed) return session;

  if (session.plans.length === 0) {
    session.completed = true;
    return session;
  }

  const count = Math.min(randomIntBetween(1, 3), session.plans.length);
  for (let index = 0; index < count; index++) {
    const candidate = choosePlan(session.plans, data.sharedPlanIds);
    if (!candidate) break;

    const plan = readPlan(candidate.id);
    session.actions++;
    if (plan) {
      lastVisitedPlanId = plan.id;
      thinkTime(2, 6);
    } else {
      session.completed = false;
    }
  }

  return session;
}

function createSession(data, shouldInterrupt) {
  const session = beginSession(data, shouldInterrupt);
  if (!session.completed) return session;

  thinkTime(2, 5);
  const planData = generateTravelPlan();
  planData.title = `${data.runPrefix} user plan VU${__VU}-${__ITER}`;
  planData.is_public = Math.random() < CREATE_PUBLIC_PROBABILITY;

  journeyWriteActions.add(1);
  const plan = createTravelPlan(planData);
  session.actions++;
  if (!plan) {
    session.completed = false;
    return session;
  }

  lastVisitedPlanId = plan.id;
  thinkTime(2, 5);

  if (Math.random() < 0.6) {
    journeyWriteActions.add(1);
    const location = addLocation(plan.id, generateLocationWithDates(30));
    session.actions++;
    if (!location) {
      session.completed = false;
      return session;
    }
    thinkTime(1, 3);
  }

  session.completed = true;
  return session;
}

function editSession(data, shouldInterrupt) {
  const session = beginSession(data, shouldInterrupt);
  if (!session.completed) return session;

  if (session.plans.length === 0) {
    session.completed = true;
    return session;
  }

  const ownedPlans = getVuPlans(session.plans, data.runPrefix);
  const selected = ownedPlans.length > 0 && Math.random() < 0.8
    ? choosePlan(ownedPlans, [], true)
    : choosePlan(getAvailablePlans(session.plans, data), data.sharedPlanIds);
  if (!selected) {
    session.completed = true;
    return session;
  }
  const plan = readPlan(selected.id);
  session.actions++;
  if (!plan) {
    session.completed = false;
    return session;
  }
  lastVisitedPlanId = plan.id;

  thinkTime(2, 6);

  const isShared = data.sharedPlanIds.includes(plan.id);

  if (isShared) {
    const { update, isConflict } = performSharedUpdate(plan, session);
    if (isConflict) {
      session.completed = true;
      const retry = retrySharedUpdateOnce(plan, session);
      if (retry.success) {
        const refreshed = readPlan(plan.id);
        session.actions++;
        session.completed = Boolean(refreshed);
      }
      return session;
    }
    session.completed = Boolean(update);
  } else {
    const updateData = {
      title: plan.title,
      description: plan.description || '',
      start_date: plan.start_date,
      end_date: plan.end_date,
      budget: Math.round(((Number(plan.budget) || 500) + randomIntBetween(5, 50)) * 100) / 100,
      currency: plan.currency,
      is_public: plan.is_public,
      version: plan.version,
    };
    journeyWriteActions.add(1);
    const update = updateTravelPlan(plan.id, updateData);
    session.actions++;
    session.completed = Boolean(update);
    if (isConflictResponse(update)) session.completed = true;
  }

  if (session.completed) {
    thinkTime(1, 3);
    const refreshedPlan = readPlan(plan.id);
    session.actions++;
    session.completed = Boolean(refreshedPlan);
  }
  return session;
}

function addLocationSession(data, shouldInterrupt) {
  const session = beginSession(data, shouldInterrupt);
  if (!session.completed) return session;

  if (session.plans.length === 0) {
    session.completed = true;
    return session;
  }

  const ownedPlans = getVuPlans(session.plans, data.runPrefix);
  const selected = ownedPlans.length > 0 && Math.random() < 0.8
    ? choosePlan(ownedPlans, [], true)
    : choosePlan(getAvailablePlans(session.plans, data), data.sharedPlanIds);
  if (!selected) {
    session.completed = true;
    return session;
  }
  const plan = readPlan(selected.id);
  session.actions++;
  if (!plan) {
    session.completed = false;
    return session;
  }

  lastVisitedPlanId = plan.id;
  thinkTime(2, 5);
  journeyWriteActions.add(1);
  const location = addLocation(plan.id, generateLocationWithDates(30));
  session.actions++;
  session.completed = Boolean(location);
  if (location && data.sharedPlanIds.includes(plan.id)) sharedLocationAdds.add(1);
  return session;
}

function sharedEditSession(data, shouldInterrupt) {
  const session = beginSession(data, shouldInterrupt);
  if (!session.completed) return session;

  const planId = selectSharedPlanId(data.sharedPlanIds);
  if (!planId) {
    session.completed = false;
    return session;
  }
  const plan = readPlan(planId);
  session.actions++;
  if (!plan) {
    session.completed = false;
    return session;
  }

  lastVisitedPlanId = plan.id;
  thinkTime(3, 8);

  const { update, isConflict } = performSharedUpdate(plan, session);

  if (isConflict) {
    session.completed = true;
    const retry = retrySharedUpdateOnce(plan, session);
    if (retry.success) {
      thinkTime(1, 3);
      const refreshed = readPlan(plan.id);
      session.actions++;
      session.completed = Boolean(refreshed);
    }
    return session;
  }

  session.completed = Boolean(update);
  if (session.completed) {
    thinkTime(1, 3);
    const refreshedPlan = readPlan(plan.id);
    session.actions++;
    session.completed = Boolean(refreshedPlan);
  }
  return session;
}

function hotSharedEditSession(data) {
  if (!data || !Array.isArray(data.hotSharedPlanIds) || data.hotSharedPlanIds.length === 0) {
    return { actions: 0, completed: false, interrupted: false };
  }

  const planId = selectSharedPlanId(data.hotSharedPlanIds);
  if (!planId) {
    return { actions: 1, completed: false, interrupted: false };
  }

  const plan = readPlan(planId);
  if (!plan) {
    return { actions: 1, completed: false, interrupted: false };
  }

  const session = { actions: 1, completed: false, interrupted: false };
  lastVisitedPlanId = plan.id;
  thinkTime(1, 4);

  const { update, isConflict } = performSharedUpdate(plan, session);

  if (isConflict) {
    retrySharedUpdateOnce(plan, session);
    session.completed = true;
    return session;
  }

  session.completed = Boolean(update);
  return session;
}

function deleteSession(data, shouldInterrupt) {
  const session = beginSession(data, shouldInterrupt);
  if (!session.completed) return session;

  const ownedPlans = getVuPlans(session.plans, data.runPrefix);
  let plan;

  if (ownedPlans.length > 0) {
    const selected = choosePlan(ownedPlans, [], true);
    if (!selected) {
      session.completed = true;
      return session;
    }
    plan = readPlan(selected.id);
    session.actions++;
  } else {
    thinkTime(2, 5);
    const planData = generateTravelPlan();
    planData.title = `${data.runPrefix} user plan VU${__VU}-${__ITER}`;
    planData.is_public = Math.random() < CREATE_PUBLIC_PROBABILITY;

    journeyWriteActions.add(1);
    plan = createTravelPlan(planData);
    session.actions++;
    if (plan) {
      lastVisitedPlanId = plan.id;
      thinkTime(2, 5);
      readPlan(plan.id);
      session.actions++;
    }
  }

  if (!plan) {
    session.completed = false;
    return session;
  }

  lastVisitedPlanId = plan.id;
  thinkTime(3, 8);

  if (Math.random() < 0.2) {
    session.completed = true;
    return session;
  }

  journeyWriteActions.add(1);
  const deleted = deleteTravelPlan(plan.id);
  session.actions++;
  session.completed = deleted;
  if (deleted) lastVisitedPlanId = null;
  return session;
}

function getVuPlans(plans, runPrefix) {
  const vuPlanPrefix = `${runPrefix} user plan VU${__VU}-`;
  return plans.filter((plan) =>
    plan && typeof plan.title === 'string' && plan.title.startsWith(vuPlanPrefix)
  );
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------
export function setup() {
  const runPrefix = `RJ-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const pool = createSharedPlanPool(`${runPrefix} community`, 20);

  const hotSharedPlanIds = Array.isArray(pool.sharedPlanIds)
    ? pool.sharedPlanIds.slice(0, Math.min(2, pool.sharedPlanIds.length))
    : [];

  console.log('Journey session mix is an initial assumption; replace with production telemetry when available.');
  console.log(`Session mix: shared_edit weight=${SHARED_EDIT_WEIGHT}, create public probability=${CREATE_PUBLIC_PROBABILITY}`);
  console.log(`Hot plans: ${hotSharedPlanIds.length} of ${pool.sharedPlanIds.length} shared plans, rate=${HOT_PLAN_RATE}/s`);
  console.log('Session arrival profile: 5/s start, ramping to 20/s, then ramping down.');

  return { ...pool, runPrefix, hotSharedPlanIds };
}

export function teardown(data) {
  cleanupSharedPlanPool(data && data.sharedPlanIds);

  if (!data || !data.runPrefix) return;

  const remainingPlans = listTravelPlans();
  if (!remainingPlans) {
    throw new Error(`Could not list plans for cleanup of run ${data.runPrefix}`);
  }

  let cleanupFailures = 0;
  for (const plan of remainingPlans) {
    if (
      plan
      && typeof plan.title === 'string'
      && typeof plan.id === 'string'
      && plan.title.startsWith(data.runPrefix)
      && !deleteTravelPlan(plan.id)
    ) {
      cleanupFailures++;
    }
    sleep(0.1);
  }

  if (cleanupFailures > 0) {
    throw new Error(`Failed to clean up ${cleanupFailures} plans for run ${data.runPrefix}`);
  }
}