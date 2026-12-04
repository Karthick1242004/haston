import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth/next'
import { authOptions } from '@/lib/auth'
import { ObjectId } from 'mongodb'
import { getProductsCollection } from '@/lib/mongodb'
import cloudinary from '@/lib/cloudinary'
import { isAdminEmail } from '@/lib/isAdmin'
import { assertValidImages, UploadValidationError } from '@/lib/upload-validation'
import { parseStockInput } from '@/lib/stock'
import { revalidatePath } from 'next/cache'
import { deleteImagesFromCloudinary, getRemovedImages } from '@/lib/cloudinary-utils'
import { enforceRateLimit, enforceRateLimits, IMAGE_UPLOAD_LIMITS, RATE_LIMITS } from '@/lib/rate-limit'
import { categoryComboExists } from '@/lib/categories-server'

export const dynamic = 'force-dynamic'

export async function DELETE(request: NextRequest, { params }: { params: { id: string }}) {
  try {
    const session = await getServerSession(authOptions)
    if (!await isAdminEmail(session?.user?.email)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    if (!ObjectId.isValid(params.id)) {
      return NextResponse.json({ error: 'Invalid product ID' }, { status: 400 })
    }

    const collection = await getProductsCollection()

    // First, get the product to retrieve its images for cleanup
    const product = await collection.findOne({ _id: new ObjectId(params.id) })
    if (!product) return NextResponse.json({ error: 'Product not found' }, { status: 404 })

    // Delete the product from database
    const res = await collection.deleteOne({ _id: new ObjectId(params.id) })
    if (res.deletedCount === 0) return NextResponse.json({ error: 'Failed to delete product' }, { status: 500 })

    revalidatePath('/api/products')

    // Clean up images from Cloudinary
    const imagesToDelete: string[] = []
    if (product.images && Array.isArray(product.images)) {
      imagesToDelete.push(...product.images)
    }
    if (product.lookImages && Array.isArray(product.lookImages)) {
      imagesToDelete.push(...product.lookImages)
    }
    
    // Remove duplicates
    const uniqueImages = [...new Set(imagesToDelete)]
    
    if (uniqueImages.length > 0) {
      // Delete images from Cloudinary (async, don't wait for completion)
      deleteImagesFromCloudinary(uniqueImages).catch(error => {
        console.error('Error cleaning up images for deleted product:', error)
      })
    }

    return NextResponse.json({ success: true })
  } catch(err) {
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    console.error(err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest, { params }: { params: { id: string }}) {
  try {
    const session = await getServerSession(authOptions)
    if (!await isAdminEmail(session?.user?.email)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const writeLimited = await enforceRateLimit(request, RATE_LIMITS.adminWrite, session!.user.id)
    if (writeLimited) return writeLimited

    if (!ObjectId.isValid(params.id)) {
      return NextResponse.json({ error: 'Invalid product ID' }, { status: 400 })
    }

    const collection = await getProductsCollection()

    // Get existing product to compare images for cleanup
    const existingProduct = await collection.findOne({ _id: new ObjectId(params.id) })
    if (!existingProduct) return NextResponse.json({ error: 'Product not found' }, { status: 404 })

    const form = await request.formData()
    const updateDoc: any = {}
    let isLookFlag = false
    let mainCategory = null
    let subCategory = null
    
    // Allowlist, not a denylist: any key not named here used to land in $set,
    // which let an arbitrary form field overwrite `rating`, `reviews`, `stock`
    // or `createdAt` on the product document.
    const EDITABLE_TEXT_FIELDS = ['name', 'description', 'deliveryDays', 'category']

    for (const field of EDITABLE_TEXT_FIELDS) {
      if (form.has(field)) updateDoc[field] = String(form.get(field))
    }

    if (form.has('isLook')) isLookFlag = form.get('isLook') === 'true'
    if (form.has('mainCategory')) mainCategory = form.get('mainCategory') as string
    if (form.has('subCategory')) subCategory = form.get('subCategory') as string

    if (form.has('price')) {
      const price = parseFloat(form.get('price') as string)
      if (!Number.isFinite(price) || price < 0) {
        return NextResponse.json({ error: 'Price must be a non-negative number' }, { status: 400 })
      }
      updateDoc.price = price
    }

    if (form.has('stock')) {
      const stockValue = parseStockInput(form.get('stock'))
      if (stockValue === null) {
        return NextResponse.json({ error: 'Stock must be a whole number of 0 or more' }, { status: 400 })
      }
      updateDoc.stock = stockValue
    }

    if (form.has('sizes')) {
      updateDoc.sizes = (form.get('sizes') as string).split(',').map(s=>s.trim()).filter(Boolean)
    }

    // Parse and update colors
    if (form.has('colors')) {
      try {
        const parsedColors = JSON.parse(form.get('colors') as string)
        if (Array.isArray(parsedColors) && parsedColors.length > 0) {
          updateDoc.colors = parsedColors
        }
      } catch (e) {
        console.warn('Failed to parse colors during update')
      }
    }

    // Parse and update badges
    if (form.has('badges')) {
      try {
        const parsedBadges = JSON.parse(form.get('badges') as string)
        if (Array.isArray(parsedBadges)) {
          updateDoc.badges = parsedBadges
        }
      } catch (e) {
        console.warn('Failed to parse badges during update')
      }
    }

    // Parse and update specifications
    if (form.has('specifications')) {
      try {
        const parsedSpecs = JSON.parse(form.get('specifications') as string)
        if (parsedSpecs && typeof parsedSpecs === 'object') {
          updateDoc.specifications = parsedSpecs
        }
      } catch (e) {
        console.warn('Failed to parse specifications during update')
      }
    }

    // Parse and update discount data
    if (form.has('hasDiscount')) {
      const hasDiscount = form.get('hasDiscount') === 'true'
      updateDoc.hasDiscount = hasDiscount
      
      if (hasDiscount) {
        if (form.has('discountPercentage')) {
          const pct = parseFloat(form.get('discountPercentage') as string)
          if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
            return NextResponse.json({ error: 'Discount percentage must be between 1 and 100' }, { status: 400 })
          }
          updateDoc.discountPercentage = pct
        }
        if (form.has('originalPrice')) {
          const original = parseFloat(form.get('originalPrice') as string)
          if (!Number.isFinite(original) || original < 0) {
            return NextResponse.json({ error: 'Original price must be a non-negative number' }, { status: 400 })
          }
          updateDoc.originalPrice = original
        }
      } else {
        // Remove discount fields if discount is disabled
        updateDoc.discountPercentage = null
        updateDoc.originalPrice = null
      }
    }

    // Handle product category update
    if (mainCategory && subCategory && mainCategory !== 'none' && subCategory !== 'none') {
      if (!(await categoryComboExists(mainCategory, subCategory))) {
        return NextResponse.json({ error: 'That category no longer exists. Please pick another.' }, { status: 400 })
      }
      updateDoc.productCategory = {
        main: mainCategory,
        sub: subCategory
      }
    } else if (mainCategory === 'none' || subCategory === 'none' || mainCategory === '' || subCategory === '') {
      // Remove category if either is 'none' or empty
      updateDoc.productCategory = null
    }
    
    // Handle images and cleanup
    let finalImages: string[] = []
    if (form.has('existingImages')) {
      try {
        finalImages = JSON.parse(form.get('existingImages') as string)
      } catch {}
    }

    const imageFiles = assertValidImages(form.getAll('images'))
    if (imageFiles.length) {
      // Only edits that add photos spend the upload budget; text-only edits do not.
      const uploadLimited = await enforceRateLimits(request, IMAGE_UPLOAD_LIMITS, session!.user.id)
      if (uploadLimited) return uploadLimited

      const urls: string[] = []
      for (const f of imageFiles) {
        const buf = Buffer.from(await f.arrayBuffer())
        const uploaded = await new Promise<{ secure_url:string }>((resolve,reject)=>{
          cloudinary.uploader.upload_stream({ folder:'products' }, (e,r)=>{ if(e||!r) reject(e); else resolve(r as any) }).end(buf)
        })
        urls.push(uploaded.secure_url)
      }
      finalImages = [...finalImages, ...urls]
    }
    
    // Identify removed images for cleanup
    const oldImages = existingProduct.images || []
    const removedImages = getRemovedImages(oldImages, finalImages)
    
    if (finalImages.length) {
      updateDoc.image = finalImages[0]
      updateDoc.images = finalImages
    }
    if (isLookFlag!==undefined) updateDoc.isLook = isLookFlag
    if (isLookFlag) updateDoc.lookImages = finalImages
    updateDoc.updatedAt = new Date()
    
    // Update the product
    await collection.updateOne({ _id: new ObjectId(params.id) }, { $set: updateDoc })

    // Drop the cached catalogue so edits appear immediately.
    revalidatePath('/api/products')

    // Clean up removed images from Cloudinary (async, don't block response)
    if (removedImages.length > 0) {
      deleteImagesFromCloudinary(removedImages).catch(error => {
        console.error('Error cleaning up removed images:', error)
      })
    }
    
    return NextResponse.json({ success: true })
  } catch(err) {
    if (err instanceof UploadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    console.error(err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
} 