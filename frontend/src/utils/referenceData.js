import api from './api';

// Campuses and campaigns are read on nearly every page (Leads, Campaigns,
// Analytics, Walkthroughs, the shared CampusField) but change rarely. Without
// this, each page independently re-fetches them on mount, paying a full
// round trip to the API for the same data every time the user navigates.
// Cached in-memory for the life of the tab; cleared on a full page reload.
let campusesPromise = null;
let campaignsPromise = null;

export function getCampuses() {
  if (!campusesPromise) campusesPromise = api.get('/admin/campuses').then(r => r.data);
  return campusesPromise;
}

export function getCampaigns() {
  if (!campaignsPromise) campaignsPromise = api.get('/marketing/campaigns').then(r => r.data);
  return campaignsPromise;
}

// Call after creating/editing a campaign so the next read reflects it.
export function invalidateCampaigns() {
  campaignsPromise = null;
}
