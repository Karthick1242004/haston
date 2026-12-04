import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth/next'
import { authOptions } from '@/lib/auth'
import clientPromise, { getDatabase } from '@/lib/mongodb'
import cloudinary from '@/lib/cloudinary'
import { isAdminEmail } from '@/lib/isAdmin'
import { assertValidImages, UploadValidationError } from '@/lib/upload-validation'
import { parseStockInput } from '@/lib/stock'
import { revalidatePath } from 'next/cache'
import { enforceRateLimits, IMAGE_UPLOAD_LIMITS } from '@/lib/rate-limit'
import { categoryComboExists } from '@/lib/categories-server'

// Force dynamic rendering
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!await isAdminEmail(session?.user?.email)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Every create carries images, so the upload budget applies before the body is read.
    const limited = await enforceRateLimits(request, IMAGE_UPLOAD_LIMITS, session!.user.id)
    if (limited) return limited

    const form = await request.formData()
    const name = form.get('name') as string | null
    const price = form.get('price') as string | null
    const description = form.get('description') as string | null
    const sizes = form.get('sizes') as string | null // comma-separated
    const deliveryDays = form.get('deliveryDays') as string | null
    const isLookFlag = form.get('isLook') === 'true'
    const mainCategory = form.get('mainCategory') as string | null
    const subCategory = form.get('subCategory') as string | null

    if (!name || !price || !description || !sizes) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    const sizeArray = sizes.split(',').map(s => s.trim()).filter(Boolean)
    const rawImages = form.getAll('images')

    if (rawImages.length === 0) {
      return NextResponse.json({ error: 'At least one image is required' }, { status: 400 })
    }

    const imageFiles = assertValidImages(rawImages)

    if (mainCategory && subCategory && !(await categoryComboExists(mainCategory, subCategory))) {
      return NextResponse.json({ error: 'That category no longer exists. Please pick another.' }, { status: 400 })
    }

    // Parse optional form data
    let colors = ['Default']
    let badges = []
    let specifications = null
    let hasDiscount = false
    let discountPercentage = null
    let originalPrice = null

    // Parse colors
    if (form.has('colors')) {
      try {
        const parsedColors = JSON.parse(form.get('colors') as string)
        if (Array.isArray(parsedColors) && parsedColors.length > 0) {
          colors = parsedColors
        }
      } catch (e) {
        console.warn('Failed to parse colors, using default')
      }
    }

    // Parse badges
    if (form.has('badges')) {
      try {
        const parsedBadges = JSON.parse(form.get('badges') as string)
        if (Array.isArray(parsedBadges)) {
          badges = parsedBadges
        }
      } catch (e) {
        console.warn('Failed to parse badges, using empty array')
      }
    }

    // Parse specifications
    if (form.has('specifications')) {
      try {
        const parsedSpecs = JSON.parse(form.get('specifications') as string)
        if (parsedSpecs && typeof parsedSpecs === 'object') {
          specifications = parsedSpecs
        }
      } catch (e) {
        console.warn('Failed to parse specifications, using null')
      }
    }

    // Parse discount data
    if (form.has('hasDiscount') && form.get('hasDiscount') === 'true') {
      hasDiscount = true
      if (form.has('discountPercentage')) {
        discountPercentage = parseFloat(form.get('discountPercentage') as string)
      }
      if (form.has('originalPrice')) {
        originalPrice = parseFloat(form.get('originalPrice') as string)
      }
    }

    // Upload images sequentially (could parallelize)
    const imageUrls: string[] = []
    for (const file of imageFiles) {
      const arrayBuffer = await file.arrayBuffer()
      const buffer = Buffer.from(arrayBuffer)
      const uploadRes = await new Promise<{ secure_url: string }>((resolve, reject) => {
        cloudinary.uploader.upload_stream({ folder: 'products' }, (error, result) => {
          if (error || !result) {
            reject(error)
          } else {
            resolve(result as any)
          }
        }).end(buffer)
      })
      imageUrls.push(uploadRes.secure_url)
    }

    // Store product in MongoDB
    const db = await getDatabase()
    const products = db.collection('products')
    const now = new Date()
    // Build product category object
    let productCategory = null
    if (mainCategory && subCategory) {
      productCategory = {
        main: mainCategory,
        sub: subCategory
      }
    }

    // Defaults to 0 rather than a fake number: an unset stock should read as
    // "none available", not as unlimited supply.
    const stockValue = form.has('stock') ? parseStockInput(form.get('stock')) : 0
    if (stockValue === null) {
      return NextResponse.json({ error: 'Stock must be a whole number of 0 or more' }, { status: 400 })
    }

    const parsedPrice = parseFloat(price)
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      return NextResponse.json({ error: 'Price must be a non-negative number' }, { status: 400 })
    }

    if (hasDiscount) {
      if (discountPercentage === null || !Number.isFinite(discountPercentage) || discountPercentage <= 0 || discountPercentage > 100) {
        return NextResponse.json({ error: 'Discount percentage must be between 1 and 100' }, { status: 400 })
      }
      if (originalPrice === null || !Number.isFinite(originalPrice) || originalPrice < 0) {
        return NextResponse.json({ error: 'Original price must be a non-negative number' }, { status: 400 })
      }
    }

    const productDoc:any = {
      name,
      price: parsedPrice,
      description,
      sizes: sizeArray,
      deliveryDays: deliveryDays || '2-3 days',
      image: imageUrls[0],
      images: imageUrls,
      colors: colors,
      rating: 0,
      stock: stockValue,
      category: "Fashion", // Keep legacy field for backward compatibility
      productCategory, // New structured category
      createdAt: now,
      updatedAt: now,
    }

    if (isLookFlag) {
      productDoc.isLook = true
      productDoc.lookImages = imageUrls
    }

    if (hasDiscount) {
      productDoc.hasDiscount = true
      productDoc.discountPercentage = discountPercentage
      productDoc.originalPrice = originalPrice
    }

    if (specifications) {
      productDoc.specifications = specifications
    }

    if (badges.length > 0) {
      productDoc.badges = badges
    }

    const insertRes = await products.insertOne(productDoc)

    // Drop the cached catalogue so the new product appears immediately.
    revalidatePath('/api/products')

    return NextResponse.json({ success: true, id: insertRes.insertedId, product: productDoc })
  } catch (error) {
    if (error instanceof UploadValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Product creation error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
} 