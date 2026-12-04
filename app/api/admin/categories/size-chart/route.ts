import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth/next'
import { authOptions } from '@/lib/auth'
import { isAdminEmail } from '@/lib/isAdmin'
import cloudinary from '@/lib/cloudinary'
import { assertValidImage, UploadValidationError } from '@/lib/upload-validation'
import { enforceRateLimit, enforceRateLimits, IMAGE_UPLOAD_LIMITS, RATE_LIMITS } from '@/lib/rate-limit'
import { getCategoriesCollection, getCategoryFilters, parseCategoryValue } from '@/lib/categories-server'

export const dynamic = 'force-dynamic'

async function findSubcategory(main: string, sub: string) {
  const collection = await getCategoriesCollection()
  const doc = await collection.findOne({ value: main, 'subcategories.value': sub })
  return { collection, current: doc?.subcategories.find((s) => s.value === sub) ?? null }
}

/** Uploads (or replaces) the size chart of one subcategory. Form fields: main, sub, image. */
export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!(await isAdminEmail(session?.user?.email))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Before the body is read: a throttled caller should not get to stream 8 MB first.
    const limited = await enforceRateLimits(request, IMAGE_UPLOAD_LIMITS, session!.user.id)
    if (limited) return limited

    const form = await request.formData()
    const main = parseCategoryValue(form.get('main'))
    const sub = parseCategoryValue(form.get('sub'))
    if (!main || !sub) return NextResponse.json({ error: 'Unknown category.' }, { status: 400 })

    const image = assertValidImage(form.get('image'), 'size chart')

    const { collection, current } = await findSubcategory(main, sub)
    if (!current) return NextResponse.json({ error: 'Unknown category.' }, { status: 404 })

    const buffer = Buffer.from(await image.arrayBuffer())
    const uploaded = await new Promise<{ secure_url: string; public_id: string }>((resolve, reject) => {
      cloudinary.uploader
        .upload_stream({ folder: 'size-charts', resource_type: 'image' }, (error, result) => {
          if (error || !result) reject(error)
          else resolve(result as any)
        })
        .end(buffer)
    })

    const result = await collection.updateOne(
      { value: main, 'subcategories.value': sub },
      {
        $set: {
          'subcategories.$.sizeChart': { url: uploaded.secure_url, publicId: uploaded.public_id },
          updatedAt: new Date(),
        },
      }
    )

    if (result.matchedCount === 0) {
      // The subcategory was deleted while the upload ran; do not leave an orphan behind.
      cloudinary.uploader.destroy(uploaded.public_id).catch(() => {})
      return NextResponse.json({ error: 'Unknown category.' }, { status: 404 })
    }

    if (current.sizeChart?.publicId) {
      cloudinary.uploader.destroy(current.sizeChart.publicId).catch((error) => {
        console.error('Failed to delete replaced size chart:', error)
      })
    }

    return NextResponse.json({ success: true, categories: await getCategoryFilters() })
  } catch (error) {
    if (error instanceof UploadValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Size chart upload error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/** Removes a subcategory's size chart, so its products fall back to the site-wide chart. */
export async function DELETE(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!(await isAdminEmail(session?.user?.email))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const limited = await enforceRateLimit(request, RATE_LIMITS.adminWrite, session!.user.id)
    if (limited) return limited

    const { searchParams } = new URL(request.url)
    const main = parseCategoryValue(searchParams.get('main'))
    const sub = parseCategoryValue(searchParams.get('sub'))
    if (!main || !sub) return NextResponse.json({ error: 'Unknown category.' }, { status: 400 })

    const { collection, current } = await findSubcategory(main, sub)
    if (!current) return NextResponse.json({ error: 'Unknown category.' }, { status: 404 })

    await collection.updateOne(
      { value: main, 'subcategories.value': sub },
      { $unset: { 'subcategories.$.sizeChart': '' }, $set: { updatedAt: new Date() } }
    )

    if (current.sizeChart?.publicId) {
      cloudinary.uploader.destroy(current.sizeChart.publicId).catch((error) => {
        console.error('Failed to delete size chart image:', error)
      })
    }

    return NextResponse.json({ success: true, categories: await getCategoryFilters() })
  } catch (error) {
    console.error('Size chart delete error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
