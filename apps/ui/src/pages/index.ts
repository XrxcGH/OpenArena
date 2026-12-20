/**
 * The page registry. Each lane adds its page here (one line) and its
 * component in its own file, so lanes do not edit the same component.
 * Pages read setup data with useDesk() from ../desk.js; PageProps stays
 * the shared state only.
 */

import type { ComponentType } from 'react';
import type { OpenArenaState } from '@openarena/domain';
import { AboutPage } from './About.js';
import { DisplaysPage } from './Displays.js';
import { EventPage } from './Event.js';
import { OverviewPage } from './Overview.js';
import { RolesPage } from './Roles.js';
import { SchedulePage } from './Schedule.js';
import { RobotPage } from './Robot.js';
import { SettingsPage } from './Settings.js';
import { MatchesPage } from './Matches.js';
import { ResultsPage } from './Results.js';
import { ReportsPage } from './Reports.js';
import { SourcesPage } from './Sources.js';
import { TeamsPage } from './Teams.js';

export interface PageProps {
  state: OpenArenaState;
}

/** Menu sections, in order (the Groundwork product UI guide's nav). A page with no section goes in the first. */
export const PAGE_SECTIONS = ['Setup', 'Run', 'Reports', 'Help'] as const;
export type PageSection = (typeof PAGE_SECTIONS)[number];

export interface PageEntry {
  id: string;
  label: string;
  component: ComponentType<PageProps>;
  section?: PageSection;
  /** An icon name from shell/icons.tsx; the page id when absent. */
  icon?: string;
}

export const PAGES: readonly PageEntry[] = [
  { id: 'event', label: 'Event', component: EventPage, section: 'Setup' },
  { id: 'teams', label: 'Teams', component: TeamsPage, section: 'Setup' },
  { id: 'schedule', label: 'Schedule', component: SchedulePage, section: 'Setup' },
  { id: 'displays', label: 'Displays', component: DisplaysPage, section: 'Setup' },
  { id: 'roles', label: 'Roles and access', component: RolesPage, section: 'Setup' },
  { id: 'settings', label: 'Settings', component: SettingsPage, section: 'Setup', icon: 'gear' },
  { id: 'overview', label: 'Overview', component: OverviewPage, section: 'Run' },
  { id: 'matches', label: 'Matches', component: MatchesPage, section: 'Run' },
  { id: 'robot', label: 'Robot control', component: RobotPage, section: 'Run' },
  { id: 'sources', label: 'Sources and health', component: SourcesPage, section: 'Run' },
  { id: 'results', label: 'Results and rankings', component: ResultsPage, section: 'Reports' },
  { id: 'reports', label: 'Reports and backup', component: ReportsPage, section: 'Reports' },
  { id: 'about', label: 'About', component: AboutPage, section: 'Help' },
];

/** The page the shell opens on. */
export const HOME_PAGE = 'overview';
