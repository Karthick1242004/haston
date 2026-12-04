"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useCategories } from "@/hooks/use-categories";
import { SkeletonBox, SkeletonRegion } from "@/components/ui/skeletons";
import { Trash2, Upload, Ruler, Loader2 } from "lucide-react";
import type { CategoryFilter } from "@/types/product";

const NEW_MAIN = "__new_main__";

export default function CategoriesManager() {
  const { categories, isLoading, mutate } = useCategories({ admin: true });
  const { toast } = useToast();

  const [parent, setParent] = useState<string>(NEW_MAIN);
  const [name, setName] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  // "main/sub" of the row whose chart is uploading, so only that row shows a spinner.
  const [busyRow, setBusyRow] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<{ main: string; sub: string } | null>(null);

  // Every route answers with the fresh tree, so it replaces the cache directly.
  const applyResult = async (res: Response, success: string) => {
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      mutate({ categories: data.categories as CategoryFilter[] }, { revalidate: false });
      toast({ title: "Done", description: success });
      return true;
    }
    toast({
      title: "Could not save",
      description: data.error || "Something went wrong. Please try again.",
      variant: "destructive",
    });
    return false;
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setIsSubmitting(true);
    try {
      const res = await fetch("/api/admin/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parent === NEW_MAIN ? { name } : { parent, name }),
      });
      const parentName = categories.find((c) => c.value === parent)?.name;
      if (
        await applyResult(
          res,
          parent === NEW_MAIN ? `"${name.trim()}" added.` : `"${name.trim()}" added under ${parentName}.`
        )
      ) {
        setName("");
      }
    } catch {
      toast({ title: "Could not save", description: "Network error. Please try again.", variant: "destructive" });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (main: CategoryFilter, sub?: { value: string; name: string }) => {
    const label = sub ? `${main.name} › ${sub.name}` : main.name;
    const extra = !sub && main.subcategories?.length ? " and all of its subcategories" : "";
    if (!confirm(`Delete "${label}"${extra}? This cannot be undone.`)) return;
    const params = new URLSearchParams({ main: main.value, ...(sub ? { sub: sub.value } : {}) });
    try {
      const res = await fetch(`/api/admin/categories?${params}`, { method: "DELETE" });
      await applyResult(res, `"${label}" deleted.`);
    } catch {
      toast({ title: "Could not delete", description: "Network error. Please try again.", variant: "destructive" });
    }
  };

  const pickChart = (main: string, sub: string) => {
    uploadTarget.current = { main, sub };
    fileInputRef.current?.click();
  };

  const handleChartFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const target = uploadTarget.current;
    e.target.value = "";
    if (!file || !target) return;
    if (file.size > 8 * 1024 * 1024) {
      toast({ title: "Image too large", description: "Size charts must be 8 MB or smaller.", variant: "destructive" });
      return;
    }
    const form = new FormData();
    form.append("main", target.main);
    form.append("sub", target.sub);
    form.append("image", file);
    setBusyRow(`${target.main}/${target.sub}`);
    try {
      const res = await fetch("/api/admin/categories/size-chart", { method: "POST", body: form });
      await applyResult(res, "Size chart saved. Customers will see it on these products.");
    } catch {
      toast({ title: "Upload failed", description: "Network error. Please try again.", variant: "destructive" });
    } finally {
      setBusyRow(null);
    }
  };

  const removeChart = async (main: CategoryFilter, sub: { value: string; name: string }) => {
    if (!confirm(`Remove the size chart from "${main.name} › ${sub.name}"? Its products will show the site-wide chart.`)) return;
    const params = new URLSearchParams({ main: main.value, sub: sub.value });
    try {
      const res = await fetch(`/api/admin/categories/size-chart?${params}`, { method: "DELETE" });
      await applyResult(res, "Size chart removed.");
    } catch {
      toast({ title: "Could not remove", description: "Network error. Please try again.", variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/avif"
        className="hidden"
        onChange={handleChartFile}
      />

      <div className="bg-white p-6 rounded-xl border border-gray-200">
        <h2 className="text-xl font-bold text-blue-950 mb-1">Add a Category</h2>
        <p className="text-sm text-gray-600 mb-4 max-w-2xl">
          Add a main category (like Men or Women) or a subcategory inside one (like Hoodies under Men).
          New subcategories appear in the product form and in the shop filters.
        </p>
        <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-[220px_1fr_auto] gap-4 items-end max-w-3xl">
          <div className="space-y-2">
            <Label>Add as</Label>
            <Select value={parent} onValueChange={setParent}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NEW_MAIN}>New main category</SelectItem>
                {categories.map((cat) => (
                  <SelectItem key={cat.value} value={cat.value}>
                    Subcategory of {cat.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="category-name">Name</Label>
            <Input
              id="category-name"
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
              placeholder={parent === NEW_MAIN ? "e.g. Kids" : "e.g. Hoodies"}
              required
            />
          </div>
          <Button type="submit" className="bg-blue-950 hover:bg-blue-800" disabled={isSubmitting || !name.trim()}>
            {isSubmitting ? "Adding…" : "Add"}
          </Button>
        </form>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-200 bg-gray-50">
          <h3 className="font-semibold text-gray-800">Categories and Size Charts</h3>
          <p className="text-xs text-gray-500 mt-1">
            A subcategory&apos;s size chart opens when a customer taps &ldquo;size chart&rdquo; on one of its products.
            Without one, customers see the site-wide chart.
          </p>
        </div>

        {isLoading ? (
          <SkeletonRegion label="Loading categories" className="divide-y divide-gray-100">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="flex items-center justify-between px-4 py-4">
                <SkeletonBox className="h-4 w-40" />
                <SkeletonBox className="h-8 w-32 rounded-md" />
              </div>
            ))}
          </SkeletonRegion>
        ) : (
          <div className="divide-y divide-gray-200">
            {categories.map((main) => (
              <div key={main.value} className="p-4">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-lg font-semibold text-blue-950">{main.name}</h4>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-red-600 hover:text-red-700 hover:bg-red-50"
                    onClick={() => handleDelete(main)}
                    aria-label={`Delete ${main.name}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>

                {(main.subcategories || []).length === 0 ? (
                  <p className="text-sm text-gray-500 pl-1">
                    No subcategories yet. Add one above so products can be placed here.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {(main.subcategories || []).map((sub) => {
                      const rowKey = `${main.value}/${sub.value}`;
                      return (
                        <li
                          key={rowKey}
                          className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between rounded-lg border border-gray-100 px-3 py-2"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            {sub.sizeChart ? (
                              <a href={sub.sizeChart} target="_blank" rel="noreferrer" className="shrink-0">
                                <Image
                                  src={sub.sizeChart}
                                  alt={`${main.name} ${sub.name} size chart`}
                                  width={64}
                                  height={46}
                                  className="h-[46px] w-16 rounded object-cover border border-gray-200"
                                />
                              </a>
                            ) : (
                              <div className="h-[46px] w-16 shrink-0 rounded border border-dashed border-gray-300 flex items-center justify-center">
                                <Ruler className="w-4 h-4 text-gray-400" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="font-medium text-gray-900 truncate">{sub.name}</p>
                              {sub.sizeChart ? (
                                <Badge className="bg-green-100 text-green-800 border-0 hover:bg-green-100">Own size chart</Badge>
                              ) : (
                                <span className="text-xs text-gray-500">Uses the site-wide size chart</span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 sm:shrink-0">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => pickChart(main.value, sub.value)}
                              disabled={busyRow === rowKey}
                            >
                              {busyRow === rowKey ? (
                                <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                              ) : (
                                <Upload className="w-4 h-4 mr-1" />
                              )}
                              {sub.sizeChart ? "Replace chart" : "Upload size chart"}
                            </Button>
                            {sub.sizeChart && (
                              <Button variant="ghost" size="sm" onClick={() => removeChart(main, sub)}>
                                Remove chart
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-red-600 hover:text-red-700 hover:bg-red-50"
                              onClick={() => handleDelete(main, sub)}
                              aria-label={`Delete ${sub.name}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
