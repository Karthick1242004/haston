import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth/next'
import { authOptions } from '@/lib/auth'
import { isAdminEmail } from '@/lib/isAdmin'
import { getProductsCollection } from '@/lib/mongodb'
import { slugifyCategory } from '@/lib/categories'
import {
  getCategoriesCollection,
  getCategoryFilters,
  parseCategoryName,
  parseCategoryValue,
} from '@/lib/categories-server'
import { enforceRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import cloudinary from '@/lib/cloudinary'

export const dynamic = 'force-dynamic'

async function requireAdmin() {
  const session = await getServerSession(authOptions)
  if (!(await isAdminEmail(session?.user?.email))) return null
  return session
}

// Uncached twin of /api/categories, so the admin tab sees its own edits at once.
export async function GET() {
  try {
    if (!(await requireAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    return NextResponse.json({ success: true, categories: await getCategoryFilters() })
  } catch (error) {
    console.error('Admin categories fetch error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * Creates a category.
 *   { name: "Kids" }                      -> new main category
 *   { parent: "men", name: "Hoodies" }    -> new subcategory under Men
 */
export async function POST(request: NextRequest) {
  try {
    const session = await requireAdmin()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const limited = await enforceRateLimit(request, RATE_LIMITS.adminWrite, session.user.id)
    if (limited) return limited

    const body = await request.json().catch(() => null)
    const name = parseCategoryName(body?.name)
    if (!name) {
      return NextResponse.json({ error: 'Please enter a category name of up to 40 characters.' }, { status: 400 })
    }
    const value = slugifyCategory(name)
    if (!value) {
      return NextResponse.json({ error: 'The name needs at least one letter or number.' }, { status: 400 })
    }

    const collection = await getCategoriesCollection()
    const now = new Date()

    if (body?.parent === undefined || body?.parent === null || body?.parent === '') {
      const last = await collection.find({}).sort({ order: -1 }).limit(1).toArray()
      try {
        await collection.insertOne({
          value,
          name,
          order: (last[0]?.order ?? -1) + 1,
          subcategories: [],
          createdAt: now,
          updatedAt: now,
        })
      } catch (error: any) {
        if (error?.code === 11000) {
          return NextResponse.json({ error: `A main category called "${name}" already exists.` }, { status: 409 })
        }
        throw error
      }
      return NextResponse.json({ success: true, categories: await getCategoryFilters() })
    }

    const parent = parseCategoryValue(body.parent)
    if (!parent) return NextResponse.json({ error: 'Unknown main category.' }, { status: 400 })

    // The $ne guard makes the duplicate check and the insert one atomic step.
    const result = await collection.updateOne(
      { value: parent, 'subcategories.value': { $ne: value } },
      { $push: { subcategories: { value, name } }, $set: { updatedAt: now } }
    )
    if (result.matchedCount === 0) {
      const parentExists = await collection.countDocuments({ value: parent }, { limit: 1 })
      return parentExists
        ? NextResponse.json({ error: `"${name}" already exists in this category.` }, { status: 409 })
        : NextResponse.json({ error: 'Unknown main category.' }, { status: 404 })
    }
    return NextResponse.json({ success: true, categories: await getCategoryFilters() })
  } catch (error) {
    console.error('Category create error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * Deletes a category.
 *   ?main=men            -> the whole main category
 *   ?main=men&sub=hoodies -> one subcategory
 * Refused while any product still uses it, so no product is left pointing at
 * a category the storefront no longer lists.
 */
export async function DELETE(request: NextRequest) {
  try {
    const session = await requireAdmin()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const limited = await enforceRateLimit(request, RATE_LIMITS.adminWrite, session.user.id)
    if (limited) return limited

    const { searchParams } = new URL(request.url)
    const main = parseCategoryValue(searchParams.get('main'))
    const subParam = searchParams.get('sub')
    const sub = subParam === null ? null : parseCategoryValue(subParam)
    if (!main || (subParam !== null && !sub)) {
      return NextResponse.json({ error: 'Unknown category.' }, { status: 400 })
    }

    const products = await getProductsCollection()
    const inUse = await products.countDocuments(
      sub ? { 'productCategory.main': main, 'productCategory.sub': sub } : { 'productCategory.main': main }
    )
    if (inUse > 0) {
      return NextResponse.json(
        {
          error: `${inUse} product${inUse === 1 ? ' is' : 's are'} still in this category. Move ${
            inUse === 1 ? 'it' : 'them'
          } to another category first, then delete it.`,
        },
        { status: 409 }
      )
    }

    const collection = await getCategoriesCollection()
    const doc = await collection.findOne({ value: main })
    if (!doc) return NextResponse.json({ error: 'Unknown category.' }, { status: 404 })

    const removed = sub ? doc.subcategories.filter((s) => s.value === sub) : doc.subcategories
    if (sub && removed.length === 0) return NextResponse.json({ error: 'Unknown category.' }, { status: 404 })

    if (sub) {
      await collection.updateOne({ value: main }, { $pull: { subcategories: { value: sub } }, $set: { updatedAt: new Date() } })
    } else {
      await collection.deleteOne({ value: main })
    }

    // Size charts belonged only to the deleted categories; clean them up off the request path.
    for (const s of removed) {
      if (s.sizeChart?.publicId) {
        cloudinary.uploader.destroy(s.sizeChart.publicId).catch((error) => {
          console.error('Failed to delete size chart image:', error)
        })
      }
    }

    return NextResponse.json({ success: true, categories: await getCategoryFilters() })
  } catch (error) {
    console.error('Category delete error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
