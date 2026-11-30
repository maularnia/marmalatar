import { buildTempoForLanguage } from '@utils/tempoTemplates';
import type { TProjectStatePrefs } from '@bridge/definitions/projectState';
import { modal } from '@src/services/modal';
import { toast } from '@src/services/toast';
import { navigate } from '@providers/bridges/navigation';
import i18n from '@src/i18n';
import {
  makeProjectCreationAbortedMessage,
  makeProjectLoadFailedMessage,
  makeProjectLoadedMessage,
  makeFolderChangeSaveFailedMessage,
  makeProjectStateReadFailedMessage,
  makeVideoFileCheckFailedMessage,
  makeVideoFileMissingMessage,
  makeVideoPathRemovalFailedMessage,
  makeVideoPathSaveFailedMessage,
  makeVideoUpdatedMessage,
} from '@src/services/project/toasts';
import { confirmDeleteProject } from './dialogs/deleteProject/deleteProjectConfirmation';
import { IPC } from '@src/services/ipc/IPC';
import { media, type TVideoSelection } from '@src/services/media';
import { TLanguage, TSubtitleLine } from '@src/types';
import { parseProjectFile } from '@src/utils/data/parsers/project';
import {
  ProjectEditorStateSchema,
  ProjectSaveSchema,
  type TProjectEditorState,
  type TProjectFileBody,
  type TProjectFileData,
} from '@src/utils/data/schemas';
import { toErrorMessage } from '@src/utils/toErrorMessage';
import { Service } from '@src/services/Service';
import { glossaries } from '@src/services/glossary';
import { folder } from '@src/services/folder';
import {
  clearPendingFocus,
  clearSplitCursor,
  goToLine,
  markTableReady,
  preRenderTable,
  setSavedPosition,
} from './editor/actions';
import {
  clearFileData,
  resetEditorMemoryState,
  selectCharacterPool,
  selectEditorMode,
  selectIsVideoCollapsed,
  selectLines,
  setCharacterPool,
  setEditorMode,
  setFrozenLineNumbers,
  setLines,
  setTotalLinesToTranslate,
  setVideoCollapsed,
} from './editor/slice';
import {
  resetProject,
  selectCurrentProjectFilePath,
  selectIsProjectOpen,
  selectProjectId,
  selectProjectSourceLanguage,
  selectProjectTargetLanguage,
  selectProjectTempo,
  setCurrentProjectFilePath,
  setProjectEmoji,
  setProjectEntry,
  setProjectId,
  setProjectList,
  setProjectName,
  setProjectSourceLanguage,
  setProjectTargetLanguage,
  setProjectTempo,
  setArchiveOpen,
  fileLoaded,
  type TProjectEntry,
} from './slice';

// The project service's operations: the open project's file and device preferences, and the
// whole open/create/start-new/delete flows, navigation included. They work on the project and
// editor slices directly (their own actions and selectors, and the editor's actions module), never
// through this service's facades: index.ts builds those from these files, so importing it here
// would be a cycle.

const t = i18n.getFixedT(null, 'errors');
const tDialogs = i18n.getFixedT(null, 'dialogs');
const tMessages = i18n.getFixedT(null, 'messages');

// ── IPC ──────────────────────────────────────────────────────────────────────

// Files in the tracked folder are reached only through the main process's project, prompt template
// and glossary services, keyed by projectId or file name. The renderer reads whole files but
// writes only their bodies: headers (names, titles, emoji, languages) change through dedicated
// calls, and the services compute what derives from the file, such as translation progress.
// create and rename resolve to null when the file name the title maps to is taken.

async function listProjects(): Promise<TProjectEntry[]> {
  return IPC.projects.list();
}

async function readProjectFile(projectId: string): Promise<TProjectFileData> {
  const raw = await IPC.projects.get(projectId);
  if (!raw) throw new Error(t('project.cannotRead'));
  return parseProjectFile(raw);
}

function buildProjectBody(): TProjectFileBody {
  return {
    editor: ProjectSaveSchema.shape.editor.parse({
      lines: Service.select(selectLines),
      characterPool: Service.select(selectCharacterPool),
    }),
    tempo: ProjectSaveSchema.shape.tempo.parse(Service.select(selectProjectTempo)),
  };
}

// The updated list entry, with the progress the main process computed from the new lines
async function writeProjectBody(projectId: string): Promise<TProjectEntry> {
  return IPC.projects.set(projectId, buildProjectBody());
}

type TProjectHeaderInput = {
  projectName: string;
  emoji: string;
  sourceLanguage: TLanguage;
  targetLanguage: TLanguage;
};

// The main process names the file and assigns the projectId. null when the name is taken.
async function createProjectOnDisk(
  header: TProjectHeaderInput,
  body: TProjectFileBody
): Promise<TProjectEntry | null> {
  return IPC.projects.create(header, body);
}

async function renameProjectOnDisk(
  projectId: string,
  projectName: string
): Promise<TProjectEntry | null> {
  return IPC.projects.rename(projectId, projectName);
}

async function updateProjectEmojiOnDisk(projectId: string, emoji: string): Promise<TProjectEntry> {
  return IPC.projects.setEmoji(projectId, emoji);
}

async function updateProjectLanguagesOnDisk(
  projectId: string,
  sourceLanguage: TLanguage,
  targetLanguage: TLanguage
): Promise<TProjectEntry> {
  return IPC.projects.setLanguages(projectId, sourceLanguage, targetLanguage);
}

// The project's device state goes with it: the main process drops a project's entry once its
// file is gone
async function deleteProjectOnDisk(projectId: string): Promise<void> {
  await IPC.projects.delete(projectId);
}

// The preferences the store holds. The editing position is saved on its own (positionMemory.ts)
export function buildProjectEditorStateSaveData(): Omit<TProjectStatePrefs, 'position'> {
  return {
    editorMode: Service.select(selectEditorMode),
    isVideoCollapsed: Service.select(selectIsVideoCollapsed),
    videoPath: media.get.videoFilePath(),
    audioTrackId: media.get.audioTrackId(),
  };
}

async function getProjectEditorState(projectId: string): Promise<TProjectEditorState> {
  const raw = await IPC.projects.getState(projectId);
  return ProjectEditorStateSchema.parse(raw && typeof raw === 'object' ? raw : {});
}

// Writes the given preferences only; the main process keeps the rest
export async function writeProjectEditorState(
  projectId: string,
  prefs: Partial<TProjectStatePrefs>
): Promise<void> {
  await IPC.projects.setState(projectId, prefs);
}

// ── Video path ───────────────────────────────────────────────────────────────

/** Remembers the project's video and audio track on this device, or removes them when videoPath is
 * null. Resolves whether it was written: callers apply the video to the store only then, so the
 * store never shows what the file lacks. */
async function setProjectVideo(
  projectId: string,
  videoPath: string | null,
  audioTrackId: number | null = null
): Promise<boolean> {
  const removing = videoPath === null;
  try {
    await writeProjectEditorState(
      projectId,
      removing ? { videoPath: null, audioTrackId: null } : { videoPath, audioTrackId }
    );
  } catch (err) {
    const message = toErrorMessage(err);
    toast.push(
      removing
        ? makeVideoPathRemovalFailedMessage(message)
        : makeVideoPathSaveFailedMessage(message)
    );
    return false;
  }
  void folder.cleanupMediaCache().catch(() => {});
  return true;
}

// ── List and file ────────────────────────────────────────────────────────────

// The list comes from the main process, which renormalizes it against the tracked folder on every
// read, so after any write the renderer just reads it again.
export async function refreshProjects(): Promise<void> {
  Service.dispatch(setProjectList(await listProjects()));
}

// Writes the open project's lines and characters to its file. A project without a file yet is
// skipped: createProject creates it. The returned entry carries the progress the main process
// computed from the new lines.
export async function saveProjectToDisk(): Promise<void> {
  const projectId = Service.select(selectProjectId);
  if (!projectId || !Service.select(selectCurrentProjectFilePath)) return;
  Service.dispatch(setProjectEntry(await writeProjectBody(projectId)));
}

export async function saveProjectLanguages(): Promise<void> {
  const projectId = Service.select(selectProjectId);
  const sourceLanguage = Service.select(selectProjectSourceLanguage);
  const targetLanguage = Service.select(selectProjectTargetLanguage);
  if (!projectId || !sourceLanguage || !targetLanguage) return;
  if (!Service.select(selectCurrentProjectFilePath)) return;
  Service.dispatch(
    setProjectEntry(await updateProjectLanguagesOnDisk(projectId, sourceLanguage, targetLanguage))
  );
}

export async function renameProject(projectId: string, newName: string): Promise<void> {
  const folderPath = folder.get.path();
  if (!folderPath) throw new Error(t('project.folderNotTracked'));
  const trimmed = newName.trim();
  if (!trimmed) throw new Error(t('shared.nameEmpty'));

  const entry = await renameProjectOnDisk(projectId, trimmed);
  if (!entry) throw new Error(t('project.alreadyExists'));

  if (projectId === Service.select(selectProjectId)) {
    Service.dispatch(setCurrentProjectFilePath(entry.filePath));
    Service.dispatch(setProjectName(entry.projectName));
  }

  Service.dispatch(setProjectEntry(entry));
}

export async function updateProjectEmoji(projectId: string, emoji: string): Promise<void> {
  const entry = await updateProjectEmojiOnDisk(projectId, emoji);
  if (projectId === Service.select(selectProjectId)) {
    Service.dispatch(setProjectEmoji(entry.emoji));
  }
  Service.dispatch(setProjectEntry(entry));
}

// ── Open project state ───────────────────────────────────────────────────────

// Clears what belongs to the previously open project before another one is applied
function resetOpenProjectMemory(): void {
  Service.dispatch(setCurrentProjectFilePath(null));
  Service.dispatch(resetEditorMemoryState());
  clearSplitCursor();
  clearPendingFocus();
  media.resetPlayback();
}

function applyProjectData(
  data: Pick<TProjectFileData, 'project' | 'editor' | 'spellcheck' | 'tempo'>
): void {
  Service.dispatch(setProjectId(data.project.projectId));
  Service.dispatch(setProjectName(data.project.projectName));
  Service.dispatch(setProjectEmoji(data.project.emoji));

  Service.dispatch(setProjectSourceLanguage(data.project.sourceLanguage));
  Service.dispatch(setProjectTargetLanguage(data.project.targetLanguage));
  Service.dispatch(setProjectTempo(data.tempo));
  glossaries.reconcileSelectionWithDirection();
  Service.dispatch(setFrozenLineNumbers([]));

  Service.dispatch(setCharacterPool(data.editor.characterPool));

  Service.dispatch(setLines(data.editor.lines));
  Service.dispatch(setTotalLinesToTranslate(data.editor.lines.length));
  Service.dispatch(fileLoaded({ spellcheck: data.spellcheck }));
}

/** Closes the open project and its video. The project list is the tracked folder's and stays. */
export function closeProject(): void {
  Service.dispatch(resetProject());
  media.clearVideo();
}

async function loadProjectFromDisk(project: TProjectEntry): Promise<void> {
  let data: TProjectFileData;
  try {
    data = await readProjectFile(project.projectId);
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : t('project.cannotRead'), { cause: err });
  }

  resetOpenProjectMemory();
  applyProjectData(data);

  let editorState: TProjectEditorState;
  try {
    editorState = await getProjectEditorState(data.project.projectId);
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : t('project.editorStateReadFailed'), {
      cause: err,
    });
  }
  Service.dispatch(setEditorMode(editorState.editorMode));
  Service.dispatch(setVideoCollapsed(editorState.isVideoCollapsed));
  // Where the user was in it on this device, for the editor to go back to once it's open
  setSavedPosition(editorState.position);

  Service.dispatch(setCurrentProjectFilePath(project.filePath));
}

// ── Open ─────────────────────────────────────────────────────────────────────

// The video was resolved (or given up on) before this, so the project opens with a complete
// selection or none
async function applyLoadedProject(
  project: TProjectEntry,
  video: TVideoSelection | null
): Promise<void> {
  try {
    await loadProjectFromDisk(project);
  } catch (error) {
    toast.push(makeProjectLoadFailedMessage(toErrorMessage(error)));
    return;
  }

  media.applyVideo(video);
  media.resetPlayback();

  toast.push(makeProjectLoadedMessage());
  navigate('/workspace');
  // The table renders its rows first, then every row is measured behind the info window: only
  // then is every position exact, and the editor takes focus where the user last was in this
  // project (its saved position), or its first line -- wherever focus was, the menu item that
  // opened it loses it
  await renderTableFirst();
  await preRenderTable();
  goToLine('restore');
  markTableReady();
}

// Two frames: one for the page to render the table's rows, one for them to be painted
const renderTableFirst = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

// Prompts the user to pick another video (used whenever the saved one can't be used) and either
// continues without video or opens with the new pick, which the flow already validated and
// extracted.
async function openWithReselectedVideo(project: TProjectEntry, bannerKey: string): Promise<void> {
  const selection = await media.pickVideo({
    banner: tDialogs(bannerKey),
    dismissLabel: tDialogs('videoSelect.continueWithoutVideoButton'),
  });
  if (
    !selection ||
    !(await setProjectVideo(project.projectId, selection.videoPath, selection.audioTrack.id))
  ) {
    await setProjectVideo(project.projectId, null);
    await applyLoadedProject(project, null);
    return;
  }
  await applyLoadedProject(project, selection);
}

// ── Video change ─────────────────────────────────────────────────────────────

let isChangingVideo = false;

/** Asks for another video for the open project through the media service's popup chain, saves it,
 * then loads it in the player at the active line and reports it. Nothing changes when the user
 * gives up at any step or the save fails. Does nothing while a change is already running. */
// The selected video's files broke while it was open: the media service has already cleared the
// selection. The project remembers it has no video now (its next open won't retry the broken
// files), and the user may pick another one.
async function handleVideoBundleLost(): Promise<void> {
  const projectId = Service.select(selectProjectId);
  if (projectId) await setProjectVideo(projectId, null);
  if (await media.confirmVideoBundleLost()) await changeProjectVideo();
}
media.setBundleLostHandler(() => void handleVideoBundleLost());

export async function changeProjectVideo(): Promise<void> {
  if (isChangingVideo) return;
  isChangingVideo = true;
  try {
    const selection = await media.pickVideo();
    if (!selection) return;

    const projectId = Service.select(selectProjectId);
    if (
      projectId &&
      !(await setProjectVideo(projectId, selection.videoPath, selection.audioTrack.id))
    )
      return;

    // Back to the line being worked on, once the new video knows its duration
    const video = media.getVideoElement();
    const onLoadedMetadata = () => {
      video?.removeEventListener('loadedmetadata', onLoadedMetadata);
      const activeLineIndex = media.get.activeLineIndex();
      if (activeLineIndex != null) media.seekToLine(activeLineIndex);
    };
    video?.addEventListener('loadedmetadata', onLoadedMetadata);

    media.applyVideo(selection);
    toast.push(makeVideoUpdatedMessage());
  } finally {
    isChangingVideo = false;
  }
}

/** Asks for another audio track of the open video, saves it, then plays it. Nothing changes when
 * cancelled or when the save fails. */
export async function changeProjectAudioTrack(): Promise<void> {
  if (isChangingVideo) return;
  isChangingVideo = true;
  try {
    const track = await media.pickAudioTrack();
    if (!track) return;

    const projectId = Service.select(selectProjectId);
    const videoPath = media.get.videoFilePath();
    if (projectId && !(await setProjectVideo(projectId, videoPath, track.audioTrack.id))) {
      return;
    }
    media.applyAudioTrack(track);
  } finally {
    isChangingVideo = false;
  }
}

/** Opens a project with its saved video and track (asking for another video when it's missing or
 * can't be used), then shows the editor. */
export async function openProject(project: TProjectEntry): Promise<void> {
  let editorState: TProjectEditorState;
  try {
    editorState = await getProjectEditorState(project.projectId);
  } catch (error) {
    toast.push(makeProjectStateReadFailedMessage(toErrorMessage(error)));
    return;
  }
  const savedPath = editorState.videoPath;

  // No video was ever selected for this device: open without one
  if (!savedPath) {
    await applyLoadedProject(project, null);
    return;
  }

  // Saved path: verify it exists, then extract it in the main process
  let fileExists: boolean;
  try {
    fileExists = await folder.checkForeignFileExists(savedPath);
  } catch (error) {
    toast.push(makeVideoFileCheckFailedMessage(toErrorMessage(error)));
    fileExists = false;
  }
  if (!fileExists) {
    toast.push(makeVideoFileMissingMessage());
    await openWithReselectedVideo(project, 'videoSelect.savedFileNotFoundBanner');
    return;
  }

  const selection = await media.loadSavedVideo(savedPath, editorState.audioTrackId);
  if (!selection) {
    await openWithReselectedVideo(project, 'videoSelect.processingFailedBanner');
    return;
  }
  // The saved track may have been replaced by the first one (gone, or never chosen)
  if (selection.audioTrack.id !== editorState.audioTrackId) {
    await setProjectVideo(project.projectId, savedPath, selection.audioTrack.id);
  }

  await applyLoadedProject(project, selection);
}

// ── Create and start new ─────────────────────────────────────────────────────

type TCreateProjectParams = {
  lines: TSubtitleLine[];
  projectName: string;
  /** Picked on the Import page, which starts from a random one */
  emoji: string;
  editorMode: TProjectStatePrefs['editorMode'];
  sourceLanguage: TLanguage;
  targetLanguage: TLanguage;
};

async function createProjectFromLines(params: TCreateProjectParams): Promise<void> {
  const projectName = params.projectName.trim();
  if (!projectName) throw new Error(t('project.nameRequired'));
  const { emoji, editorMode, sourceLanguage, targetLanguage } = params;

  resetOpenProjectMemory();
  // New projects start without a video; one is picked later from the editor's player
  media.clearVideo();
  Service.dispatch(setVideoCollapsed(false));

  // The main process names the file and assigns the projectId, so the project exists on disk
  // before anything is applied to the editor
  const editorData = { characterPool: [], lines: params.lines };
  // The standard of the language the starting mode checks: the source while editing, the
  // translation otherwise
  const tempo = buildTempoForLanguage(editorMode === 'edit' ? sourceLanguage : targetLanguage);
  let entry: TProjectEntry | null;
  try {
    entry = await createProjectOnDisk(
      { projectName, emoji, sourceLanguage, targetLanguage },
      { editor: editorData, tempo }
    );
  } catch {
    throw new Error(t('createNewProject.fileSaveFailed'));
  }
  if (!entry) throw new Error(t('project.alreadyExists'));

  applyProjectData({
    project: {
      projectId: entry.projectId,
      projectName: entry.projectName,
      emoji: entry.emoji,
      sourceLanguage,
      targetLanguage,
    },
    editor: editorData,
    spellcheck: {},
    tempo,
  });

  Service.dispatch(setEditorMode(editorMode));
  Service.dispatch(setCurrentProjectFilePath(entry.filePath));

  try {
    await writeProjectEditorState(entry.projectId, buildProjectEditorStateSaveData());
  } catch {
    throw new Error(t('createNewProject.editorStateSaveFailed'));
  }

  try {
    await refreshProjects();
  } catch {
    throw new Error(t('createNewProject.cacheUpdateFailed'));
  }
}

/** Creates a project from imported lines, without a video, then shows the editor. Failures are
 * reported, not thrown. */
export async function createProject(params: TCreateProjectParams): Promise<void> {
  if (!folder.get.path()) return;
  try {
    await modal.load(
      {
        messages: [
          tMessages('submitNewProject.creatingProject'),
          'Counting subtitle entries',
          'Blamin processor for slow performance',
          'Re-evaluating expectations',
          'Surfing on waveforms',
          'Demanding more RAM',
        ],
      },
      createProjectFromLines(params)
    );
    navigate('/workspace');
    // Same as opening: the table is pre-rendered, then the new project's first line takes focus
    await renderTableFirst();
    await preRenderTable();
    goToLine('last');
    markTableReady();
  } catch (error) {
    toast.push(
      makeProjectCreationAbortedMessage(error instanceof Error ? error.message : undefined)
    );
  }
}

// Saves the open project, if any, then closes it and clears the editor. The editor's line inputs
// clean themselves as the rows unmount.
async function saveAndCloseOpenProject(): Promise<void> {
  if (!Service.select(selectIsProjectOpen)) return;
  await saveProjectToDisk();
  Service.dispatch(resetEditorMemoryState());
  clearSplitCursor();
  clearPendingFocus();
  media.resetPlayback();
  closeProject();
  Service.dispatch(clearFileData());
}

/** Saves and closes the open project, if any, before the folder switches to another one, whose
 * pathChanged would otherwise drop edits the autosave hasn't written yet. A failed save is
 * reported and rethrown, which cancels the switch and keeps the project open. */
export async function closeProjectBeforeFolderChange(): Promise<void> {
  try {
    await saveAndCloseOpenProject();
  } catch (error) {
    toast.push(makeFolderChangeSaveFailedMessage(toErrorMessage(error)));
    throw error;
  }
}

/** Saves and closes the open project, if any, and goes to the import page. No confirmation: the
 * save makes it non-destructive. */
export async function startNewProject(): Promise<void> {
  await saveAndCloseOpenProject();
  navigate('/intro/import');
}

// ── Archive ──────────────────────────────────────────────────────────────────

/** Hides a project from the menu; it's listed in the Archive overlay instead. The open project is
 * saved and closed first, and the app goes home, as when it's deleted. No confirmation: restoring
 * undoes it. Its media cache stays until the next cache cleanup, which treats it as deleted. */
export async function archiveProject(projectId: string): Promise<void> {
  if (projectId === Service.select(selectProjectId)) {
    await saveAndCloseOpenProject();
    navigate('/');
  }
  Service.dispatch(setProjectEntry(await IPC.projects.setHidden(projectId, true)));
}

/** Puts an archived project back in the menu, at its old place */
export async function restoreProject(projectId: string): Promise<void> {
  Service.dispatch(setProjectEntry(await IPC.projects.setHidden(projectId, false)));
}

export function openArchive(): void {
  Service.dispatch(setArchiveOpen(true));
}

export function closeArchive(): void {
  Service.dispatch(setArchiveOpen(false));
}

// ── Delete ───────────────────────────────────────────────────────────────────

/** Asks, then deletes a project's file. Deleting the open project closes it and leaves the
 * editor. Resolves whether it was deleted. */
export async function deleteProject(projectId: string, projectName: string): Promise<boolean> {
  if (!(await confirmDeleteProject(projectName))) return false;
  const wasOpen = projectId === Service.select(selectProjectId);
  folder.setIsBusy(true);
  try {
    await deleteProjectOnDisk(projectId);
    await refreshProjects();
    void folder.cleanupMediaCache().catch(() => {});
  } finally {
    folder.setIsBusy(false);
  }
  if (wasOpen) {
    closeProject();
    navigate('/');
  }
  return true;
}
