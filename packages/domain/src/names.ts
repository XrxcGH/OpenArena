/**
 * Product names and the Groundwork endorsement line. One place, so the
 * desktop app, the operator UI, and the installer all say the same thing.
 * The product name never includes "Groundwork".
 */

export const PRODUCT_NAME = 'OpenArena';
export const PRODUCT_TAGLINE = 'Event production for robotics events.';
export const GROUNDWORK_LINE = 'A GROUNDWORK ROBOTICS PROJECT';
/** The footer line on the startup and standby screens (guide 7.1). */
export const STARTUP_CREDIT = 'OpenArena by Groundwork Robotics';
export const GROUNDWORK_URL = 'https://groundworkrobotics.org';
export const REPO_URL = 'https://github.com/XrxcGH/OpenArena';
export const BETA_LABEL = 'Beta for in-house testing';

export const startupLogLine = (version: string): string => `OpenArena ${version}, a Groundwork Robotics project`;
