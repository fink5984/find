import { cookies } from "next/headers";

/** Server-side read of the remembered catalogue layout (default: grid — one column on phones). */
export async function lotView(): Promise<"grid" | "list"> {
  const v = (await cookies()).get("find_lot_view")?.value;
  return v === "list" ? "list" : "grid";
}
