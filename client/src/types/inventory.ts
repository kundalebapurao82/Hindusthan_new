export interface CompanyDto {
  id: string;
  name: string;
  image_url: string | null;
  product_count: number;
  created_at: string;
  updated_at: string;
}

export interface CategoryDto {
  id: string;
  name: string;
  sizes: string[];
  product_count: number;
}

export interface CategoryProductDto extends InventoryProductDto {
  company: {
    id: string;
    name: string;
    image_url: string | null;
  };
  thumbnail_url: string | null;
  active_color_count: number;
  active_size_count: number;
  active_variant_count: number;
}

export interface CategoryWithProductsDto extends CategoryDto {
  company_count: number;
  created_at: string;
  updated_at: string;
  products: CategoryProductDto[];
}

export interface ProductVariantDto {
  id: string;
  product_id: string;
  color: string;
  size: string;
  stock_packs?: number;
}

export interface InventoryProductDto {
  id: string;
  company_id: string;
  company_name: string;
  company_image_url: string | null;
  category_id: string;
  category_name: string;
  category_sizes: string[];
  name: string;
  mrp: number | null;
  markdown_pct?: number | null;
  rate?: number | null;
  rate_is_manual?: boolean;
  gst_pct?: number | null;
  pieces_per_pack: number;
  hsn_code: string;
  image_urls: string[];
  colors: string[];
  selected_sizes: string[];
  total_stock_packs?: number;
  variants: ProductVariantDto[];
  created_at: string;
  updated_at: string;
}
