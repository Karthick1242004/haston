import type { Collection } from 'mongodb'
import { getDatabase } from '@/lib/mongodb'
import { CATEGORIES } from '@/lib/categories'
import type { CategoryFilter } from '@/types/product'

/**
 * One document per main category, with its subcategories embedded:
 *
 *   { value: 'men', name: 'Men', order: 0,
 *     subcategories: [{ value: 'hoodies', name: 'Hoodies',
 *                       sizeChart?: { url, publicId } }] }
 *
 * Embedded because the whole tree is always read at once and is tiny, and
 * because `$push` guarded by `$ne` makes adding a subcategory atomic with its
 * duplicate check.
 */
export interface StoredSubcategory {
  value: string
  name: string
  sizeChart?: { url: string; publicId: string }
}

export interface StoredCategory {
  value: string
  name: string
  order: number
  subcategories: StoredSubcategory[]
  createdAt: Date
  updatedAt: Date
}

let indexReady: Promise<unknown> | null = null

export async function getCategoriesCollection(): Promise<Collection<StoredCategory>> {
  const db = await getDatabase()
  const collection = db.collection<StoredCategory>('categories')
  if (!indexReady) {
    indexReady = collection.createIndex({ value: 1 }, { unique: true }).catch((error) => {
      indexReady = null
      throw error
    })
  }
  await indexReady
  return collection
}

/**
 * Writes the built-in categories into an empty collection. Upserts keyed on
 * `value` with $setOnInsert, so two instances seeding at once cannot create
 * duplicates or overwrite an admin's later edits.
 */
async function seedDefaults(collection: Collection<StoredCategory>) {
  const now = new Date()
  await collection.bulkWrite(
    CATEGORIES.map((cat, index) => ({
      updateOne: {
        filter: { value: cat.value },
        update: {
          $setOnInsert: {
            value: cat.value,
            name: cat.name,
            order: index,
            subcategories: (cat.subcategories || []).map((sub) => ({ value: sub.value, name: sub.name })),
            createdAt: now,
            updatedAt: now,
          },
        },
        upsert: true,
      },
    }))
  )
}

export async function getStoredCategories(): Promise<StoredCategory[]> {
  const collection = await getCategoriesCollection()
  let docs = await collection.find({}).sort({ order: 1, createdAt: 1 }).toArray()
  if (docs.length === 0) {
    await seedDefaults(collection)
    docs = await collection.find({}).sort({ order: 1, createdAt: 1 }).toArray()
  }
  return docs
}

/** The storefront shape: Cloudinary public ids stay on the server. */
export function toCategoryFilters(docs: StoredCategory[]): CategoryFilter[] {
  return docs.map((doc) => ({
    id: doc.value,
    name: doc.name,
    value: doc.value,
    subcategories: (doc.subcategories || []).map((sub) => ({
      id: `${doc.value}-${sub.value}`,
      name: sub.name,
      value: sub.value,
      ...(sub.sizeChart?.url ? { sizeChart: sub.sizeChart.url } : {}),
    })),
  }))
}

export async function getCategoryFilters(): Promise<CategoryFilter[]> {
  return toCategoryFilters(await getStoredCategories())
}

/** True when `sub` exists under `main` in the live category list. */
export async function categoryComboExists(main: string, sub: string): Promise<boolean> {
  const docs = await getStoredCategories()
  return docs.some((doc) => doc.value === main && doc.subcategories?.some((s) => s.value === sub))
}

/** Accepts only a non-empty display name of sane length; returns it trimmed. */
export function parseCategoryName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim().replace(/\s+/g, ' ')
  if (name.length === 0 || name.length > 40) return null
  return name
}

/** Accepts only an existing-style slug, so a body value can never be a Mongo operator. */
export function parseCategoryValue(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 48 ? value : null
}
