import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AnimatePresence, motion, useReducedMotion, type Variants } from 'motion/react'
import { Breadcrumb } from './components/Breadcrumb'
import { ChatOverlay } from './components/ChatOverlay'
import { InteriorModal } from './components/InteriorModal'
import { IsometricMap } from './components/IsometricMap'
import type { ActorsHandle } from './components/VillageActors'
import { GlobeView } from './components/GlobeView'
import { explorer } from './data/explorerProvider'
import { DEMO, IS_LIVE } from './data/dataSource'
import { DemoBadge } from './settings/DemoBadge'
import { chat, CHAT_MODE, CHAT_IS_FIXTURE, CHAT_IS_DEMO } from './chat/chatProvider'
import type { ChatClient } from './chat/ChatClient'
import { signOut, useAuth } from './auth/authStore'
import { AuthGate } from './components/AuthGate'
import { DraggableNote } from './components/DraggableNote'
import { LiveVillageNote } from './components/LiveVillageNote'
import { OrbitLoaderDemo } from './components/OrbitLoaderDemo'
import { StartupLoader } from './components/StartupLoader'
import { LoadGate } from './components/LoadGate'
import { SearchBox } from './components/SearchBox'
import { SettingsMenu } from './settings/SettingsMenu'
import { SimulationBar } from './components/SimulationBar'
import { SHOW_TOP_BAR } from './config/ui'
import { useAsync } from './state/useAsync'
import { CapabilitiesContext } from './state/useCapabilities'
import { useExplorerTree } from './state/useExplorerTree'
import { getStorageTree } from './data/mockStorageProvider'
import { useStagedLayout } from './utils/useStagedLayout'
import { perfAdd, perfTime } from './utils/perf'
import type { FileItem, FolderView, TreeIndex } from './data/types'
import { useAssistant } from './state/useAssistant'
import { useMockFileOps } from './state/useMockFileOps'
import { useVillageNavigation, type Point } from './state/useVillageNavigation'

const SPRING = { type: 'spring', stiffness: 320, damping: 22 } as const

// Village-to-village transition. Entering zooms in on the clicked house; going up pulls back.
const villageVariants: Variants = {
  enter: (dir: 'in' | 'out') => ({ opacity: 0, scale: dir === 'in' ? 0.6 : 1.7 }),
  center: { opacity: 1, scale: 1, transition: SPRING },
  exit: (dir: 'in' | 'out') => ({ opacity: 0, scale: dir === 'in' ? 2.6 : 0.6, transition: { duration: 0.3, ease: 'easeIn' } }),
}
const fadeVariants: Variants = {
  enter: { opacity: 0 }, center: { opacity: 1, transition: { duration: 0.15 } }, exit: { opacity: 0, transition: { duration: 0.15 } },
}

// Planet <-> village: the globe flies in, then the village grows out of the same focus point.
const planetVariants: Variants = {
  show: { opacity: 1, scale: 1, transition: { duration: 0.45, ease: 'easeOut' } },
  hide: { opacity: 0, scale: 2.4, transition: { duration: 0.55, ease: 'easeIn' } },
}
const planetFade: Variants = { show: { opacity: 1 }, hide: { opacity: 0 } }
const layerVariants: Variants = {
  enter: { opacity: 0, scale: 0.55 },
  center: { opacity: 1, scale: 1, transition: SPRING },
  exit: { opacity: 0, scale: 0.55, transition: { duration: 0.4, ease: 'easeIn' } },
}

interface OpenHouse { folder: FolderView; origin: Point; fileId?: string }

/** Live mode asks for a sign-in first; mock mode goes straight to the explorer. */
export default function App() {
  return IS_LIVE && !DEMO ? <AuthGate><Loaded /></AuthGate> : <Loaded />
}

const noSubscribe = () => () => {}
/** Bumps whenever a lazily filled tree (live mode) learns something new; constant 0 for the mock tree. */
function useTreeVersion(index: TreeIndex): number {
  return useSyncExternalStore(index.lazy?.subscribe ?? noSubscribe, index.lazy?.version ?? (() => 0))
}
/** `value`, but only after it has stopped changing for `ms` (the globe re-lays out once the tree settles, not on every page). */
function useSettled<T>(value: T, ms: number, maxWaitMs = 2000): T {
  const [v, setV] = useState(value)
  const latest = useRef(value)
  latest.current = value
  const since = useRef<number | null>(null)
  useEffect(() => {
    if (since.current === null) since.current = Date.now()
    // settle after `ms` of quiet, but never wait longer than `maxWaitMs` while changes keep arriving
    const wait = Math.max(0, Math.min(ms, maxWaitMs - (Date.now() - since.current)))
    const t = window.setTimeout(() => { since.current = null; setV(latest.current) }, wait)
    return () => window.clearTimeout(t)
  }, [value, ms, maxWaitMs])
  return v
}

/** Loads the data through the one provider, then shows the explorer. Loading and error states live here. */
function Loaded() {
  const { state, retry } = useExplorerTree(explorer)
  const ready = state.status === 'ready'
  // Keep the startup loader on screen for a moment after the data is ready so it can fade into the explorer.
  const [fading, setFading] = useState(false)
  useEffect(() => {
    if (!ready) return
    setFading(true)
    const t = window.setTimeout(() => setFading(false), 700)
    return () => window.clearTimeout(t)
  }, [ready])
  const loaderDemo = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('loader') : null
  if (state.status === 'error') return <LoadGate state={state} onRetry={retry} />
  return (
    <>
      {ready && <Explorer index={state.index} />}
      {(!ready || fading || loaderDemo === 'startup') && <StartupLoader leaving={ready && loaderDemo !== 'startup'} />}
      {loaderDemo && loaderDemo !== 'startup' && ready && <OrbitLoaderDemo mode={loaderDemo} />}
    </>
  )
}

function Explorer({ index }: { index: TreeIndex }) {
  const version = useTreeVersion(index)
  perfAdd('react.Explorer.render')
  const nav = useVillageNavigation(index, version)
  const auth = useAuth()
  const [notice, setNotice] = useState<string | null>(null)
  const ops = useMockFileOps()
  const reduce = useReducedMotion()
  const { state: capsState } = useAsync(() => explorer.getCapabilities(), 'caps')
  const caps = capsState.status === 'ok' ? capsState.data : null
  const [open, setOpen] = useState<OpenHouse | null>(null)
  const actorsRef = useRef<ActorsHandle | null>(null)

  // The planet is the opening view; it reads the same hierarchy (same ids) as the village.
  const [mode, setMode] = useState<'globe' | 'village'>('globe')
  const settled = useSettled(version, 350)
  // live: follow the index. Check for changes every minute and when the tab regains focus; the button forces it.
  const [refreshState, setRefreshState] = useState<'idle' | 'busy'>('idle')
  const refreshIndex = useCallback(async (force: boolean) => {
    if (!index.lazy) return
    setRefreshState('busy')
    try { await index.lazy.refresh(force) } catch { if (force) setNotice('Could not check for updates just now. Please try again.') }
    finally { setRefreshState('idle') }
  }, [index])
  useEffect(() => {
    if (!index.lazy) return
    const tick = () => { if (!document.hidden) void refreshIndex(false) }
    const timer = window.setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick) }
  }, [index, refreshIndex])
  const storageRoot = useMemo(() => perfTime('layout.getStorageTree', () => getStorageTree(index)), [index, settled])
  const globeLayout = useStagedLayout(storageRoot)
  // bottom edge of the planet's index board (0 = none): the chat panel opens below it
  const [, setBoardBottom] = useState(0)
  const [globeSelected, setGlobeSelected] = useState<string | null>(null)
  // live: the planet shows the first levels at once; a region's own sub-regions are fetched when it is selected
  useEffect(() => { if (globeSelected) void index.lazy?.ensureChildren(globeSelected) }, [index, globeSelected])
  // live: a village's houses are its sub-folders, fetched when the village opens
  useEffect(() => { void index.lazy?.ensureChildren(nav.current.id) }, [index, nav.current.id])
  const [focusKey, setFocusKey] = useState(0)
  // the globe region we left from, so Back restores exactly that folder (a leaf opens its parent's village)
  const leftFrom = useRef<{ regionId: string; villageId: string } | null>(null)

  // Folders as shown: simulated moves and deletes already reflected in counts and sizes.
  const folders = useMemo(() => nav.children.map(ops.applyTo), [nav.children, ops.applyTo])
  const currentFolder = useMemo(() => ops.applyTo(nav.current), [nav.current, ops.applyTo])
  const assistant = useAssistant({ folders, current: currentFolder, ops, actorsRef, chat: IS_LIVE ? chat : undefined })

  // The chat panel is shared by planet and village. Live: it always talks to the real client and, in the village,
  // mirrors progress into the guide's bubble. Sample mode: in the village it runs the simulated organising commands.
  const assistantRef = useRef(assistant)
  assistantRef.current = assistant
  const modeRef = useRef(mode)
  modeRef.current = mode
  const chatClient = useMemo<ChatClient>(() => {
    if (CHAT_MODE !== 'mock') return chat
    return {
      async send(message, _sid, opts) {
        if (modeRef.current !== 'village') return chat.send(message, undefined, opts)
        const onAbort = () => assistantRef.current.stop()
        opts?.signal?.addEventListener('abort', onAbort, { once: true })
        const text = await assistantRef.current.run(message)
        opts?.signal?.removeEventListener('abort', onAbort)
        return text ? { ok: true, output: text, sessionId: 'simulation' } : { ok: false, error: { kind: 'cancelled', message: 'Stopped.' } }
      },
    }
  }, [])
  const chatHooks = useMemo(() => CHAT_MODE === 'mock' ? undefined : {
    onThinking: () => { if (modeRef.current === 'village') assistantRef.current.showThinking() },
    onReply: (t: string) => { if (modeRef.current === 'village') assistantRef.current.showReply(t) },
    onError: (t: string, k: string) => { if (modeRef.current === 'village') assistantRef.current.showError(t, k === 'rate_limited') },
    onIdle: () => { if (modeRef.current === 'village') assistantRef.current.showIdle() },
  }, [])

  // Leaving a village ends whatever the guide was doing there.
  const { reset: resetAssistant } = assistant
  useEffect(() => { resetAssistant() }, [nav.current.id, resetAssistant])

  const openHouse = useCallback((folder: FolderView, origin: Point) => { assistant.hover(null); setOpen({ folder, origin }) }, [assistant])
  const enterHouse = useCallback((folder: FolderView, origin: Point) => {
    if ((folder.childFolderCount ?? 0) === 0) { setOpen({ folder, origin }); return } // nothing to enter: show the interior instead
    setOpen(null)
    nav.enter(folder.id, origin)
  }, [nav])
  const close = useCallback(() => setOpen(null), [])

  // Search result -> the village that holds the file's folder, with that folder's interior open on the file.
  const openFileFromSearch = useCallback(async (file: FileItem) => {
    if (index.lazy) {
      // live: the folder (and the file's page of files) may not be loaded yet
      try {
        await index.lazy.ensureFolder(file.folderId)
        await index.lazy.ensureFiles(file.folderId)
        index.lazy.pinFile(file)
      } catch { setNotice('Could not open that folder just now. Please try again.'); return }
    }
    const folder = index.getFolder(file.folderId)
    const path = index.getPath(file.folderId)
    if (!folder || !path) { setNotice('That folder is not in the index any more.'); return }
    nav.jumpTo(path.length > 1 ? path[path.length - 2] : file.folderId)
    setMode('village')
    setOpen({ folder, origin: { x: window.innerWidth / 2, y: window.innerHeight / 2 }, fileId: file.id })
  }, [index, nav])

  // Planet -> village: open the existing village for the chosen folder id. A folder with no sub-folders
  // has no village of its own, so its parent's village opens instead.
  const enterVillageFromGlobe = useCallback((id: string) => {
    const f = index.getFolder(id)
    const path = index.getPath(id)
    const target = f && (f.childFolderCount ?? 0) === 0 && path && path.length > 1 ? path[path.length - 2] : id
    setOpen(null)
    leftFrom.current = { regionId: id, villageId: target }
    nav.jumpTo(target)
    setMode('village')
  }, [nav])
  // Village -> planet: come back with the folder we were in selected on the globe.
  const backToGlobe = useCallback(() => {
    setOpen(null)
    assistant.reset()
    const here = nav.current.id
    const from = leftFrom.current
    const id = from && from.villageId === here ? from.regionId : here
    setGlobeSelected(index.getRoot().id === id ? null : id)
    setFocusKey(k => k + 1)
    setMode('globe')
  }, [nav, assistant])

  const originPoint = nav.transition.dir === 'in' && nav.transition.origin ? nav.transition.origin : { x: window.innerWidth / 2, y: window.innerHeight / 2 }
  // the room shows the tree's current view of the folder (its files may still be arriving in live mode)
  const openBase = open ? (index.getFolder(open.folder.id) ?? open.folder) : null
  const openFolder = openBase ? ops.applyTo(openBase) : null
  const openId = open?.folder.id
  useEffect(() => { if (openId) void index.lazy?.ensureFiles(openId) }, [index, openId])
  const openLoad = openId ? index.lazy?.state(openId) : undefined
  const hereLoad = index.lazy?.state(nav.current.id)
  useEffect(() => { if (!notice) return; const t = window.setTimeout(() => setNotice(null), 5000); return () => window.clearTimeout(t) }, [notice])

  return (
    <CapabilitiesContext.Provider value={caps}>
    <div className="flex h-full w-full flex-col overflow-clip" style={{ background: '#05172c' }}>
    {SHOW_TOP_BAR && <SimulationBar
      isSample={index.meta.source === 'mock'}
      live={IS_LIVE ? { indexedAt: index.indexedAt, refreshing: refreshState === 'busy', onRefresh: () => { void refreshIndex(true) }, email: auth.status === 'signedIn' ? auth.email : undefined, onSignOut: () => { void signOut() } } : undefined}
      canReset={ops.isDirty} onReset={ops.reset}
    >
      <SearchBox onPick={openFileFromSearch} />
    </SimulationBar>}
    <div className="relative min-h-0 flex-1 overflow-clip">
      <motion.div
        className="absolute inset-0"
        variants={reduce ? planetFade : planetVariants}
        initial={false}
        animate={mode === 'globe' ? 'show' : 'hide'}
        style={{ pointerEvents: mode === 'globe' ? 'auto' : 'none', visibility: undefined }}
      >
        <GlobeView
          layout={globeLayout}
          root={storageRoot}
          index={index}
          selectedId={globeSelected}
          onSelect={setGlobeSelected}
          onEnterVillage={enterVillageFromGlobe}
          active={mode === 'globe'}
          onBoardBottom={setBoardBottom}
          focusKey={focusKey}
        />
      </motion.div>

      <AnimatePresence>
        {mode === 'village' && (
          <motion.div key="village-layer" className="absolute inset-0" variants={reduce ? fadeVariants : layerVariants} initial="enter" animate="center" exit="exit">
      <AnimatePresence mode="wait" custom={nav.transition.dir} initial={false}>
        <motion.div
          key={nav.current.id}
          custom={nav.transition.dir}
          variants={reduce ? fadeVariants : villageVariants}
          initial="enter" animate="center" exit="exit"
          className="absolute inset-0"
          style={{ transformOrigin: `${originPoint.x}px ${originPoint.y}px` }}
        >
          <IsometricMap
            folders={folders}
            onOpenHouse={openHouse}
            onEnterHouse={enterHouse}
            onHoverHouse={assistant.hover}
            actorsRef={actorsRef}
            bubble={assistant.bubble}
            mood={assistant.mood}
            arrival={assistant.arrival}
          />
        </motion.div>
      </AnimatePresence>

      {mode === 'village' && <Breadcrumb
        crumbs={nav.crumbs}
        onGoTo={i => { setOpen(null); nav.goTo(i) }}
        onPlanet={backToGlobe}
        subtitle={`${hereLoad && nav.children.length === 0 && (hereLoad.children === 'loading' || hereLoad.children === 'idle' || hereLoad.children === 'error') && hereLoad.childrenTotal > 0 ? (hereLoad.children === 'error' ? 'folders not loaded' : 'loading folders…') : `${nav.children.length} ${nav.children.length === 1 ? 'folder' : 'folders'}`} · ${DEMO ? 'demo data (read-only)' : IS_LIVE ? 'from your index (read-only)' : 'sample data (simulation)'}`}
      />}
      {index.lazy && hereLoad && (
        <DraggableNote className="absolute bottom-24 left-3 z-20 sm:bottom-auto sm:left-4 sm:top-[120px]">
          <LiveVillageNote folder={nav.current} load={hereLoad} onMore={() => void index.lazy?.moreChildren(nav.current.id)} onRetry={() => void index.lazy?.ensureChildren(nav.current.id)} />
        </DraggableNote>
      )}

      <AnimatePresence>
        {openFolder && open && (
          <InteriorModal
            key={`${openFolder.id}:${open.fileId ?? ''}`}
            initialFileId={open.fileId}
            previewIds={ops.renamedIds}
            folder={openFolder}
            origin={open.origin}
            files={ops.visibleFiles(openFolder)}
            trashed={ops.trashedFiles(openFolder)}
            canEnter={(openFolder.childFolderCount ?? 0) > 0}
            paging={index.lazy && openLoad ? { load: openLoad, onMore: () => void index.lazy?.moreFiles(openFolder.id) } : undefined}
            onClose={close}
            onEnter={() => enterHouse(openFolder, open.origin)}
            onRename={ops.renameFile}
            onDelete={ops.deleteFile}
            onRestore={ops.restoreFile}
          />
        )}
      </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    <ChatOverlay top={mode === 'globe' ? 16 : undefined} client={chatClient} mode={CHAT_MODE} fixture={CHAT_IS_FIXTURE} demo={CHAT_IS_DEMO} hooks={chatHooks} />
    <SettingsMenu index={index} />
    {DEMO && <DemoBadge />}
    {notice && (
      <div role="alert" className={`fixed left-1/2 ${SHOW_TOP_BAR ? 'top-14' : 'top-4'} z-[90] -translate-x-1/2 rounded-full px-4 py-1.5 text-sm font-bold shadow-lg`} style={{ background: 'linear-gradient(#fbf1d6, #f1e0b4)', border: '2px solid #c9a766', color: '#4a3417' }}>{notice}</div>
    )}
    </div>
    </div>
    </CapabilitiesContext.Provider>
  )
}
