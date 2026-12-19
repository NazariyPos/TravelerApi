import { sleep } from 'k6';
import { Counter } from 'k6/metrics';
import {
  attemptSharedPlanUpdate,
  addLocation,
  createTravelPlan,
  deleteLocation,
  deleteTravelPlan,
  getTravelPlan,
} from './api-client.js';
import {
  generateLocation,
  generateTravelPlan,
  generateTravelPlanUpdate,
} from './data-generator.js';

export const sharedPlanUpdateAttempts = new Counter('shared_plan_update_attempts');
export const sharedPlanUpdateSuccesses = new Counter('shared_plan_update_successes');
export const sharedPlanConflicts = new Counter('shared_plan_conflicts');
export const sharedPlanLocationWriteAttempts = new Counter('shared_plan_location_write_attempts');

export function createSharedPlanPool(title, count = 20) {
  const planIds = [];

  for (let index = 0; index < count; index++) {
    const planData = generateTravelPlan();
    planData.title = `${title} ${index + 1}`;
    planData.is_public = true;

    const plan = createTravelPlan(planData);
    if (!plan) {
      cleanupSharedPlanPool(planIds);
      throw new Error(`Could not create shared test plan ${index + 1} of ${count}`);
    }

    planIds.push(plan.id);
  }

  return { sharedPlanIds: planIds };
}

export function selectSharedPlanId(planIds) {
  if (!planIds || planIds.length === 0) {
    return null;
  }

  const popularPlanCount = Math.max(1, Math.ceil(planIds.length * 0.2));
  const selectPopularPlan = Math.random() < 0.8;
  const index = selectPopularPlan
    ? Math.floor(Math.random() * popularPlanCount)
    : popularPlanCount + Math.floor(
      Math.random() * (planIds.length - popularPlanCount)
    );

  return planIds[Math.min(index, planIds.length - 1)];
}

export function updateSharedPlan(planId, updateData) {
  sharedPlanUpdateAttempts.add(1);
  const result = attemptSharedPlanUpdate(planId, updateData);

  if (result && result.conflict) {
    sharedPlanConflicts.add(1);
  } else if (result) {
    sharedPlanUpdateSuccesses.add(1);
  }

  return result;
}

export function maybeEditSharedPlan(
  planIds,
  probability = 0.1,
  minThinkTime = 1,
  maxThinkTime = 3
) {
  if (!planIds || planIds.length === 0 || Math.random() >= probability) {
    return false;
  }

  const planId = selectSharedPlanId(planIds);
  const currentPlan = getTravelPlan(planId);
  if (!currentPlan) {
    console.error(`Cannot edit shared plan ${planId}: plan retrieval failed`);
    return false;
  }

  sleep(minThinkTime + Math.random() * (maxThinkTime - minThinkTime));

  const updateData = generateTravelPlanUpdate(currentPlan.version);
  updateData.title = `Community edit VU${__VU}-iteration${__ITER}-${Date.now()}`;
  updateData.description = currentPlan.description;
  updateData.start_date = currentPlan.start_date;
  updateData.end_date = currentPlan.end_date;
  updateData.budget = currentPlan.budget;
  updateData.currency = currentPlan.currency;
  updateData.is_public = currentPlan.is_public;

  return Boolean(updateSharedPlan(planId, updateData));
}

export function maybeAddLocationToSharedPlan(planIds, probability = 0.1) {
  if (!planIds || planIds.length === 0 || Math.random() >= probability) {
    return false;
  }

  const planId = selectSharedPlanId(planIds);
  sharedPlanLocationWriteAttempts.add(1);
  const location = addLocation(planId, generateLocation());
  if (!location) {
    console.error(`Could not add a location to shared plan ${planId}`);
    return false;
  }

  sleep(1 + Math.random() * 2);
  const deleted = deleteLocation(location.id);
  if (!deleted) {
    console.error(`Could not remove temporary location ${location.id} from shared plan ${planId}`);
  }
  return deleted;
}

export function cleanupSharedPlanPool(planIds) {
  if (!planIds) {
    return;
  }

  for (const planId of planIds) {
    if (!deleteTravelPlan(planId)) {
      console.error(`Could not clean up shared test plan ${planId}`);
    }
    sleep(0.1);
  }
}
