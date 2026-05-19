# Akeneo Product Fields

## Top-Level Fields
Standard fields returned on every product from `/api/rest/v1/products`.

| Field | Description |
|---|---|
| `uuid` | Internal Akeneo UUID |
| `identifier` | Unique product code / SKU |
| `enabled` | Whether the product is active (`true` / `false`) |
| `family` | Product family code |
| `parent` | Parent product model code (`null` if root-level) |
| `groups` | Array of group codes |
| `categories` | Array of category codes |
| `associations` | Cross-sell / upsell / related product associations |
| `quantified_associations` | Associations with quantities |
| `metadata` | Internal Akeneo metadata |
| `created` | ISO 8601 timestamp of product creation |
| `updated` | ISO 8601 timestamp of last update |
| `_links` | HAL links (self, etc.) |
| `values` | Object containing all attribute values (see below) |

---

## `values` Attributes (30 total)
All attributes present in the `values` object, discovered from a live Akeneo sync.

### Identity & Classification
| Attribute | Description |
|---|---|
| `brand` | Brand code |
| `brands` | Additional brand associations |
| `code_type` | Product code type |
| `condition` | Product condition |
| `sku` | SKU code |
| `stock_code` | Stock code |

### Naming & Content
| Attribute | Description |
|---|---|
| `title` | Product display title |
| `description` | Long-form product description |
| `features` | Product features (plain text) |
| `features_html` | Product features (HTML) |

### Appearance
| Attribute | Description |
|---|---|
| `colour_marketing` | Marketing colour label |
| `style` | Style category |
| `material` | Primary material |

### Dimensions & Packaging
| Attribute | Description |
|---|---|
| `packaging_height` | Packaged height |
| `packaging_length` | Packaged length |
| `packaging_width` | Packaged width |
| `packaged_weight` | Packaged weight |
| `product_weight` | Product weight |

### Commerce & Logistics
| Attribute | Description |
|---|---|
| `rrp` | Recommended retail price |
| `ean_barcode_text` | EAN barcode |
| `guarantee` | Guarantee / warranty details |
| `shipping_load_types` | Shipping load classification |
| `datapack` | Data pack reference |
| `bundle_set_includes` | Bundle / set contents |
| `components_included` | Components included in box |

### MARA / Internal Classification
| Attribute | Description |
|---|---|
| `mara_attribute_5` | MARA attribute 5 |
| `mara_group` | MARA group |
| `mara_product_category` | MARA product category |
| `mara_product_type` | MARA product type |
| `mara_sub_group` | MARA sub-group |

---

## Notes
- Attributes with `scope` and/or `locale` set are channel/locale-specific. This codebase reads from `scope: ecommerce`, `locale: en_GB`.
- Attributes with `scope: null` and `locale: null` are global and apply to all channels/locales.
- Fields like `cutout_1`, `cutout_2`, `lifestyle_1/2/3`, `colour`, `range`, `product_width/height/depth` etc. were **not present** in the first product logged — they may exist on other product families. The list above reflects what was found on the first non-hidden product in the sync.
