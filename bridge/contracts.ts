// Single place where every bridge contract's version config (schemas per version, transforms
// between them, min/current version) is wired up via defineVersionedContract. Keeping all of
// these together -- instead of one defineVersionedContract call scattered per contract file --
// makes it possible to see every contract's version state at a glance instead of having to open
// each entity file in turn.
//
// The Zod schemas themselves stay in their own entity files (appSettings.ts, projectState.ts,
// etc.) since those also export the schema/type for use elsewhere; this file only imports them
// to build each contract's version config and reader.
import { defineVersionedContract, createVersionedReader } from './versioning';
import { AppSettingsContractV1Schema } from './definitions/appSettings';
import {
  ProjectStateV1Schema,
  ProjectStateV2Schema,
  ProjectStateV3Schema,
} from './definitions/projectState';
import { OllamaSettingsV1Schema } from './definitions/ollamaSettings';
import { LMStudioSettingsV1Schema } from './definitions/lmStudioSettings';
import { DeepLSettingsV1Schema } from './definitions/deepLSettings';

const AppSettingsVersioning = defineVersionedContract({
  name: 'AppSettings',
  minSupportedVersion: 1,
  currentVersion: 1,
  schemas: { 1: AppSettingsContractV1Schema },
  transforms: {},
  current: AppSettingsContractV1Schema,
});
export const readAppSettingsContract = createVersionedReader(AppSettingsVersioning);

const ProjectStateVersioning = defineVersionedContract({
  name: 'ProjectState',
  minSupportedVersion: 1,
  currentVersion: 3,
  schemas: { 1: ProjectStateV1Schema, 2: ProjectStateV2Schema, 3: ProjectStateV3Schema },
  transforms: {
    // Progress is recomputed from the file the next time the project service reads it
    1: (data) => ({ ...(data as object), version: 2, translationProgress: 0, audioTrackId: null }),
    // No position saved yet: the project opens at its first line
    2: (data) => ({ ...(data as object), version: 3, position: null }),
  },
  current: ProjectStateV3Schema,
});
export const readProjectState = createVersionedReader(ProjectStateVersioning);

const OllamaSettingsVersioning = defineVersionedContract({
  name: 'OllamaSettings',
  minSupportedVersion: 1,
  currentVersion: 1,
  schemas: { 1: OllamaSettingsV1Schema },
  transforms: {},
  current: OllamaSettingsV1Schema,
});
export const readOllamaSettings = createVersionedReader(OllamaSettingsVersioning);

const LMStudioSettingsVersioning = defineVersionedContract({
  name: 'LMStudioSettings',
  minSupportedVersion: 1,
  currentVersion: 1,
  schemas: { 1: LMStudioSettingsV1Schema },
  transforms: {},
  current: LMStudioSettingsV1Schema,
});
export const readLMStudioSettings = createVersionedReader(LMStudioSettingsVersioning);

const DeepLSettingsVersioning = defineVersionedContract({
  name: 'DeepLSettings',
  minSupportedVersion: 1,
  currentVersion: 1,
  schemas: { 1: DeepLSettingsV1Schema },
  transforms: {},
  current: DeepLSettingsV1Schema,
});
export const readDeepLSettings = createVersionedReader(DeepLSettingsVersioning);
