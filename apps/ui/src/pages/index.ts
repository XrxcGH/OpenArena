/**
 * The page registry. Each lane adds its page here (one line) and its
 * component in its own file, so lanes do not edit the same component.
 * Pages read setup data with useDesk() from ../desk.js; PageProps stays
 * the shared state only.
 */

import type { ComponentType } from 'react';
import type { DeskInfo, OpenArenaState } from '@openarena/domain';
import { AboutPage } from './About.js';
import { CrowdPage } from './Crowd.js';
import { DisplaysPage } from './Displays.js';
import { EventPage } from './Event.js';
import { OverviewPage } from './Overview.js';
import { RolesPage } from './Roles.js';
import { SchedulePage } from './Schedule.js';
import { RobotGatedPage } from './RobotGate.js';
import { SettingsPage } from './Settings.js';
import { MatchesPage } from './Matches.js';
import { PlayoffsPage } from './Playoffs.js';
import { ResultsPage } from './Results.js';
import { ReportsPage } from './Reports.js';
import { SourcesPage } from './Sources.js';
import { DayPlanPage } from './DayPlan.js';
import { TeamsPage } from './Teams.js';
import { PitsPage } from './Pits.js';
import { CrewPage } from './Crew.js';
import { JoinPage } from './Join.js';
import { FieldToolsPage } from './FieldTools.js';
import { robotUiShown } from '../lib/program.js';

export interface PageProps {
  state: OpenArenaState;
}

/** Menu sections, in order (the Groundwork product nav). A page with no section goes in the first. */
export const PAGE_SECTIONS = ['Setup', 'Run', 'Reports', 'Help'] as const;
export type PageSection = (typeof PAGE_SECTIONS)[number];

export interface PageEntry {
  id: string;
  label: string;
  component: ComponentType<PageProps>;
  section?: PageSection;
  /** An icon name from shell/icons.tsx; the page id when absent. */
  icon?: string;
  /** False hides the menu item (the page still renders if opened). Absent means always shown. */
  shown?: (desk: DeskInfo, state: OpenArenaState) => boolean;
}

export const PAGES: readonly PageEntry[] = [
  { id: 'event', label: 'Event', component: EventPage, section: 'Setup' },
  { id: 'teams', label: 'Teams', component: TeamsPage, section: 'Setup' },
  { id: 'pits', label: 'Pits', component: PitsPage, section: 'Setup' },
  { id: 'day', label: 'Day plan', component: DayPlanPage, section: 'Setup', icon: 'day', shown: (_d, s) => s.mode.fieldMode !== 'linked' },
  { id: 'schedule', label: 'Schedule', component: SchedulePage, section: 'Setup' },
  { id: 'displays', label: 'Displays', component: DisplaysPage, section: 'Setup' },
  { id: 'crew', label: 'Crew', component: CrewPage, section: 'Setup', icon: 'clipboard', shown: (_d, s) => s.mode.fieldMode === 'allInOne' },
  { id: 'join', label: 'Join codes', component: JoinPage, section: 'Setup', icon: 'qr' },
  { id: 'roles', label: 'Roles and access', component: RolesPage, section: 'Setup' },
  { id: 'settings', label: 'Settings', component: SettingsPage, section: 'Setup', icon: 'gear' },
  { id: 'overview', label: 'Overview', component: OverviewPage, section: 'Run' },
  { id: 'matches', label: 'Matches', component: MatchesPage, section: 'Run' },
  { id: 'crowd', label: 'Crowd', component: CrowdPage, section: 'Run', icon: 'displays' },
  { id: 'playoffs', label: 'Alliances and playoffs', component: PlayoffsPage, section: 'Run', icon: 'playoffs', shown: (_d, s) => s.mode.fieldMode === 'allInOne' },
  { id: 'robot', label: 'Robot control', component: RobotGatedPage, section: 'Run', shown: robotUiShown },
  { id: 'fieldtools', label: 'Field tools', component: FieldToolsPage, section: 'Run', icon: 'settings' },
  { id: 'sources', label: 'Sources and health', component: SourcesPage, section: 'Run' },
  { id: 'results', label: 'Results and rankings', component: ResultsPage, section: 'Reports' },
  { id: 'reports', label: 'Reports and backup', component: ReportsPage, section: 'Reports' },
  { id: 'about', label: 'About', component: AboutPage, section: 'Help' },
];

/** The page the shell opens on. */
export const HOME_PAGE = 'overview';
