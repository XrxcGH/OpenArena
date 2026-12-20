import { UNVERIFIED_LABEL } from '@fieldside/domain';
import type { PageProps } from './index.js';

export function SettingsPage(_props: PageProps) {
  return (
    <>
      <h2>Settings</h2>
      <h3>Experimental: FTC robot control</h3>
      <p className="notice">{UNVERIFIED_LABEL}</p>
      <p>
        FTC robot control is off. It cannot be turned on until an admin sets the unverified switch here with the admin code, and
        even then only at a Groundwork in-house event in all-in-one mode.
      </p>
    </>
  );
}
