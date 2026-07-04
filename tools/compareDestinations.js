import { searchFlights } from "./flights.js";
import { searchHotels } from "./hotels.js";

export const compareDestinationsToolSchema = {
  name: "compare_destinations",
  description: "Compare multiple candidate destination cities/countries against the same trip constraints (origin, dates, budget). Runs flight and hotel searches for each destination and returns a side-by-side cost/quality summary. Use this when the user has not picked one destination yet.",
  input_schema: {
    type: "object",
    properties: {
      origin: { type: "string", description: "Origin city or airport code" },
      destinations: { type: "array", items: { type: "string" }, description: "List of candidate destination cities/countries to compare" },
      departure_date: { type: "string", description: "Departure date YYYY-MM-DD" },
      return_date: { type: "string", description: "Return date YYYY-MM-DD" },
      total_budget: { type: "number", description: "Optional total trip budget in USD" },
    },
    required: ["origin", "destinations", "departure_date", "return_date"],
  },
};

export async function compareDestinations({ origin, destinations, departure_date, return_date, total_budget }) {
  const results = await Promise.all(
    destinations.map(async (destination) => {
      const [flightData, hotelData] = await Promise.all([
        searchFlights({ origin, destination, date: departure_date }),
        searchHotels({ city: destination, check_in: departure_date, check_out: return_date }),
      ]);
      const cheapestFlight = flightData.flights[0] ?? null;
      const cheapestHotel = hotelData.hotels[0] ?? null;
      const bestRatedHotel = hotelData.hotels.length ? [...hotelData.hotels].sort((a, b) => b.rating - a.rating)[0] : null;
      const estimatedTotalCost = cheapestFlight && cheapestHotel ? cheapestFlight.price_usd + cheapestHotel.total_price_usd : null;
      return {
        destination,
        cheapest_flight: cheapestFlight,
        cheapest_hotel: cheapestHotel,
        best_rated_hotel: bestRatedHotel,
        estimated_total_cost_usd: estimatedTotalCost,
        within_budget: total_budget != null && estimatedTotalCost != null ? estimatedTotalCost <= total_budget : null,
      };
    })
  );
  const sorted = [...results].sort((a, b) => {
    if (a.estimated_total_cost_usd == null) return 1;
    if (b.estimated_total_cost_usd == null) return -1;
    return a.estimated_total_cost_usd - b.estimated_total_cost_usd;
  });
  return { query: { origin, destinations, departure_date, return_date, total_budget }, comparison: sorted };
}
