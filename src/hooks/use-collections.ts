import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

// Website collections (e.g. Christmas Gift Ideas). Everything goes through the
// "collections" edge function, which also serves the live page on the website.

export interface Collection {
  slug: string;
  title: string;
  active: boolean;
  count: number;
}

export interface CollectionProduct {
  sq_product_id: string;
  product_id: string | null;
  name: string;
  price: number | null;
  stock: number;
  in_collection?: boolean;
  position?: number;
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("collections", { body });
  if (error) {
    let msg = error.message;
    try {
      const ctx = (error as any).context;
      if (ctx && typeof ctx.json === "function") { const p = await ctx.json(); if (p?.error) msg = p.error; }
    } catch { /* keep */ }
    throw new Error(msg);
  }
  if ((data as any)?.error) throw new Error((data as any).error);
  return data as T;
}

export function useCollections() {
  return useQuery({
    queryKey: ["collections"],
    queryFn: () => call<{ collections: Collection[] }>({ action: "collections" }).then((r) => r.collections),
    staleTime: 30_000,
  });
}

export function useCollectionItems(slug: string | null) {
  return useQuery({
    queryKey: ["collection-items", slug],
    queryFn: () => call<{ items: CollectionProduct[] }>({ action: "items", slug }).then((r) => r.items),
    enabled: !!slug,
  });
}

export function useCollectionSearch(slug: string | null, q: string) {
  return useQuery({
    queryKey: ["collection-search", slug, q],
    queryFn: () => call<{ results: CollectionProduct[] }>({ action: "search", slug, q }).then((r) => r.results),
    enabled: !!slug && q.trim().length >= 2,
    staleTime: 15_000,
  });
}

function useCollectionAction<V extends Record<string, unknown>>(action: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) => call<{ ok: boolean; slug?: string }>({ action, ...v }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collections"] });
      qc.invalidateQueries({ queryKey: ["collection-items"] });
      qc.invalidateQueries({ queryKey: ["collection-search"] });
    },
  });
}

export const useCollectionAdd = () => useCollectionAction<{ slug: string; sq_product_id: string; product_id: string | null }>("add");
export const useCollectionRemove = () => useCollectionAction<{ slug: string; sq_product_id: string }>("remove");
export const useCollectionMove = () => useCollectionAction<{ slug: string; sq_product_id: string; dir: -1 | 1 }>("move");
export const useCollectionCreate = () => useCollectionAction<{ title: string }>("create");
export const useCollectionSetActive = () => useCollectionAction<{ slug: string; active: boolean }>("set_active");
