export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export type VegType = "veg" | "egg" | "nonveg";
export type Allergen = "dairy" | "gluten" | "soy" | "peanut" | "tree_nut" | "egg" | "shellfish";

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface Profile {
  name?: string;
  savedAddresses?: { id: string; label: string; line: string; city: string }[];
  defaultAddressId?: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number;
  address: { line: string; lat: number; lng: number };
}

export interface User {
  id: string;
  email: string | null;
  passwordHash: string | null;
  profile: Profile;
  createdAt: number;
}

export interface CartItem {
  dish_id: string;
  quantity: number;
}

export interface Cart {
  userId: string;
  restaurant_id: string | null;
  items: CartItem[];
}

export interface Preview {
  id: string;
  userId: string;
  checkoutHash: string;
  total: number;
  requiresHighValueAck: boolean;
  warnings: string[];
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
}

export const ORDER_STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number] | "CANCELLED";

export interface Order {
  id: string;
  userId: string;
  restaurant_id: string;
  items: { dish_id: string; name: string; quantity: number; unit_price: number }[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  address: Profile["address"];
  placedAt: number;
  cancelledAt: number | null;
  previewId: string;
}

/** Typed error with a stable code, surfaced to MCP and REST callers. */
export class TwiggyError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export type ErrorCode =
  | "NOT_FOUND"
  | "ALLERGEN_CONFLICT"
  | "DIET_VIOLATION"
  | "RESTAURANT_CLOSED"
  | "OUT_OF_DELIVERY_AREA"
  | "CART_RESTAURANT_MISMATCH"
  | "CART_EMPTY"
  | "INVALID_QUANTITY"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_USED"
  | "CART_CHANGED"
  | "BUDGET_EXCEEDED"
  | "HIGH_VALUE_ACK_REQUIRED"
  | "CANNOT_CANCEL"
  | "UNAUTHORIZED"
  | "BAD_REQUEST";
