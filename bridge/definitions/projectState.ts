import { z } from 'zod';
import { VersionedSchema } from './shared';

// Device-specific data for a project, persisted in electron-store keyed by projectId instead of in
// the .mrml file (it isn't project content): editor/UI preferences, and since V2 the progress
// computed from the file. Wire shape only — no FE-only enums live here.
export const ProjectStateV1Schema = VersionedSchema.extend({
  version: z.literal(1).default(1),
  editorMode: z.enum(['edit', 'translate']).catch('translate'),
  isVideoCollapsed: z.boolean().catch(false),
  videoPath: z.string().nullable().catch(null),
});

// Adds the translation progress, computed by the project service from the file's lines (the
// renderer reads it but never writes it), and the audio track played with the video: ffprobe's
// stream index, null when no track is chosen yet.
export const ProjectStateV2Schema = ProjectStateV1Schema.extend({
  version: z.literal(2).default(2),
  translationProgress: z.number().catch(0),
  audioTrackId: z.number().int().nullable().catch(null),
});

// Adds the last editing position on this device, restored when the project opens: the focused row
// (its index, and its line number to find it again if lines moved), the table column and the caret
// offset in that column's text (null when unknown, or for the character column)
const ProjectPositionSchema = z.object({
  lineIndex: z.number().int().nonnegative(),
  lineNo: z.number().int(),
  column: z.enum(['source', 'output', 'character']),
  caretOffset: z.number().int().nonnegative().nullable(),
});
export type TProjectPosition = z.infer<typeof ProjectPositionSchema>;

export const ProjectStateV3Schema = ProjectStateV2Schema.extend({
  version: z.literal(3).default(3),
  position: ProjectPositionSchema.nullable().catch(null),
});
export type ProjectState = z.infer<typeof ProjectStateV3Schema>;

// What the renderer may write: its own preferences, never the computed fields
export type TProjectStatePrefs = Pick<
  ProjectState,
  'editorMode' | 'isVideoCollapsed' | 'videoPath' | 'audioTrackId' | 'position'
>;

// Version config (defineVersionedContract) and the reader built from it live in
// contracts.ts, alongside every other contract's.
