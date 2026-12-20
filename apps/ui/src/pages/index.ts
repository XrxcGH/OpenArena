/**
 * The page registry. Each lane adds its page here (one line) and its
 * component in its own file, so lanes do not edit the same component.
 */

import type { ComponentType } from 'react';
import type { FieldsideState } from '@fieldside/domain';
import { OverviewPage } from './Overview.js';
import { SettingsPage } from './Settings.js';
import { EventTeamsPage } from './EventTeams.js';
import { SchedulePage } from './Schedule.js';
import { MatchesPage } from './Matches.js';
import { ResultsPage } from './Results.js';
import { ReportsPage } from './Reports.js';
import { RolesPage } from './Roles.js';

export interface PageProps {
  state: FieldsideState;
}

export interface PageEntry {
  id: string;
  label: string;
  component: ComponentType<PageProps>;
}

export const PAGES: readonly PageEntry[] = [
  { id: 'overview', label: 'Overview', component: OverviewPage },
  { id: 'settings', label: 'Settings', component: SettingsPage },
  { id: 'event', label: 'Event and teams', component: EventTeamsPage },
  { id: 'schedule', label: 'Schedule', component: SchedulePage },
  { id: 'matches', label: 'Matches', component: MatchesPage },
  { id: 'results', label: 'Results and rankings', component: ResultsPage },
  { id: 'reports', label: 'Reports and backup', component: ReportsPage },
  { id: 'roles', label: 'Roles and codes', component: RolesPage },
];
