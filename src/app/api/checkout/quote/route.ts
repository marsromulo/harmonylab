import { getCartSummary } from "@/lib/cart";
import { getCheckoutDiscountQuote } from "@/lib/discounts";
import { getPickupQuote } from "@/lib/pickup";
import { getShippingCountry } from "@/lib/countries";

export async function POST(request: Request) {
  let body: { referralCode?: unknown; deliveryMethod?: unknown; country?: unknown; region?: unknown };

  try {
    body = (await request.json()) as typeof body;
    if (!body || typeof body !== "object") {
      return Response.json({ error: "Invalid quote request." }, { status: 400 });
    }
  } catch {
    return Response.json({ error: "Invalid quote request." }, { status: 400 });
  }

  const cart = await getCartSummary();

  if (cart.lines.length === 0) {
    return Response.json({
      discountCents: 0,
      discountDetails: [],
      shippingCents: 0,
      totalCents: 0,
    });
  }

  const currency = cart.lines[0]?.product.currency ?? "HKD";
  const referralCode =
    typeof body.referralCode === "string" ? body.referralCode.slice(0, 40) : "";

  try {
    const quote = await getCheckoutDiscountQuote({
      country: body.deliveryMethod === "outside_hk"
        ? (typeof body.country === "string" && getShippingCountry(body.country)) || "Outside Hong Kong"
        : "Hong Kong",
      region: typeof body.region === "string" ? body.region.slice(0, 100) : "",
      currency,
      referralCode,
      subtotalCents: cart.subtotalCents,
    });
    return Response.json(body.deliveryMethod === "pickup" ? getPickupQuote(quote) : quote);
  } catch (error) {
    console.error("Checkout quote failed:", error);
    return Response.json({ error: "Unable to calculate checkout total." }, { status: 500 });
  }
}
