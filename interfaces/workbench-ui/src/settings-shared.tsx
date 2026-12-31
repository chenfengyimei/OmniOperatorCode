import type { ReactNode } from 'react';
import type { Project, Request, Snapshot } from './channel.js';
import type { Models, ModelTuning } from './model-config.js';
import type { usePersonalProfile } from './personal-profile.js';
import type { ProfileControls } from './preferences.js';

export type SettingsSection =
  | 'profile'
  | 'providers'
  | 'chat'
  | 'project'
  | 'environment'
  | 'budget'
  | 'usage'
  | 'appearance'
  | 'shortcuts'
  | 'about';

export type SettingsProps = {
  connection: ReactNode;
  compact: boolean;
  density: () => void;
  personal: ReturnType<typeof usePersonalProfile>;
  project: Project;
  en: boolean;
  dark: boolean;
  request: Request;
  models: Models;
  tuning: ModelTuning;
  usage: Snapshot['usage'] | undefined;
  snapshotModel: Snapshot['model'];
  language: () => void;
  theme: () => void;
  preferences: ProfileControls;
  terminalSettings: boolean;
  refresh: () => void;
  folders: () => void;
  initialSection?: SettingsSection;
};

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="settings-field">
      <legend>{label}</legend>
      {children}
      {hint && <small>{hint}</small>}
    </fieldset>
  );
}
