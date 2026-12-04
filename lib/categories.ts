import type { CategoryFilter } from "@/types/product"

// The catalogue's starting categories. The live list is stored in MongoDB and
// edited from the admin Categories tab; this copy seeds an empty collection and
// is what the storefront renders until /api/categories answers, so the filters
// never flash empty.
export const CATEGORIES: CategoryFilter[] = [
  {
    id: "men",
    name: "Men",
    value: "men",
    subcategories: [
      {
        id: "men-regular",
        name: "Regular Tees",
        value: "regular"
      },
      {
        id: "men-oversized",
        name: "Oversized Tees",
        value: "oversized-tees"
      }
    ]
  },
  {
    id: "women",
    name: "Women",
    value: "women",
    subcategories: [
      {
        id: "women-regular",
        name: "Regular Tees",
        value: "regular"
      },
      {
        id: "women-oversized",
        name: "Oversized Tees",
        value: "oversized-tees"
      },
      {
        id: "women-tank-tops",
        name: "Tank Tops",
        value: "tank-tops"
      }
    ]
  }
]

/** "Oversized Tees" -> "oversized-tees". Stored values are always this shape. */
export const slugifyCategory = (name: string): string =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)

export const getCategoryDisplayName = (
  mainCategory: string,
  subCategory?: string,
  categories: CategoryFilter[] = CATEGORIES
): string => {
  const category = categories.find(cat => cat.value === mainCategory)
  if (!category) return mainCategory

  if (!subCategory) return category.name

  const subcategory = category.subcategories?.find(sub => sub.value === subCategory)
  return subcategory ? `${category.name} - ${subcategory.name}` : `${category.name} - ${subCategory}`
}

export const isValidCategoryCombo = (
  mainCategory: string,
  subCategory: string,
  categories: CategoryFilter[] = CATEGORIES
): boolean => {
  const category = categories.find(cat => cat.value === mainCategory)
  if (!category) return false

  return category.subcategories?.some(sub => sub.value === subCategory) || false
}
