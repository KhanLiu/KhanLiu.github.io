import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "../..");
const readYaml = (file) => parse(fs.readFileSync(path.join(repositoryRoot, file), "utf8"));
const legacyVisits = readYaml("_migration/legacy/trips.yml");
const legacyFlights = readYaml("_migration/legacy/flights.yml");
const legacyJourneys = readYaml("_migration/legacy/journeys.yml");

function normalizedName(value) {
    return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
        .toLocaleLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function slug(value) {
    return normalizedName(value).replace(/\s+/g, "-") || "place";
}

function stableId(prefix, value, used) {
    const base = prefix + "-" + slug(value);
    let result = base;
    let suffix = 2;
    while (used.has(result)) result = base + "-" + suffix++;
    used.add(result);
    return result;
}

const cityByKey = new Map();
const cityById = new Map();
const usedCityIds = new Set();
const cities = [];

function addCity(name, country, coordinates, livedHere) {
    const key = normalizedName(name) + "|" + normalizedName(country);
    let city = cityByKey.get(key);
    if (!city) {
        city = {
            id: stableId("city", String(country) + "-" + String(name), usedCityIds),
            name: String(name).trim(),
            country: String(country).trim(),
            coordinates: coordinates ? coordinates.slice() : null,
            lived_here: Boolean(livedHere)
        };
        cityByKey.set(key, city);
        cityById.set(city.id, city);
        cities.push(city);
    } else {
        if (!city.coordinates && coordinates) city.coordinates = coordinates.slice();
        city.lived_here = city.lived_here || Boolean(livedHere);
    }
    return city;
}

legacyVisits.forEach((visit) => addCity(
    visit.city,
    visit.country,
    [visit.coordinates[1], visit.coordinates[0]],
    visit.lived_here
));

const airports = Object.entries(legacyFlights.airports).map(([code, airport]) => {
    const city = addCity(airport.city, airport.country,
        [airport.coordinates[1], airport.coordinates[0]], false);
    return {
        code,
        city_id: city.id,
        coordinates: [airport.coordinates[1], airport.coordinates[0]]
    };
}).sort((a, b) => a.code.localeCompare(b.code));

const trips = legacyJourneys.map((journey) => {
    const trip = {};
    ["id", "title", "start_date", "end_date", "points", "path", "show_rail_legend"].forEach((key) => {
        if (journey[key] !== undefined) trip[key] = journey[key];
    });
    return trip;
});

const tripDetails = [];
const tripCities = [];
const railTrips = [];
const roadTrips = [];
const usedDetailIds = new Set();
const usedRailIds = new Set();
const usedRoadIds = new Set();

legacyJourneys.forEach((journey) => {
    const linkedCityIds = new Set();
    (journey.pois || []).forEach((poi, index) => {
        const detail = Object.assign({
            id: stableId("detail-" + journey.id, String(index + 1), usedDetailIds),
            trip_id: journey.id,
            type: "poi"
        }, poi);
        tripDetails.push(detail);

        if (poi.kind === "station") {
            const labelWords = String(poi.label || poi.name || "").trim().split(/\s+/);
            const latinName = labelWords.reverse().find((word) => /[A-Za-z]/.test(word));
            if (latinName) {
                const match = cities.find((city) => normalizedName(city.name) === normalizedName(latinName))
                    || addCity(latinName, journey.id === "taiwan" ? "Taiwan" : "Unknown", poi.coordinates, false);
                if (!linkedCityIds.has(match.id)) {
                    linkedCityIds.add(match.id);
                    tripCities.push({
                        id: stableId("trip-city-" + journey.id, match.id, new Set()),
                        trip_id: journey.id,
                        city_id: match.id,
                        sort_order: linkedCityIds.size
                    });
                }
            }
        }
    });

    (journey.trains || []).forEach((route, index) => {
        railTrips.push(Object.assign({
            id: stableId("rail-" + journey.id, String(index + 1), usedRailIds),
            trip_id: journey.id
        }, route));
    });

    (journey.roads || []).forEach((route, index) => {
        roadTrips.push(Object.assign({
            id: stableId("road-" + journey.id, String(index + 1), usedRoadIds),
            trip_id: journey.id
        }, route));
    });

    (journey.tracks || []).forEach((route, index) => {
        tripDetails.push(Object.assign({
            id: stableId("detail-" + journey.id, "track-" + (index + 1), usedDetailIds),
            trip_id: journey.id,
            type: "track"
        }, route));
    });
});

const flightRows = legacyFlights.flights.map((flight, index) => ({
    id: stableId("flight", [flight.date, flight.flight_number || "", flight.origin, flight.destination, index].join("-"), new Set()),
    date: flight.date,
    airline: flight.airline || "",
    flight_number: flight.flight_number || "",
    origin: flight.origin,
    destination: flight.destination,
    trip_id: null,
    schematic: false
}));

function findAirportByCoordinate(coordinate) {
    let nearest = null;
    let nearestDistanceKm = Infinity;
    airports.forEach((airport) => {
        const latitudeScale = Math.cos(coordinate[1] * Math.PI / 180);
        const deltaLongitude = (airport.coordinates[0] - coordinate[0]) * latitudeScale;
        const deltaLatitude = airport.coordinates[1] - coordinate[1];
        const distanceKm = Math.sqrt(deltaLongitude * deltaLongitude + deltaLatitude * deltaLatitude) * 111.2;
        if (distanceKm < nearestDistanceKm) {
            nearest = airport;
            nearestDistanceKm = distanceKm;
        }
    });
    return nearestDistanceKm <= 2 ? nearest.code : null;
}
const flightByRoute = new Map();
flightRows.forEach((flight) => {
    const key = flight.origin + ">" + flight.destination;
    if (!flightByRoute.has(key)) flightByRoute.set(key, []);
    flightByRoute.get(key).push(flight);
});
const usedFlightIds = new Set(flightRows.map((flight) => flight.id));

legacyJourneys.forEach((journey) => {
    (journey.flights || []).forEach((route, index) => {
        const coordinates = route.coordinates || [];
        const originCode = coordinates[0] && findAirportByCoordinate(coordinates[0]);
        const destinationCode = coordinates[1] && findAirportByCoordinate(coordinates[1]);
        if (!originCode || !destinationCode) return;

        const candidates = flightByRoute.get(originCode + ">" + destinationCode) || [];
        const matched = candidates.find((flight) => !flight.trip_id);
        if (matched) {
            matched.trip_id = journey.id;
            matched.schematic = Boolean(route.schematic);
            matched.route_geometry = coordinates;
            return;
        }

        flightRows.push({
            id: stableId("flight", journey.id + "-route-" + (index + 1), usedFlightIds),
            date: null,
            airline: "",
            flight_number: "",
            origin: originCode,
            destination: destinationCode,
            trip_id: journey.id,
            schematic: Boolean(route.schematic),
            route_geometry: coordinates
        });
    });
});

// Exact flight dates can be linked safely when they fall within one trip only.
flightRows.forEach((flight) => {
    if (flight.trip_id || !flight.date) return;
    const matches = trips.filter((trip) => trip.start_date && trip.end_date
        && flight.date >= trip.start_date && flight.date <= trip.end_date);
    if (matches.length === 1) flight.trip_id = matches[0].id;
});

const cityVisits = legacyVisits.map((visit, index) => {
    const city = cityByKey.get(normalizedName(visit.city) + "|" + normalizedName(visit.country));
    const row = {
        id: "visit-" + String(index + 1).padStart(4, "0"),
        city_id: city.id,
        date: visit.date,
        date_precision: visit.date_precision || "month",
        stay_days: visit.stay_days
    };
    ["title", "description", "photo"].forEach((key) => {
        if (visit[key] !== undefined) row[key] = visit[key];
    });
    return row;
});

const dataset = {
    schema_version: 1,
    cities,
    city_visits: cityVisits,
    trips,
    trip_cities: tripCities,
    trip_details: tripDetails,
    airports,
    flights: flightRows,
    rail_trips: railTrips,
    road_trips: roadTrips,
    ski_sessions: [],
    bike_rides: []
};

const outputPath = path.join(repositoryRoot, "_data", "travel_dataset.json");
fs.writeFileSync(outputPath, JSON.stringify(dataset, null, 2) + "\n", "utf8");
console.log(JSON.stringify({
    output: path.relative(repositoryRoot, outputPath),
    cities: cities.length,
    cityVisits: cityVisits.length,
    trips: trips.length,
    tripCities: tripCities.length,
    tripDetails: tripDetails.length,
    airports: airports.length,
    flights: flightRows.length,
    railTrips: railTrips.length,
    roadTrips: roadTrips.length,
    skiSessions: dataset.ski_sessions.length,
    bikeRides: dataset.bike_rides.length
}, null, 2));
