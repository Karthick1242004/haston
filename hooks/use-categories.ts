"use client"

import useSWR from "swr"
import { CATEGORIES } from "@/lib/categories"
import type { CategoryFilter } from "@/types/product"

export const PUBLIC_CATEGORIES_URL = "/api/categories"
export const ADMIN_CATEGORIES_URL = "/api/admin/categories"

const fetcher = (url: string) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error("Failed to load categories")
    return r.json()
  })

/**
 * The live category tree. Admin screens pass `admin: true` to read the
 * uncached endpoint, so a category added in the Categories tab shows up in the
 * product form straight away; the storefront reads the CDN-cached one.
 */
export function useCategories({ admin = false }: { admin?: boolean } = {}) {
  const { data, error, isLoading, mutate } = useSWR<{ categories: CategoryFilter[] }>(
    admin ? ADMIN_CATEGORIES_URL : PUBLIC_CATEGORIES_URL,
    fetcher,
    { revalidateOnFocus: false }
  )

  return {
    categories: data?.categories ?? CATEGORIES,
    isLoading,
    error,
    mutate,
  }
}
