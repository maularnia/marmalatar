## Project description

Project name: Marmalatar

Marmalatar is a .srt/.ass subtitles editor with subtitle synchronization and automated AI-translation functionality.
Marmalatar is Belarussian language-first
Marmaltar is translation workflow-first. Edit workflow is secondary

## Techologies
Marmalatar is based on nodestack + ts

- React Front-end with Typescript
- Node Back-end with Typescript
- Elector wrapper
- Compiled using electron-vite
- i18n for interface localization
- typo-js for spellchecking
- self-made css theming framework
- react-router navigation
- react-redux for application in-memory store

## Supported systems

- Windows
- Linux: deb, pacman, rpm, AppImage

## Project folder structure

Electron BE: electron
Bridge: bridge
FE: src

### Bridge
Bridge - contains contracts for BE and FE to ensure them for both sides. 
- BE and FE are allowed to import files form bridge folder.
- bridge is not allowed to improt files outside bridge folder.
- BE is not allowed to import from FE and the other way around.
- Shared BE and FE files must be hosted at brdige folder
- `TLanguage` and `LanguageCodeSchema` live in `bridge/definitions/language.ts`; `src/types.ts` re-exports `TLanguage`, so FE code keeps importing it from `@src/types`

### Electron (main process)

- `electron/modules/*/*Service.ts` - one `Service` subclass per area (scanner, project, settings, media, deepl...). Each is a singleton initialized once in `electron/main.ts`; other services reach it with `XService.getInstance()`
- A service's static `serviceName` names both its store segment and its IPC channel prefix. `this.handle('get-tracked-folder', fn)` registers `scanner.getTrackedFolder`, and every `this.handle` result goes into the service's `handlers` list
- `this.store` (`ServiceStore`) reads and writes only the service's own segment. Services never touch each other's data directly, only through methods the owning service exposes
- `ElectronAPI` (exported from `electron/main.ts`) is derived from the `SERVICES` list, so a new handler shows up on `window.electronAPI.<service>.<handler>` with its types. Preload builds that object from handler names main passes in, so it needs no edits
- `ScannerService` owns the tracked folder and its file listing (name, path, extension, hash of path + modification time); the listing never reads file contents. It caches the listing until it drops it itself: on folder change, on its own `writeFile`/`moveFile`/`deleteFile`, and on `scanner.rescan` (the Rescan button and folder select), which returns the new listing; `scanner.getScan` returns the cached one (startup). Its generic file methods (`readFile`, `writeFile`, `moveFile`, `deleteFile`, `fileExists`) are for other services only, never exposed over IPC
- The project, prompt template and glossary services own their files: `get`/`set`/`create`/`rename`/`set-emoji`/`set-languages`/`delete`, keyed by projectId or file name, each checked against the normalized listing first. The renderer reads whole files but writes only the body (lines and characters, pairs, template text). The header (id, name or title, emoji, languages) is written only by the service, through those dedicated calls. Languages stay in the file so they travel with it between devices. Writes return the updated list entry, which the renderer applies instead of computing anything itself
- Project files are format version 2 (`PROJECT_FILE_VERSION`): besides the header and body they hold `spellcheck`, the project's own accepted words per language code (`BE_be`), and `tempo`, the project's subtitle limits (`enabled`, `standard`, `maxLinesPerEntry`, `maxCharsPerLine`, `maxCharsPerSecond`, `minDurationMs`, `minIntervalFrames`, `highlightOverlaps`; the rules between neighbouring lines are computed once per store change by `editor.selectTempoTimingIssues`, and each row indexes into it). Only the project service writes `spellcheck` (`add-to-dictionary`), keeping it on every other rewrite; `tempo` is part of the body the renderer writes (`projects.setTempo`, saved by its own 1 s autosave listener, outside the editor's undo history), and a version 2 file without it (or without a later field) reads with the defaults. Per-language Netflix standards live FE-side in `src/utils/tempoTemplates.ts`: a new project starts from the standard of the language its starting mode checks. `tempo.standard` stores the applied standard's language code, or `CUSTOM` (`TEMPO_STANDARD_CUSTOM`) once a limit is edited by hand; the Tempo settings' picker shows it as stored (the Custom option exists only while it's stored) and applying a language writes its limits and code together. Switching the edit/translate mode (`editor.toggleEditMode`) re-applies the standard of the language the new mode checks, unless it's `CUSTOM`. Files without `standard`, or with an unknown code, read as `CUSTOM`. Version 1 files are still listed, upgraded by the renderer's contract when opened (empty `spellcheck`, the target language's `tempo` standard) and written as version 2 on their next save
- `SpellcheckService` owns the global spellcheck dictionaries, `{languageCode}.mrmlspell` files in the tracked folder (`{ version, wordlist }`): `list` reads them all, `add-to-dictionary` creates a language's file on its first word, `remove-from-dictionary` deletes it with its last. It keeps nothing in the store
- File names come from `bridge/fileNames.ts`. `create` and `rename` return null when the name a title maps to is taken
- Translation progress is computed by the project service from the file's lines whenever it (re)reads the file, and stored in the project's `state` (`ProjectState` V3, which also holds `position`: the last editing position on this device -- line index and number, column, caret offset). The renderer's `set-state` writes only its preferences (`TProjectStatePrefs`)
- The project, prompt template and glossary services keep their own `list` in their segment and renormalize it against `scanner.scan()` on every read and write (`scanner/normalizeEntries.ts`): unchanged files are matched by hash, only new or changed files are read, and entries whose file is gone are dropped. Projects are keyed by the `projectId` inside the file, so a rename keeps order, hidden, state and progress
- `MediaService` keeps metadata per video in its segment (`videos`, keyed by `getFileCacheKey`: path, size, mtime): the thumbnail, the displayed aspect ratio (width / height, from ffprobe, corrected for non-square pixels and rotation), the audio tracks ffprobe lists, and per track the converted audio and waveform file names in `{trackedFolder}/.mrmlcache`. `get-video-metadata` returns the thumbnail and aspect ratio, each null on failure without failing the other. It names every cache file itself (`{hash}.jpg`, `{hash}-{trackId}.m4a`, `{hash}-{trackId}.json`), so a changed video gets a fresh entry. `cleanup-cache` drops entries no project's video maps to and every cache file no entry references. Archived (hidden) projects count as deleted there (`ProjectService.listVideoPaths` skips them), so their cache goes with the next cleanup, not when they're archived, and is extracted again when a restored project is opened
- Store layout is versioned as a whole (`electron/modules/service/storeVersioning.ts`). Raising `STORE_VERSION` requires a step in every service's `versioning`. Steps may be async (they can use the same code as the service at runtime, e.g. ffprobe); `main.ts` awaits the migration before opening the window

## UI structure (src)

root folder `src`.

- src/assets - fonts, typo-js dictionaries, auto-generated css, icons
- src/i18n - interface localization files
- src/layout - application layout and layout-specific components.
- src/partials - forms and genmeral chunk of code widely resused across paa (settings forms and form chunks)
- src/providers - business logic core of the application.
- src/segments - logical chunks/groups of components grouped by functional similarity (menu, overlays, pages/views). Dialogs aren't here: each lives in the service that opens it
- src/services - pure services providing utility functions for providers to perform specific set of tasks (spellchecking/ai-translations) `spellcheck` runs dictionary parsing and text checks in one Web Worker shared by every editor, because that work is too slow for the UI thread. Suggestions take seconds per word, so they're only requested for the word the caret is on. `ipc` is the renderer's only way to reach the main process: consumers use the `IPC` singleton (`IPC.projects.get(...)`), whose properties are `IPCSegment` subclasses from `ipc/segments`, one per theme. ESLint forbids `window.electronAPI` and direct segment imports anywhere else.
- src/services/<domain> - domain services, one folder each, holding all the store state: `prompt`, `project` (with the editor), `glossary`, `ai`, `media`, `menu`, `settings`, `folder`, `modal`, `toast` and `spellcheck` (the user dictionaries: the tracked folder's global ones, loaded on every `folder.onScanComplete`, and the open project's, taken from the loaded file through the `projects.fileLoaded` event; `spellcheck.selectIgnoredWords(state, language)` is what editors pass to the checking worker, and `addToGlobalDictionary`/`addToProjectDictionary`/`removeFromGlobalDictionary` write the file first, then the store; the Settings overlay's Spellchecker tab lists the global dictionaries' words to remove). Overlays have no service of their own: each overlay's open state belongs to its owner (the prompt and glossary editors are open while `promptTemplates.get.current()` / `glossaries.get.current()` is set; `settings` owns the settings and export overlays with `settings.open()`/`close()`, `openExport()`/`closeExport()`; `projects` owns the Archive overlay with `projects.openArchive()`/`closeArchive()`, opened from the menu with `menu.openArchive()`). Callers (the menu service, `GlobalKeystrokeDispatcher`, the Settings and Export buttons, `folder.pick`) close the others before opening one, so overlays are exclusive today; `src/segments/overlays/Overlays.tsx` renders each from its owner's flag. `slice.ts` defines the slice (state, reducers, extraReducers, selectors); `actions.ts` holds the operations as plain (async) functions, not thunks, plus IPC wrappers; they go into the facade's `functions` group; `index.ts` builds the facade with `new Service(...)` and is the only entry point from outside (`import { promptTemplates, promptReducer } from '@src/services/prompt'`). Imports run index → actions → slice: actions use `Service.dispatch` and `Service.select(localSelector)` (statics of `src/services/Service.ts`) with their own slice's actions and selectors, never their own facade, which would be a cycle; other domains are reached through their facades. When the owner's facade can't be imported without a cycle (the ai and glossary services import the project service), read its raw state with a local structural type (`select((state: TBulkJobState) => state.ai.currentBulkJob?.running)`) and say why in a comment. Operations reach dialogs through the `modal` facade and toasts through `toast.push(make*Message(...))`, never through hooks. When a service must update another one that imports it, it dispatches an event action instead of calling it, and the other slice reacts in its extraReducers: `folder.pathChanged` (the project, editor, media, prompt, glossary, settings and ai slices reset what belonged to the old folder), and `promptTemplates.templateSaved`, which the ai slice uses to take a saved edit of the template the translation uses. When the other service has to do async work (an IPC call), it subscribes to a plain event of the one it imports instead: the folder service owns scanning and picking (`folder.scan()`, `folder.pick()`, `folder.loadTracked()` at startup) and hands the listing to `folder.onScanStart`/`onScanComplete(scan)` subscribers, which the project, prompt and glossary services register in their `index.ts` to refresh their lists. `folder.pick()` first awaits `folder.onBeforePathChange` subscribers: the project service saves and closes the open project there, and a failed save (reported by the subscriber, then rethrown) cancels the switch. A service may keep supporting code in subfolders, e.g. `ai/connector` holds the AI integrations (DeepL, LM Studio, Ollama clients, their settings forms, batching). A client is pure logic and never imports its form; each provider's id and setting keys live in its `consts.ts`, the forms are registered in `connector/settingsForms.ts` (imported only by the settings UI), and a form takes its client from the `connector/clients.ts` registry (`aiClients[OLLAMA_CLIENT_ID]`), and `ai/bulkJob.ts` the running job's controller, shared by slice and actions. One service may hold two slices: `project` keeps the editor (Find & Replace included) in `project/editor/`, and its `index.ts` builds both facades (`import { projects, editor } from '@src/services/project'`)
- src/store - the store's wiring, no slices of its own: `root.ts` combines the services' reducers, `store.ts` creates the store and adds the services' persistence middlewares (the open project's autosave in `src/services/project/autosave.ts`, the app settings in `src/services/settings/persist.ts`), `hooks.ts` (`useAppSelector`, `useAppSelectors`). Startup (`settings.load`, `folder.loadTracked`, the AI integration) is in `src/main.tsx`. Each service exposes its selectors, actions and operations only through domain facades built in its `index.ts` with `new Service(keyword, { actions, thunks, selectors, functions })` (`src/services/Service.ts`): `glossaries` (`src/services/glossary`), `promptTemplates` (`src/services/prompt`), `projects` and `editor` (`src/services/project`), `menu` (`src/services/menu`), `ai` (`src/services/ai`), `media` (`src/services/media`), `settings` (`src/services/settings`), `folder` (`src/services/folder`), `modal` (`src/services/modal`), `toast` (`src/services/toast`). A member's key is its name with the keyword taken out (`selectGlossaryItems` → `glossaries.selectItems`, `refreshPromptTemplates` → `promptTemplates.refresh`), so name declarations to read well once it's gone (`createGlossary`, not `createGlossaryFile`). `new Service()` throws on load if two members land on the same key. Actions and thunks dispatch themselves on the app store (`editor.mergeLines(...)`, never `dispatch(editor.mergeLines(...))`, which would dispatch twice); each selector also gets a reader of the current state under `get` (`glossaries.get.items()`, the `select` prefix dropped). `store.ts` hands the store to `Service.connect`. Inside a service code uses local names for its actions and selectors; everywhere else, other services included, uses the facade. Store code reads the current state through `get` too, the slice's own facade included (`promptTemplates.get.current()`), instead of `const state = getState()` snapshots; `getState()` stays only where a snapshot is the point (before/after comparisons in middleware) or a facade can't be imported without a cycle. Operations that would make services import each other are inverted instead: the imported service emits an event action or a subscribable event and the importer reacts (see `folder.pathChanged`, `folder.onScanComplete`)
- src/theme - theme service. Extracted to a separate folder due to scale and complexity
- src/toolkit - UI atomic compoenet library of genreal purpose. Inputs, Icons, Selects, Tags...
- src/utils - commonly used general-perpose utility functions or set of functions split into files by theme.

## Providers

Providers are contexts that provide functionality for the applications.
They sit in the middle between store/services and pure UI view components or providing UX functionality for te app (keystroke support, focus zones, focus traps etc.)

### Structure

Flat files in `src/providers`, with a subfolder only when a provider needs companion files (`GlobalKeystroke/`, with its own `types.ts`).

The Menu domain is split into layers. Each layer consumes the one before it through its hook:

1. `*RefsProvider` - DOM element registries (no React state, no re-renders)
2. `*ActionsProvider` - `handle*` business logic: reads refs and the store, dispatches, opens dialogs, emits messages
3. `*KeystrokeProvider` - maps keys to actions and holds no business logic

The editor, glossary and menu have no Refs or Actions providers: their logic lives in their services, with DOM registries as module-level state next to it. Only their Keystroke providers remain.

Bridges (`src/providers/bridges`) hand provider APIs to code outside React, the services. `NavigationBridge` registers into them on mount, and calling one before that throws:
- `navigation` - `navigate(to)`, registered by `NavigationBridge`, mounted inside `MemoryRouter` in `src/main.tsx`

Mount points:

- App-wide, in this order (`src/main.tsx`): `LocaleProvider` > `ThemeProvider` > `FontGuard` > `PopperPortalProvider` > `GlobalKeystrokeDispatcher`, with `App`, the modal host `Modals` (from `src/services/modal`) and the toast host `Toasts` (from `src/services/toast`) side by side inside. The order matters: each one may use the ones above it; nothing below `FontGuard` mounts until the fonts are loaded.
- Editor: `EditorKeystrokeProvider` in `src/layout/EditorLayout.tsx`
- Menu: `MenuKeystrokeProvider` in `src/segments/menu/index.tsx`
- Glossary: `GlossaryKeystrokeProvider` in `src/segments/overlays/Glossary/Glossary.tsx`

### Files

Project:
- No providers: the `projects` facade of `src/services/project` owns the open/create/start-new/delete/archive flows, navigation included (`projects.open(entry)`, `create(params)`, `startNew()`, `delete(id, name)`, `archive(id)`, `restore(id)`). Archived projects are list entries with `hidden` set (`set-hidden` in the main process): the menu shows `projects.selectVisibleList`, the Archive overlay `selectArchivedList` (alphabetical), and archiving the open project saves and closes it first, with the loader and dialogs through the bridges

Editor:
- No Refs/Actions providers: everything editor is the `editor` facade of the project service, in `src/services/project/editor` -- lines and undo history, focus and line navigation (`editor.goToLine(target, { column, selectAll, caretEntry, seek })`, the one way to focus a line and so scroll the table to it -- a line index; `'last'`, the last focused line and column, or the first line when nothing was focused yet (an overlay closing); `'restore'`, the opened project's saved position (`editor.setSavedPosition`, from its `ProjectState`): its line found again by index or line number, its column and caret, kept until focus really lands there (the rows are inert while the table is built), `'last'` without one; or `null`, which clears the focused column. The column defaults to the one the current mode edits; it moves DOM focus only when the input doesn't already have it, so inputs call it from their own `onFocus` to sync the store; a line out of the rendered window is pinned and focused once its row mounts; `seek` also seeks the video to the line (the waveform's clicks, the first search result, Go to). It's the only way the table scrolls to a line: a line not wholly in sight is scrolled just into sight plus a margin of 10% of the rows' visible height beyond the edge it came from, one in sight isn't scrolled (`scrollIntoSight`; `FloatingVideoBlock` sets the scroll container's `scroll-padding-top` to its own height, so the floating block isn't counted); an input that already has focus isn't scrolled unless `reveal` is passed (the waveform's clicks). `editor.openGoToLine` (Ctrl+G and the control panel's target button, off while Find & Replace is open) asks for a line number in the Go to dialog, digits only, 1 to the line count, and goes there; `navigateLine`), line insert/split/merge/remove (the razor, `editor.splitLine`, times the halves with `getSplitTiming` in `src/utils/tempo.ts`: with tempo on they keep the project's interval apart and its minimum duration each, the cut moving as little as that takes, and a line too short for that isn't split; with tempo off they meet at the cut; a refused split explains why in an error toast), timing adjustments including shifting all lines, undo/redo, bulk operations (cleanup, tempo auto-fix -- retiming, optionally extending lines for CPS and, last, breaking too-long lines into balanced lines (each cut at the space closest to an equal split, greedy fill as the fallback), skipping entries longer than the whole entry allows -- copy all, complete all; merging lines of the same character is an export option, `mergeSameCharacterLines` in `src/utils/data`), the edit/translate mode (`editor.toggleEditMode`, `get.isEditMode`), playing from the focused line. The line inputs live in a module-level registry (`editor.registerLineInput`), as does the split cursor offset (`editor.setSplitCursor`), which the project service clears when the open project changes
- The editing position is saved as it changes by `src/services/project/positionMemory.ts` (a listener middleware): at once on every focused line or column change, the caret at most once a second (`editor.onCaretMove`, fed by `setSplitCursor`), never while a restore is in progress (`editor.isRestoringPosition`); opening a project goes back there with `goToLine('restore')`
- AI translation is `ai.translateLine` / `ai.translateUntranslatedLines`; adding text or the current selection to a glossary is `glossaries.addEntryFromText`, with `editor.getSourceSelection(lineIndex)` for the selection
- Find & Replace is part of the `editor` facade and slice (`state.editor.search`: open flag, query, replacement, found line numbers). While it's open the Editor page's one table lists its results instead of every line (`editor.selectDisplayedLines`), through the same VirtualizedList, rows (`makeEditorRowController`), input registry and focus (`editor.goToLine`, the editor's `focusedLineIndex`), and the sticky top (`FloatingVideoBlock`) shows its fields (`SearchHeader`, `src/segments/pages/Editor/components/Search`) over a read-only table header; `useSearchRowProps` adds the rows' highlights and turns off spellcheck, tempo and character edits. `ctrl+f` opens it with focus in the query (`editor.openSearch({ replace: false })`), `ctrl+r` in the replacement field when text is selected or a query is already typed (in the query otherwise, nothing being there to replace yet), both taking the selected text as the query; replacing is available whenever the replacement isn't empty (`selectIsReplaceMode`: the rows stay editable, Enter in a highlight replaces it and its tooltip says so, Replace all needs a query too, Ctrl+Enter runs it while in replace mode, ahead of the editor's play/pause); without a replacement (search mode) the rows are read-only results to pick from (`isTextReadOnly`: focusable, Up/Down always move between them, no highlight tooltips), and Enter or a click on a row's text closes the search with that line focused, kept where it was on screen; Enter in the search field focuses the first result; Esc (a window capture listener, whatever has focus) and a press outside the table area close and reset it (`editor.closeSearch`), the table's scroll position coming back. The result list is rebuilt only by `editor.setSearchQuery`, so rows the user edits stay listed; highlights are recomputed from the current text (`findMatches` in `src/utils/findMatches.ts`, literal, case-insensitive, only the columns the mode shows). `editor.navigateLine` walks the listed lines, so up/down move between results; `editor.switchColumn(direction)` moves between source and output only, across the character column. Line edits share the undo history (replace all, `textReplacedInLines`, is one step). While it's open, `EditorKeystrokeProvider` skips the shortcuts acting on neighbouring lines or the whole project (`useTableKeystroke`), and the page hides the merge candidates, the focused line panel and the export button
- The Editor page's table measures every row up front: `VirtualizedList`'s `measureOnInit` renders the items without a height in batches, stacked in a hidden slot above the list, one batch per frame; a batch's size adapts to a time budget (`MEASURE_BUDGET_MS`: it doubles while batches cost well under it, halves when one goes over, from 3 up to 200). `renderItem` gets `isPreRender` for those, and the page's `renderVirtualizedLine` then fills the row with no-op callbacks, skips its render cache and asks `makeEditorRowController(lineIndex, zoneRef, { isPreRender })` for a controller that registers nowhere (text is only spellchecked on focus, which the inert slot never gets), reporting through `onInitMeasureStart`/`onInitMeasureProgress`/`onInitMeasureComplete` until no item is unmeasured. The pass's own heights are held back and applied all together when it completes; rows on screen measure themselves and apply theirs at once (a row on screen is invisible until it has its height); a height is never recorded as 0 (a row not laid out keeps probing). The pass after a project opens is the pre-render: the project service, once it has navigated to the editor and the table has rendered its rows (two frames), runs `editor.preRenderTable()` -- the info window (`modal.showInfo`, `dialogs/preRenderingTable/`, shown after 300 ms) with "Building subtitle table" and its progress (`editor.selectTableMeasure`) while the page's list measures every row (`measureOnInit` turns on once `editor.selectTableMeasure`'s `status` leaves `idle` -- the same state holds the progress; the page reports progress and the end with `editor.reportTablePreRenderProgress`/`reportTablePreRendered`, and reports the end on unmount too, so nothing waits forever) -- and only then `goToLine('restore')` (`'last'` for a new project), and the editor actions' own `markTableReady()` (status `ready`, not on the facade: only the project service calls it). The table is blurred until then (`OpeningTable` on the Editor page). Meanwhile the editor is locked (`selectIsTableLocked`): the list is `inert`, editor shortcuts, the control panel, the table header's mode buttons, the waveform and playback are off (`playFocusedLine` refuses, the video is paused). A batch that hasn't reported every height within `MEASURE_BATCH_TIMEOUT_MS` gives its missing items the row estimate and moves on, so a pass can't stall; a pass asked for with nothing to measure still ends. Later passes (rows added since: insert, split, undo) run unseen. A resize keeps every height: only the rendered rows remount and re-measure, the others as they mount when scrolled to, and a row above the viewport changing height moves the scroll with it (anchoring), so positions far from the viewport may be off until those rows are seen. The list is keyed by the project id, so heights never carry over
- `EditorKeystrokeProvider` - editor shortcuts, calling `editor.*`, `ai.*` and `glossaries.*`, plus `useEditorKeystroke` exposing which modifier keys are held. Shortcuts are skipped while an AI translation is running

Glossary:
- No Refs/Actions providers: everything glossary is the `glossaries` service in `src/services/glossary` -- the folder's glossary files, the open glossary's pairs, the translation's selection and resolved entries, and the editor's pair focus (`glossaries.focusPairInput`, `movePairFocus`, `insertPair`, `deletePair`). Focus lives in the store, as in the editor; the pair input elements live in a module-level registry next to it (`glossaries.registerPairInput`), since DOM elements aren't state. `glossaries.deletePair` asks first (`confirmDeleteGlossaryEntry`, through the confirmation bridge)
- `GlossaryKeystrokeProvider` - glossary shortcuts, calling `glossaries.*`

Menu:
- No Refs/Actions/State providers: everything menu is the `menu` service in `src/services/menu` -- the renaming key, "creating" flags and the sidebar's collapse state (`menu.selectIsCompact`, `selectIsDynamic`; held open while the pointer is over it, an item has focus or a rename/create is in progress) in its slice; the item elements in a module-level registry (`menu.registerItem`); combined keyboard navigation across all menu items, rename, and open, create and delete for projects, prompt templates and glossaries in its actions
- `MenuKeystrokeProvider` - menu shortcuts calling `menu.*`, keeps the sidebar expanded while focus is inside it or a rename/create is in progress

Media:
- No provider: everything video is the `media` service in `src/services/media` -- the open project's video file path and audio track (the path and the track's id are persisted with the project's device preferences; the track's language and title label the player's audio button, `media.getAudioTrackLabel`), the video's track count (the player offers another track only when there's more than one), duration, thumbnail, aspect ratio (the player box follows it, 16:9 while it's null, i.e. without a video), waveform peaks and the active line (the one playing at the current position) in its slice; the video and audio elements (muted video plus a separate audio element, always driven together, registered with `media.registerVideoElement`/`registerAudioElement`), play/pause/seek, and `applyVideo(selection | null)` / `applyAudioTrack(track)`, which put a finished selection in the store, in its actions. The playback position is a module variable read with `media.getCurrentTimeMs()`, not state, so playback doesn't re-render consumers. The editor imports media to seek and play, so media reads the lines' timings from raw state. An unplayable video is only reported, by the player calling `media.reportVideoUnplayable()` (a toast); the project stays open

Keystrokes:
- `GlobalKeystroke/GlobalKeystrokeDispatcher` - the only `document`-scoped shortcuts: `ctrl+1..0` zone slots, `esc`, settings, export, theme keys. Also the zone registry (`useGlobalKeystrokeRegistry`) and `useGlobalKeystrokePause`
- `ScopedKeyHubProvider` - scopes `react-keyhub` to a wrapper DOM node. Used by `KeystrokeZone` (`src/layout/components/KeystrokeZone`), not mounted directly

Dialogs and messages:
- Dialog windows are the `modal` service (`src/services/modal`), not a provider: see Dialogs below
- Toasts are the `toast` service (`src/services/toast`), not a provider: `toast.push({ type, title, message })`, usually with a builder from the pushing service's own `toasts/`: `toast.push(makeLineDeletedMessage())`. Its slice keeps the serializable part (id, type, title), the message (may be a ReactNode) lives in `toast/registry.ts`, and the `Toasts` host renders them
- `PopperPortalProvider` - shared portal root for overlays, read with `usePopperPortal`

Side effects only, no context:
- `LocaleProvider` - syncs i18n with the store's UI locale
- `ThemeProvider` - syncs screen size and resolved theme into the store, sets the `theme-*` class on `body`
- `FontGuard` - shows the animated logo (no text) until `preloadThemeFonts` (`src/theme/fontPreload.ts`) has loaded every face of the UI's font families, then mounts its children. The families, their weights and styles, the font stacks and the weights chapter are all described once in `fontFamilies` / `fontWeights` in `src/theme/static.ts`

### Coding patterns

Context shape:
- One context per file: `createContext` with a full default value, an exported `function useX()` hook (reading it with React 19's `use(XContext)`, not `useContext`), and a named `export function XProvider` (rendering `<XContext value={...}>`, not `<XContext.Provider>`). The context object itself is never exported
- The file name matches the provider name, and context types are named `TXContext`
- Function defaults use a `const noop = providerNoop('XContext')` from `src/utils/noop.ts`, which throws when called without the provider. A context that holds a value uses the value's empty state (`PopperPortalProvider` defaults to `undefined` until its root mounts)
- Function props are wrapped in `useCallback`. Context values that are objects go through `useMemoizedObject` from `src/utils`, never an inline `value={{ ... }}`

Reading state:
- Inside handlers, read the store with the facade's `get` (`settings.get.autoMarkLinesCompleted()`), not `useAppSelector`. Handlers then stay stable and the provider doesn't re-render on every store change
- Use `useAppSelector` only when the provider must react to a change, for example to clear stale refs or focus
- A component that needs more than one value from the store reads them in one call: `const [a, b] = useAppSelectors(x.selectA, y.selectB)` (`src/store/hooks.ts`), not several `useAppSelector` calls or an object selector with `shallowEqual`
- Hold values that change often or don't affect rendering in refs

Actions:
- Public functions are named `handle*`, including ones that only set state (`handleSetIsCreatingGlossary`). Exposed state keeps its own name
- Confirmations come from the plain `confirm*` functions in the owning service's `dialogs/<name>/` (built on `modal.confirm`), and check `selectAskBefore*` settings where they exist
- Providers don't import from `src/segments`. A hook needed by a provider goes in `src/utils`
- User feedback goes through `toast.push(make*Message(...))`: the `make*Message` builders in each service's `toasts/` (`src/services/<svc>/toasts/index.ts`) return the toast's params (translated when called) and the caller pushes them explicitly, never inline toast text

Refs:
- `register*Ref(index, column, el)` stores the element, and `el === null` removes it. A row is dropped once all its columns are empty, so maps clean themselves on unmount

Keystrokes:
- Declare shortcuts as a module-level object with `satisfies ShortcutSettings`, and wrap `useShortcut` in a local hook typed to its keys
- Shortcut handlers only resolve the target (the focused line or pair), call `preventDefault` and call an action (a `handle*` from the Actions layer, or a service operation such as `editor.mergeLines`). Reading the store for that is fine, but dispatching, editing data and navigation rules belong in the Actions layer or the service
- Wrap the tree in `KeystrokeZone`. Handlers live in a child component that returns `null` (`EditorShortcuts`, `MenuShortcuts`, `GlossaryShortcuts`), because `useShortcut` needs the `KeyHubProvider` that `KeystrokeZone` creates
- Keep `scope: ShortcutScope.GLOBAL` in zone shortcuts: scoping comes from the zone's DOM target, and `KeystrokeZone` pauses the shortcuts while focus is outside it
- Only `GlobalKeystrokeDispatcher` may target `document`. Pausing is keyed by a `source` string so independent callers can't un-pause each other. The registry pauses itself (source `'modal'`) while `modal.selectIsOpen` is true, so global shortcuts are blocked while a dialog is open
- `keyCombo`s are written for a Latin (US) layout and work under any: `GlobalKeystrokeDispatcher` normalises every keydown at `document` capture with `normalizeKeyboardEvent` (`src/utils/keyboard.ts`, built on Chromium's `keyCode`), so `event.key` reads `'z'` for ctrl+з. Code that reads a letter from a keydown itself uses `getLatinKey` from the same file

Dialogs:
- Services own the loaders, dialogs and toasts of their operations. UI components call the operation (`promptTemplates.saveAndClose()`, `menu.commitItemTitle(kind, fileName, title)`, `projects.changeVideo()`, `projects.changeAudioTrack()`, `media.cleanCache()`) and only await the result, or catch an error to show it inline -- they never call `modal.*` or a service's dialogs to orchestrate one
- Services that `toolkit` depends on (`settings`, and `folder`, which settings imports) must not open modals or loaders: the modal host imports toolkit components, so it would be an import cycle
- The `modal` service (`src/services/modal`) owns every dialog window: services and dialog modules call `modal.confirm(Content, props, { confirmButton, dismissButton, validate, animate })` and `modal.showInfo(Content, props, promise, { delay, minLifeTime, animate })` (the loader, `modal.load({ messages }, promise, options)` in `modal/loader/`, is built on it). Each call opens a fresh window; there are no window objects to create or destroy
- A service keeps what it shows next to its actions: `toasts/index.ts` (its `make*Message` builders, not on the facade) and `dialogs/<name>/` (the dialog component and the `confirm*`/`select*` function that opens it). Dialog components build their layout from the pieces `@src/services/modal` exports (`DialogBodySmall`, `DialogTitle`, ...). Nothing is shared between services; a toast or dialog two services need belongs to the service that owns the underlying operation (e.g. the media service's video selection reports video processing failures for everyone)
- Video selection is a chain of popups in `src/services/media/videoFlow.ts`, the only code that calls `IPC.media.extractWaveformPeaks`, `listAudioTracks` or `getVideoMetadata` (`extractAudio` is also called by the player's audio element, to re-resolve the cached file on mount): `media.pickVideo({ banner, dismissLabel })` (video popup, which reads the metadata -- a null thumbnail or aspect ratio counts as a broken video -- then the track list behind a loader, the track popup, skipped with a single track, then audio conversion and waveform behind a loader, each failure with its own popup to go back or give up), `media.pickAudioTrack()` (another track of the open video, only with more than one) and `media.loadSavedVideo(path, trackId)` (a project's saved video, one loader, no questions). They return plain data and never touch the store, so giving up or failing at any step changes nothing. The project service persists the result first (`projects.changeVideo()`, `changeAudioTrack()`, opening a project) and applies it with `media.applyVideo`/`applyAudioTrack` only once it's saved. The video is picked only from the editor (the player and its empty state); the Import page creates projects without one
- Its slice keeps only serializable data (the open windows: id, kind, validity, animate); the content, buttons and the pending promise live in `modal/registry.ts`. The `Modals` host renders them, with `FocusTrap` and `ModalKeyhub` (`y`/`n`/`esc`, scoped to the dialog element)
- Button labels (`confirmButton.children`, `dismissButton.children`, both required) are translated by the caller each time it opens the dialog -- dialog modules pass the options object, `t()` calls included, inside their `confirm*` function, never as a module-level object, which would be translated at import, before the saved locale is applied. The modal service only receives plain strings
- Dialog content components take `TModalContentProps` (`onValidChange`); confirm stays disabled while the content reports invalid
- Enter confirms a dialog (`ModalKeyhub`), like `y`, also from a text input and from the dialog's own buttons (the dismiss button has focus when it opens; Space still presses it). Not from a textarea or contentEditable, nor from the content's own controls (inside `[data-modal-content]`: a select, a toggle, a form button), which keep Enter for themselves
- `modal.confirm()` resolves `true` or `false`. Dismissing is not an error
- `modal.confirm()` resolves after the exit animation finishes (immediately for `animate: false` windows), so callers can safely move focus afterwards


## General code-style

- Types should be prefixed with T (ex. TPerson, TObject etc.)
- Enums should not be in plural
- Avoid default exports. Always use named exports.
- Types not used anywhere else should not be exported. After introducing changes, check if all the exported types are used somewhere outside the file and remove export if they are not.
- Comments explain why, especially timing, focus and event-order constraints. Keep them when moving code
- Debounced or throttled view callbacks use `useDebouncedCallback(fn, delayMs, { leading, onUnmount })` (`src/utils/useDebouncedCallback.ts`), never hand-rolled `setTimeout` refs: the function runs at most once per `delayMs`, always with the latest call's arguments; trailing by default (the first call waits `delayMs`), `leading` runs a call at once when `delayMs` has passed since the last run; it cancels on unmount unless `onUnmount: 'flush'`. Plain one-off delays (an overlay shown after a while) aren't debounces and keep their own timer

## Commit messages

When asked for a change list or commit message, summarise the **staged** changes (`git diff --cached`), not the working tree. If unstaged changes exist, say so in the reply, outside the list.

- One item per line. No bullets, numbering or blank lines between items
- Each item starts with exactly one prefix: `feature:` (new user-facing behaviour), `fix:` (something that was broken), or `chore:` (refactors, styling tweaks, theme values, translations, cleanup)
- 20 words max per item. Name what changed and where, not how it was implemented
- Group related small changes into one item rather than listing every file
- Output only the list, ready to paste, in a plain code block with no extra text inside it

## Merge request (PR) messages

When asked for an MR or PR message, describe the current branch as if it were merged into its base (the branch it was cut from, `main` unless said otherwise): cover every commit since the merge base, net of changes later reverted on the same branch.

- Markdown, with exactly these sections, in this order:
  - `## Features` -- new user-facing behaviour, as a high-level, bird's-eye list
  - `## Fixes` -- things that were broken and now work, also high-level
  - `## Chore` -- architectural and structural changes (refactors, new shared components, theme variables, toolkit additions, moved code)
- One short bullet per item; group related changes instead of listing files or commits
- No notes, caveats, testing hints or other prose outside the three lists; omit a section's bullets only if it has none (keep the heading)
- Output the message in a single fenced `markdown` code block, ready to paste
