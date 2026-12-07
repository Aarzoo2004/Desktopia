import type { Crumb } from './explorerService'
import type { FolderView } from './types'

/**
 * The location trail, in the shape of ExplorerService.getBreadcrumb(): [drive, ...folders from the first level down].
 * It never contains "This PC" and never lists a drive's root folder as its own crumb (the drive crumb stands for it).
 *
 * It is built locally from the loaded tree today. To use the live service instead, replace this function with a
 * call to getBreadcrumb(id): `crumbsToPath` below already turns its answer into the navigation path.
 */
export function buildCrumbs(id: string, folder: (id: string) => FolderView | undefined, parentOf: (id: string) => string | undefined): Crumb[] {
  const chain: FolderView[] = []
  for (let f = folder(id); f; f = parentOf(f.id) ? folder(parentOf(f.id)!) : undefined) chain.unshift(f)
  const out: Crumb[] = []
  for (const f of chain) {
    if (f.drive) out.push({ id: f.drive.id, name: f.name, kind: 'drive' })
    else if (f.depth >= 0) out.push({ id: f.id, name: f.name, kind: 'folder' })
  }
  return out
}

/** Crumbs (drive first) -> ids to open, with the UI's own "This PC" in front. A drive crumb opens its root folder. */
export function crumbsToPath(crumbs: Crumb[], pcId: string, rootFolderOfDrive: (driveId: string) => string | undefined): string[] {
  const ids = crumbs.map(c => (c.kind === 'drive' ? rootFolderOfDrive(c.id) : c.id)).filter((x): x is string => !!x)
  return [pcId, ...ids]
}
