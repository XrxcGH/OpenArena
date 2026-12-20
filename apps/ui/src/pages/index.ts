/**
 * The page registry. Each lane adds its page here (one line) and its
 * component in its own file, so lanes do not edit the same component.
 */

import type { ComponentType } from 'react';
import type { FieldsideState } from '@fieldside/domain';
import { OverviewPage } from './Overview.js';
import { RobotPage } from './Robot.js';
import { SettingsPage } from './Settings.js';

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
  { id: 'robot', label: 'Robot control', component: RobotPage },
  { id: 'settings', label: 'Settings', component: SettingsPage },
];
