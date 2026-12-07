import { describe, expect, it } from 'vitest'
import { generateVillage, generateVillageSteps } from './villageGenerator'
import type { FolderView } from '../data/types'

const folders = (n: number): FolderView[] => Array.from({ length: n }, (_, i) => ({
  id: `f${i}`, name: `Folder ${i}`, sizeBytes: (i + 1) * 90 * 1024 ** 2, category: (['document', 'media', 'code', 'archive', 'general'] as const)[i % 5],
})) as unknown as FolderView[]

describe('generateVillageSteps', () => {
  it('yields between plots and ends with exactly the layout generateVillage returns', () => {
    const f = folders(25)
    const it = generateVillageSteps(f)
    let yields = 0
    let r = it.next()
    while (!r.done) { yields++; r = it.next() }
    expect(yields).toBeGreaterThanOrEqual(f.length)
    expect(r.value).toEqual(generateVillage(f))
  })
})
