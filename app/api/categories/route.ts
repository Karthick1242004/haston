import { NextResponse } from 'next/server'
import { getCategoryFilters } from '@/lib/categories-server'

export const dynamic = 'force-dynamic'

// Same window as the product catalogue: categories change only from the admin
// tab, which reads its own uncached copy, so a short CDN cache is invisible.
const CATEGORY_CACHE = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300'

export async function GET() {
  try {
    const categories = await getCategoryFilters()
    return NextResponse.json({ categories }, { headers: { 'Cache-Control': CATEGORY_CACHE } })
  } catch (error) {
    console.error('Categories fetch error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
