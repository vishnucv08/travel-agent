export const hotelToolSchema = {
  name: "search_hotels",
  description: "Search for hotels in a city for given check-in/check-out dates. Returns options with price per night, rating, and location.",
  input_schema: {
    type: "object",
    properties: {
      city: { type: "string", description: "City to search hotels in" },
      check_in: { type: "string", description: "Check-in date YYYY-MM-DD" },
      check_out: { type: "string", description: "Check-out date YYYY-MM-DD" },
      max_price_per_night: { type: "number", description: "Optional max price per night in USD" },
    },
    required: ["city", "check_in", "check_out"],
  },
};

export async function searchHotels({ city, check_in, check_out, max_price_per_night }) {
  await new Promise((r) => setTimeout(r, 300));
  const names = ["Grand Plaza Hotel", "Budget Inn Central", "The Riverside Suites", "Backpacker's Hostel", "City View Boutique", "Comfort Stay Express"];
  const neighborhoods = ["Downtown", "Old Town", "Near Airport", "City Center", "Waterfront"];
  const nights = Math.max(1, Math.round((new Date(check_out) - new Date(check_in)) / (1000 * 60 * 60 * 24)));
  const results = names.map((name, i) => {
    const pricePerNight = 35 + i * 40 + Math.floor(Math.random() * 30);
    return {
      name, city,
      neighborhood: neighborhoods[i % neighborhoods.length],
      price_per_night_usd: pricePerNight,
      total_price_usd: pricePerNight * nights,
      nights,
      rating: +(3.2 + Math.random() * 1.7).toFixed(1),
      free_cancellation: i % 2 === 0,
    };
  });
  const filtered = max_price_per_night ? results.filter((h) => h.price_per_night_usd <= max_price_per_night) : results;
  return { query: { city, check_in, check_out, max_price_per_night }, count: filtered.length, hotels: filtered.sort((a, b) => a.price_per_night_usd - b.price_per_night_usd) };
}
