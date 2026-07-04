export const flightToolSchema = {
  name: "search_flights",
  description: "Search for flights between two cities on a given date. Returns a list of flight options with price, duration, and stops.",
  input_schema: {
    type: "object",
    properties: {
      origin: { type: "string", description: "Origin city or airport code, e.g. BLR or Bangalore" },
      destination: { type: "string", description: "Destination city or airport code" },
      date: { type: "string", description: "Departure date in YYYY-MM-DD format" },
      max_price: { type: "number", description: "Optional max price filter in USD" },
    },
    required: ["origin", "destination", "date"],
  },
};

export async function searchFlights({ origin, destination, date, max_price }) {
  await new Promise((r) => setTimeout(r, 300));
  const airlines = ["IndiGo", "Air India", "Emirates", "Qatar Airways", "Vistara", "Singapore Airlines"];
  const results = Array.from({ length: 6 }).map((_, i) => {
    const basePrice = 250 + i * 90 + Math.floor(Math.random() * 60);
    const stops = i % 3 === 0 ? 0 : i % 3 === 1 ? 1 : 2;
    const durationHrs = 4 + stops * 3 + Math.floor(Math.random() * 2);
    return {
      airline: airlines[i % airlines.length],
      origin, destination, date,
      price_usd: basePrice,
      stops,
      duration_hours: durationHrs,
      departure_time: `${(6 + i * 2) % 24}:00`,
    };
  });
  const filtered = max_price ? results.filter((f) => f.price_usd <= max_price) : results;
  return { query: { origin, destination, date, max_price }, count: filtered.length, flights: filtered.sort((a, b) => a.price_usd - b.price_usd) };
}
