import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { assertNotBundle } from "@/lib/bundles";
import { supabase } from "@/integrations/supabase/client";
import { chunkArray, fetchAllPages } from "@/lib/supabase-pagination";
import type {
  ChannelListing,
  Inventory,
  Product,
  ProductWithDetails,
  Variant,
} from "@/lib/types";

const PAGE_SIZE = 1000;
const FILTER_CHUNK_SIZE = 150;

async function fetchRowsByIds<T>(
  table: string,
  column: string,
  ids: string[],
): Promise<T[]> {
  if (!ids.length) return [];

  const chunks = chunkArray(ids, FILTER_CHUNK_SIZE);
  const results = await Promise.all(
    chunks.map((chunk) =>
      fetchAllPages<T>(
        async (from, to) => {
          const resp = await (supabase as any)
            .from(table)
            .select("*")
            .in(column, chunk)
            .range(from, to);

          return { data: resp.data as T[] | null, error: resp.error };
        },
        PAGE_SIZE,
      ),
    ),
  );

  return results.flat();
}

export function useProducts() {
  return useQuery({
    queryKey: ["products"],
    queryFn: async (): Promise<ProductWithDetails[]> => {
      const products = await fetchAllPages<Product>(async (from, to) => {
        const query = supabase
          .from("products")
          .select("*")
          .eq("active", true)
          .order("name");

        const { data, error } = await query.range(from, to);
        return { data, error };
      }, PAGE_SIZE);

      if (!products.length) return [];

      const productIds = products.map((product) => product.id);
      const [variants, inventory] = await Promise.all([
        fetchRowsByIds<Variant>("variants", "product_id", productIds),
        fetchRowsByIds<Inventory>("inventory", "product_id", productIds),
      ]);

      const listings = await fetchRowsByIds<ChannelListing>(
        "channel_listings",
        "variant_id",
        variants.map((variant) => variant.id),
      );

      const variantsByProduct = new Map<string, Variant[]>();
      for (const variant of variants) {
        const bucket = variantsByProduct.get(variant.product_id) ?? [];
        bucket.push(variant);
        variantsByProduct.set(variant.product_id, bucket);
      }

      const inventoryByProduct = new Map<string, Inventory[]>();
      for (const stockRow of inventory) {
        const bucket = inventoryByProduct.get(stockRow.product_id) ?? [];
        bucket.push(stockRow);
        inventoryByProduct.set(stockRow.product_id, bucket);
      }

      const listingsByVariant = new Map<string, ChannelListing[]>();
      for (const listing of listings) {
        const bucket = listingsByVariant.get(listing.variant_id) ?? [];
        bucket.push(listing);
        listingsByVariant.set(listing.variant_id, bucket);
      }

      const rows = products
        .map((product) => {
          const productVariants = variantsByProduct.get(product.id) ?? [];
          const productInventory = inventoryByProduct.get(product.id) ?? [];
          const productListings = productVariants.flatMap(
            (variant) => listingsByVariant.get(variant.id) ?? [],
          );

          const totalStock = productInventory.reduce(
            (sum, stockRow) => sum + (stockRow.total_stock ?? 0),
            0,
          );

          // Find active Squarespace (prefer sale mode)
          const ebayListing = productListings.find((listing) => listing.channel === "ebay");
          const squarespaceListing = productListings.find(
            (listing) => listing.channel === "squarespace"
          );

          // For backwards compatibility if someone only uses channel_price
          const sqspPrice = squarespaceListing
            ? squarespaceListing.sq_on_sale
              ? squarespaceListing.sq_sale_price ?? squarespaceListing.channel_price
              : squarespaceListing.sq_base_price ?? squarespaceListing.channel_price
            : null;

          return {
            id: product.id,
            name: product.name,
            sku: product.sku,
            cost_price: product.cost_price,
            status: product.status,
            total_stock: totalStock,
            is_bundle: !!(product as any).is_bundle,
            ebay_price: ebayListing?.channel_price ?? null,
            squarespace_price: sqspPrice,
            squarespace_sale_price: squarespaceListing?.sq_sale_price ?? null,
            squarespace_base_price: squarespaceListing?.sq_base_price ?? null,
            squarespace_on_sale: squarespaceListing?.sq_on_sale ?? false,
            variants: productVariants,
            inventory: productInventory,
            channel_listings: productListings,
          };
        })
        .filter((product) => product.name.trim().length > 0);

      const dedupedProducts = new Map<string, ProductWithDetails>();

      for (const product of rows) {
        const key = product.name.trim().toLowerCase();
        const existing = dedupedProducts.get(key);

        if (!existing) {
          dedupedProducts.set(key, product);
        } else {
          const combined: ProductWithDetails = {
            ...existing,
            total_stock: existing.total_stock + product.total_stock,
            ebay_price: existing.ebay_price ?? product.ebay_price,
            squarespace_price: existing.squarespace_price ?? product.squarespace_price,
            variants: [
              ...existing.variants,
              ...product.variants.filter(
                (v) => !existing.variants.some((ev) => ev.id === v.id),
              ),
            ],
            inventory: [
              ...existing.inventory,
              ...product.inventory.filter(
                (i) => !existing.inventory.some((ei) => ei.id === i.id),
              ),
            ],
            channel_listings: [
              ...existing.channel_listings,
              ...product.channel_listings.filter(
                (l) => !existing.channel_listings.some((el) => el.id === l.id),
              ),
            ],
          };
          dedupedProducts.set(key, combined);
        }
      }

      return Array.from(dedupedProducts.values()).sort((a, b) =>
        a.name.localeCompare(b.name)
      );
    },
  });
}

export function useUpdateProduct() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      productId,
      variantId,
      updates,
    }: {
      productId: string;
      variantId?: string;
      updates: { cost_price?: number };
    }) => {
      const { error } = await supabase
        .from("products")
        .update(updates)
        .eq("id", productId);
      if (error) throw error;

      if (variantId) {
        await supabase
          .from("variants")
          .update({ needs_sync: true, updated_at: new Date().toISOString() })
          .eq("id", variantId);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
    },
  });
}

export function useUpdateChannelPrice() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      listingId,
      variantId,
      price,
      channel,
      priceType = "base",
      updateSaleToggle
    }: {
      listingId: string;
      variantId: string;
      price: number;
      channel: string;
      priceType?: "base" | "sale";
      updateSaleToggle?: boolean;
    }) => {
      // Which price field to update in Supabase
      let pricePatch: Record<string, any> = { updated_at: new Date().toISOString() };
      if (channel === "squarespace") {
        if (priceType === "sale") {
          pricePatch.sq_sale_price = price;
        } else {
          pricePatch.sq_base_price = price;
        }
        if (typeof updateSaleToggle === "boolean") pricePatch.sq_on_sale = updateSaleToggle;
      } else {
        pricePatch.channel_price = price;
      }
      // Update Supabase row
      const { error } = await supabase
        .from("channel_listings")
        .update(pricePatch)
        .eq("id", listingId);
      if (error) throw error;

      // Mark variant for sync
      await supabase
        .from("variants")
        .update({ needs_sync: false, updated_at: new Date().toISOString() })
        .eq("id", variantId);

      // Push price to platform; send all fields
      const { data, error: pushError } = await supabase.functions.invoke("push-stock", {
        body: {
          variantId,
          price,
          channel,
          priceType,
          sq_on_sale: pricePatch.sq_on_sale,
          sq_base_price: priceType === "base" ? price : undefined,
          sq_sale_price: priceType === "sale" ? price : undefined
        },
      });

      const pushFailed =
        pushError ||
        (data?.results ?? []).some((r: any) => r.status === "error");

      if (pushFailed) {
        // Rollback (not shown for clarity here)
        throw new Error(`Push failed`);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
    },
  });
}

// Save a cost price on an individual variant (each item has its own cost).
export function useUpdateVariantCost() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ variantId, cost }: { variantId: string; cost: number }) => {
      const { error } = await (supabase as any)
        .from("variants")
        .update({ cost_price: cost, updated_at: new Date().toISOString() })
        .eq("id", variantId);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
    },
  });
}

// Remove a Squarespace sale price (blank it out and turn the sale off).
export function useClearSalePrice() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ listingId }: { listingId: string }) => {
      const { error } = await supabase
        .from("channel_listings")
        .update({ sq_sale_price: null, sq_on_sale: false, updated_at: new Date().toISOString() })
        .eq("id", listingId);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
    },
  });
}

// The rest (delete, update inventory, create inventory) is unchanged
export function useDeleteProduct() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (productId: string) => {
      const { data: variants } = await supabase
        .from("variants")
        .select("id")
        .eq("product_id", productId);

      if (variants?.length) {
        const variantIds = variants.map((v) => v.id);
        await supabase.from("channel_listings").delete().in("variant_id", variantIds);
        await supabase.from("variants").delete().eq("product_id", productId);
      }

      await supabase.from("inventory").delete().eq("product_id", productId);
      const { error } = await supabase.from("products").delete().eq("id", productId);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
    },
  });
}

export function useUpdateInventory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      inventoryId,
      variantId,
      stock,
    }: {
      inventoryId: string;
      variantId: string;
      stock: number;
    }) => {
      await assertNotBundle(variantId);
      const updatedAt = new Date().toISOString();

      const { error } = await supabase
        .from("inventory")
        .update({ total_stock: stock, updated_at: updatedAt })
        .eq("id", inventoryId);
      if (error) throw error;

      const { error: variantError } = await supabase
        .from("variants")
        .update({ needs_sync: true, updated_at: updatedAt })
        .eq("id", variantId);
      if (variantError) throw variantError;

      const { data, error: syncError } = await supabase.functions.invoke("push-stock", {
        body: { variantId, stock },
      });

      if (syncError) {
        throw new Error(`Stock saved locally but failed to reach sync service. Please check your connection and try again. (${syncError.message})`);
      }

      const failedChannels = (data?.results ?? [])
        .filter((r: any) => r.status === "error")
        .map((r: any) => r.channel);

      if (failedChannels.length > 0) {
        throw new Error(`Stock saved locally but failed to push to: ${failedChannels.join(", ")}. ${data.results.find((r: any) => r.status === "error")?.message ?? ""}`);
      }

      return data;
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
    },
  });
}

export function useCreateInventory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      variantId,
      productId,
      stock,
    }: {
      variantId: string;
      productId: string;
      stock: number;
    }) => {
      const { data, error } = await supabase
        .from("inventory")
        .insert({ variant_id: variantId, product_id: productId, total_stock: stock })
        .select("id")
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
    },
  });
}
