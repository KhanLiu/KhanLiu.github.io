const MAX_TRIPS = 2000;
const MAX_FLIGHTS = 2000;
const MAX_AIRPORTS = 500;
const MAX_REQUEST_BYTES = 2000000;
const MAX_LOGIN_ATTEMPTS = 10;
const SESSION_TTL_SECONDS = 7200;
const STATE_TTL_SECONDS = 600;
const TRIP_KEYS = ["date", "date_precision", "city", "country", "coordinates", "stay_days"];
const OPTIONAL_TRIP_KEYS = ["title", "description", "photo"];
const OPTIONAL_BOOLEAN_TRIP_KEYS = ["lived_here"];
const YAML_HEADER = [
    "# Travel records use stay_days for overnight nights; 0 means the place was visited without staying overnight.",
    "# Overnight stays may be inferred locally from fixes with <=100 m accuracy and <=2 m/s speed.",
    "# The night window is 20:00-05:59 in the location's local timezone.",
    "# Each local night is assigned to its most common gazetteer place; a single night counts once.",
    "# Stays with at most one unobserved night between fixes are combined, including across months.",
    "# Public dates are month-level and coordinates are approximate city centres rounded to two decimals;",
    "# raw fixes are not published."
].join("\n");

function jsonResponse(body, status, headers) {
    return new Response(JSON.stringify(body), {
        status: status || 200,
        headers: Object.assign({
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
        }, headers || {})
    });
}

function corsHeaders(origin) {
    return {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
        "Vary": "Origin"
    };
}

function encodeBase64Url(bytes) {
    let binary = "";
    bytes.forEach(function (byte) {
        binary += String.fromCharCode(byte);
    });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomToken() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return encodeBase64Url(bytes);
}

function requireConfiguration(env) {
    const required = ["SITE_ORIGIN", "ADMIN_GITHUB_LOGIN", "GITHUB_REPOSITORY", "GITHUB_BRANCH",
        "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GITHUB_WRITE_TOKEN"];
    const missing = required.filter(function (key) {
        return typeof env[key] !== "string" || !env[key].trim();
    });
    if (!env.TRAVEL_ADMIN_AUTHy) {
        missing.unshift("TRAVEL_ADMIN_AUTHy");
    }
    if (missing.length) {
        throw new Error("Admin worker is missing required configuration: " + missing.join(", ") + ".");
    }
}

function parseYamlString(value, field) {
    try {
        const parsed = JSON.parse(value);
        if (typeof parsed !== "string") {
            throw new Error("Expected a quoted string.");
        }
        return parsed;
    } catch (error) {
        throw new Error("Invalid " + field + " in travel data.");
    }
}

function parseTripYaml(source) {
    const trips = [];
    let current = null;
    const recognized = new Set(TRIP_KEYS.concat(OPTIONAL_TRIP_KEYS, OPTIONAL_BOOLEAN_TRIP_KEYS));

    function finish() {
        if (current) {
            trips.push(current);
            current = null;
        }
    }

    source.split(/\r?\n/).forEach(function (line, index) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) {
            return;
        }
        if (trimmed.startsWith("- ")) {
            finish();
            current = {};
            line = trimmed.slice(2);
        } else if (!current) {
            throw new Error("Unexpected content in travel data at line " + (index + 1) + ".");
        }

        const match = /^([a-z_]+):\s*(.*?)\s*$/.exec(line.trim());
        if (!match || !recognized.has(match[1]) || Object.prototype.hasOwnProperty.call(current, match[1])) {
            throw new Error("Unsupported travel data at line " + (index + 1) + ".");
        }
        const key = match[1];
        const value = match[2];
        if (key === "date" || key === "city" || key === "country" || OPTIONAL_TRIP_KEYS.includes(key)) {
            current[key] = parseYamlString(value, key);
        } else if (key === "date_precision") {
            current[key] = value;
        } else if (key === "coordinates") {
            const coordinates = /^\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]$/.exec(value);
            if (!coordinates) {
                throw new Error("Invalid coordinates in travel data.");
            }
            current[key] = [Number(coordinates[1]), Number(coordinates[2])];
        } else if (key === "stay_days") {
            current[key] = Number(value);
        } else if (OPTIONAL_BOOLEAN_TRIP_KEYS.includes(key)) {
            if (value !== "true" && value !== "false") {
                throw new Error("Invalid " + key + " in travel data.");
            }
            current[key] = value === "true";
        }
    });
    finish();
    return validateTrips(trips);
}

function parseFlightYamlString(value, field) {
    const trimmed = value.trim();
    if (!trimmed.startsWith("\"")) {
        return trimmed;
    }
    try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed !== "string") {
            throw new Error("Expected a string.");
        }
        return parsed;
    } catch (error) {
        throw new Error("Invalid " + field + " in flight data.");
    }
}

function parseFlightYaml(source) {
    const airports = Object.create(null);
    const flights = [];
    const airportPattern = /^\s{2}([A-Z0-9]{3}):\s*\{city:\s*("(?:\\.|[^"\\])*"|[^,{}]+),\s*country:\s*("(?:\\.|[^"\\])*"|[^,{}]+),\s*coordinates:\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]\s*\}\s*$/;
    const flightKeys = new Set(["date", "airline", "flight_number", "origin", "destination"]);
    let section = "";
    let currentFlight = null;

    function finishFlight() {
        if (currentFlight) {
            flights.push(currentFlight);
            currentFlight = null;
        }
    }

    source.split(/\r?\n/).forEach(function (line, index) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) {
            return;
        }
        if (trimmed === "airports:") {
            finishFlight();
            section = "airports";
            return;
        }
        if (trimmed === "flights:") {
            finishFlight();
            section = "flights";
            return;
        }
        if (section === "airports") {
            const match = airportPattern.exec(line);
            if (!match || Object.prototype.hasOwnProperty.call(airports, match[1])) {
                throw new Error("Unsupported airport data at line " + (index + 1) + ".");
            }
            airports[match[1]] = {
                city: parseFlightYamlString(match[2], "city"),
                country: parseFlightYamlString(match[3], "country"),
                coordinates: [Number(match[4]), Number(match[5])]
            };
            return;
        }
        if (section !== "flights") {
            throw new Error("Unexpected content in flight data at line " + (index + 1) + ".");
        }
        let fieldLine = line.trim();
        if (fieldLine.startsWith("- ")) {
            finishFlight();
            currentFlight = {};
            fieldLine = fieldLine.slice(2);
        } else if (!currentFlight) {
            throw new Error("Unexpected flight data at line " + (index + 1) + ".");
        }
        const match = /^([a-z_]+):\s*(.*?)\s*$/.exec(fieldLine);
        if (!match || !flightKeys.has(match[1]) || Object.prototype.hasOwnProperty.call(currentFlight, match[1])) {
            throw new Error("Unsupported flight data at line " + (index + 1) + ".");
        }
        currentFlight[match[1]] = parseFlightYamlString(match[2], match[1]);
    });
    finishFlight();
    return validateFlightData({ airports: airports, flights: flights });
}

function validateFlightData(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)
            || Object.keys(input).some(function (key) { return key !== "airports" && key !== "flights"; })) {
        throw new Error("Flight data must contain an airport directory and flight list.");
    }
    const sourceAirports = input.airports;
    if (!sourceAirports || typeof sourceAirports !== "object" || Array.isArray(sourceAirports)
            || Object.keys(sourceAirports).length > MAX_AIRPORTS) {
        throw new Error("Flight data must contain no more than " + MAX_AIRPORTS + " airports.");
    }
    const airports = Object.create(null);
    Object.keys(sourceAirports).forEach(function (code) {
        const airport = sourceAirports[code];
        if (!/^[A-Z0-9]{3}$/.test(code) || !airport || typeof airport !== "object"
                || Array.isArray(airport)
                || Object.keys(airport).some(function (key) {
                    return !["city", "country", "coordinates"].includes(key);
                })) {
            throw new Error("Airport " + code + " must use a three-character IATA code and supported fields.");
        }
        if (typeof airport.city !== "string" || !airport.city.trim() || airport.city.length > 120
                || typeof airport.country !== "string" || !airport.country.trim() || airport.country.length > 120
                || !Array.isArray(airport.coordinates) || airport.coordinates.length !== 2
                || !airport.coordinates.every(Number.isFinite)
                || airport.coordinates[0] < -90 || airport.coordinates[0] > 90
                || airport.coordinates[1] < -180 || airport.coordinates[1] > 180) {
            throw new Error("Airport " + code + " needs a city, country / region, and valid coordinates.");
        }
        airports[code] = {
            city: airport.city.trim(),
            country: airport.country.trim(),
            coordinates: airport.coordinates.slice()
        };
    });

    if (!Array.isArray(input.flights) || input.flights.length < 1 || input.flights.length > MAX_FLIGHTS) {
        throw new Error("Flight data must contain between 1 and " + MAX_FLIGHTS + " flights.");
    }
    const flights = input.flights.map(function (flight, index) {
        const row = index + 1;
        if (!flight || typeof flight !== "object" || Array.isArray(flight)
                || Object.keys(flight).some(function (key) {
                    return !["date", "airline", "flight_number", "origin", "destination"].includes(key);
                })) {
            throw new Error("Flight " + row + " contains unsupported data.");
        }
        if (typeof flight.date !== "string" || !isValidFlightDate(flight.date)) {
            throw new Error("Flight " + row + " must have a valid date in YYYY-MM-DD format.");
        }
        if (typeof flight.origin !== "string" || !Object.prototype.hasOwnProperty.call(airports, flight.origin)
                || typeof flight.destination !== "string"
                || !Object.prototype.hasOwnProperty.call(airports, flight.destination)
                || flight.origin === flight.destination) {
            throw new Error("Flight " + row + " must use two different airports from the airport directory.");
        }
        if (flight.airline !== undefined
                && (typeof flight.airline !== "string" || flight.airline.length > 120)) {
            throw new Error("Flight " + row + " has an invalid airline.");
        }
        if (flight.flight_number !== undefined
                && (typeof flight.flight_number !== "string" || flight.flight_number.length > 40)) {
            throw new Error("Flight " + row + " has an invalid flight number.");
        }
        const normalized = {
            date: flight.date,
            origin: flight.origin,
            destination: flight.destination
        };
        if (flight.airline && flight.airline.trim()) {
            normalized.airline = flight.airline.trim();
        }
        if (flight.flight_number && flight.flight_number.trim()) {
            normalized.flight_number = flight.flight_number.trim();
        }
        return normalized;
    });
    return { airports: airports, flights: flights };
}

const DATASET_TABLES = [
    "cities", "city_visits", "trips", "trip_cities", "trip_details",
    "airports", "flights", "rail_trips", "road_trips", "ski_sessions", "bike_rides"
];
const DATASET_ROW_FIELDS = {
    cities: ["id", "name", "country", "coordinates", "lived_here"],
    city_visits: ["id", "city_id", "date", "date_precision", "stay_days", "trip_id", "title", "description", "photo"],
    trips: ["id", "title", "start_date", "end_date", "points", "path", "show_rail_legend"],
    trip_cities: ["id", "trip_id", "city_id", "sort_order"],
    trip_details: ["id", "trip_id", "type", "name", "coordinates", "kind", "label", "stay_days", "focus"],
    airports: ["code", "city_id", "coordinates"],
    flights: ["id", "date", "airline", "flight_number", "origin", "destination", "trip_id", "schematic", "route_geometry"],
    rail_trips: ["id", "trip_id", "name", "rail_type", "coordinates"],
    road_trips: ["id", "trip_id", "name", "mode", "date", "coordinates"],
    ski_sessions: ["id", "date", "resort", "city_id", "coordinates", "vertical_m", "runs", "notes"],
    bike_rides: ["id", "date", "name", "distance_km", "elevation_gain_m", "duration_min", "route_geometry", "notes"]
};

function validateTravelDataset(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)
            || input.schema_version !== 1
            || Object.keys(input).some(function (key) {
                return key !== "schema_version" && !DATASET_TABLES.includes(key);
            })
            || DATASET_TABLES.some(function (table) { return !Array.isArray(input[table]); })) {
        throw new Error("Dataset must use schema version 1 and include every travel table.");
    }

    const limits = {
        cities: 5000,
        city_visits: 20000,
        trips: 2000,
        trip_cities: 20000,
        trip_details: 50000,
        airports: MAX_AIRPORTS,
        flights: MAX_FLIGHTS,
        rail_trips: 5000,
        road_trips: 5000,
        ski_sessions: 10000,
        bike_rides: 10000
    };
    DATASET_TABLES.forEach(function (table) {
        if (input[table].length > limits[table]) {
            throw new Error(table + " exceeds the limit of " + limits[table] + " records.");
        }
        input[table].forEach(function (row, index) {
            if (!row || typeof row !== "object" || Array.isArray(row)
                    || Object.keys(row).some(function (key) {
                        return !DATASET_ROW_FIELDS[table].includes(key);
                    })) {
                throw new Error(table + " row " + (index + 1) + " contains unsupported fields.");
            }
        });
    });

    function validateIdRows(table) {
        const ids = new Set();
        input[table].forEach(function (row, index) {
            if (!row || typeof row !== "object" || Array.isArray(row)
                    || typeof row.id !== "string" || !row.id.trim() || row.id.length > 120) {
                throw new Error(table + " row " + (index + 1) + " needs a stable ID.");
            }
            if (ids.has(row.id)) throw new Error(table + " contains duplicate ID " + row.id + ".");
            ids.add(row.id);
        });
        return ids;
    }

    function validPoint(point) {
        return Array.isArray(point) && point.length === 2
            && point.every(Number.isFinite)
            && point[0] >= -180 && point[0] <= 180
            && point[1] >= -90 && point[1] <= 90;
    }

    function validateLine(points, label, minimum) {
        if (!Array.isArray(points) || points.length < minimum || !points.every(validPoint)) {
            throw new Error(label + " must contain at least " + minimum + " valid [longitude, latitude] points.");
        }
    }

    function optionalTripReference(row, trips, label) {
        if (row.trip_id !== undefined && row.trip_id !== null && row.trip_id !== ""
                && !trips.has(row.trip_id)) {
            throw new Error(label + " references missing trip " + row.trip_id + ".");
        }
    }

    const cityIds = validateIdRows("cities");
    const visitIds = validateIdRows("city_visits");
    const tripIds = validateIdRows("trips");
    const tripCityIds = validateIdRows("trip_cities");
    const detailIds = validateIdRows("trip_details");
    const flightIds = validateIdRows("flights");
    const railIds = validateIdRows("rail_trips");
    const roadIds = validateIdRows("road_trips");
    const skiSessionIds = validateIdRows("ski_sessions");
    const bikeRideIds = validateIdRows("bike_rides");
    void visitIds; void tripCityIds; void detailIds; void flightIds; void railIds; void roadIds;
    void skiSessionIds; void bikeRideIds;

    input.cities.forEach(function (city) {
        if (typeof city.name !== "string" || !city.name.trim() || city.name.length > 120
                || typeof city.country !== "string" || !city.country.trim() || city.country.length > 120
                || !validPoint(city.coordinates)
                || (city.lived_here !== undefined && typeof city.lived_here !== "boolean")) {
            throw new Error("City " + city.id + " needs a name, country, valid coordinates, and residence flag.");
        }
    });

    input.trips.forEach(function (trip) {
        if (typeof trip.title !== "string" || !trip.title.trim() || trip.title.length > 160) {
            throw new Error("Trip " + trip.id + " needs a title.");
        }
        const hasStart = typeof trip.start_date === "string" && isValidFlightDate(trip.start_date);
        const hasEnd = typeof trip.end_date === "string" && isValidFlightDate(trip.end_date);
        if ((trip.start_date || trip.end_date) && (!hasStart || !hasEnd || trip.start_date > trip.end_date)) {
            throw new Error("Trip " + trip.id + " must have a valid start and end date in chronological order.");
        }
        if (!Array.isArray(trip.points) || trip.points.length < 1 || !trip.points.every(validPoint)) {
            throw new Error("Trip " + trip.id + " needs at least one valid overview point.");
        }
    });

    input.city_visits.forEach(function (visit) {
        if (!cityIds.has(visit.city_id) || typeof visit.date !== "string"
                || !/^\d{4}-(0[1-9]|1[0-2])-01$/.test(visit.date)
                || !Number.isInteger(visit.stay_days) || visit.stay_days < 0 || visit.stay_days > 3660) {
            throw new Error("City visit " + visit.id + " needs a valid city, month, and stay-day count.");
        }
        optionalTripReference(visit, tripIds, "City visit " + visit.id);
        if (visit.title !== undefined && (typeof visit.title !== "string" || visit.title.length > 120)) {
            throw new Error("City visit " + visit.id + " has an invalid title.");
        }
    });

    const tripCityPairs = new Set();
    input.trip_cities.forEach(function (link) {
        if (!tripIds.has(link.trip_id) || !cityIds.has(link.city_id)) {
            throw new Error("Trip-city link " + link.id + " references a missing trip or city.");
        }
        const pair = link.trip_id + "|" + link.city_id;
        if (tripCityPairs.has(pair)) throw new Error("A trip cannot contain the same city twice in its city list.");
        tripCityPairs.add(pair);
    });

    input.trip_details.forEach(function (detail) {
        if (!tripIds.has(detail.trip_id) || typeof detail.name !== "string" || !detail.name.trim()) {
            throw new Error("Trip detail " + detail.id + " needs an existing trip and a name.");
        }
        if (detail.type === "poi") {
            if (!validPoint(detail.coordinates)) throw new Error("POI " + detail.id + " has invalid coordinates.");
        } else if (detail.type === "track") {
            validateLine(detail.coordinates, "Track " + detail.id, 2);
        } else {
            throw new Error("Trip detail " + detail.id + " has an unsupported type.");
        }
    });

    const airportCodes = new Set();
    input.airports.forEach(function (airport) {
        if (!airport || !/^[A-Z0-9]{3}$/.test(airport.code) || airportCodes.has(airport.code)
                || !cityIds.has(airport.city_id) || !validPoint(airport.coordinates)) {
            throw new Error("Airport records need unique IATA codes, a linked city, and valid coordinates.");
        }
        airportCodes.add(airport.code);
    });

    input.flights.forEach(function (flight) {
        if (typeof flight.origin !== "string" || !airportCodes.has(flight.origin)
                || typeof flight.destination !== "string" || !airportCodes.has(flight.destination)
                || flight.origin === flight.destination
                || (flight.date !== null && flight.date !== undefined && !isValidFlightDate(flight.date))
                || typeof flight.schematic !== "boolean") {
            throw new Error("Flight " + flight.id + " needs valid airports, date, and route type.");
        }
        optionalTripReference(flight, tripIds, "Flight " + flight.id);
        if (flight.route_geometry !== undefined) validateLine(flight.route_geometry, "Flight route " + flight.id, 2);
        if (flight.flight_number !== undefined && /ticket/i.test(flight.flight_number)) {
            throw new Error("Flight records must not contain ticket numbers.");
        }
    });

    ["rail_trips", "road_trips"].forEach(function (table) {
        input[table].forEach(function (route) {
            if (typeof route.name !== "string" || !route.name.trim()) {
                throw new Error(table + " record " + route.id + " needs a route name.");
            }
            optionalTripReference(route, tripIds, table + " record " + route.id);
            validateLine(route.coordinates, table + " record " + route.id, 2);
        });
    });

    input.ski_sessions.forEach(function (session) {
        if (typeof session.date !== "string" || !isValidFlightDate(session.date)
                || typeof session.resort !== "string" || !session.resort.trim() || session.resort.length > 160) {
            throw new Error("Ski session " + session.id + " needs a valid date and resort name.");
        }
        if (session.city_id !== undefined && session.city_id !== null && session.city_id !== ""
                && !cityIds.has(session.city_id)) {
            throw new Error("Ski session " + session.id + " references a missing city.");
        }
        if (session.coordinates !== undefined && session.coordinates !== null && !validPoint(session.coordinates)) {
            throw new Error("Ski session " + session.id + " has invalid resort coordinates.");
        }
        ["vertical_m", "runs"].forEach(function (field) {
            if (session[field] !== undefined && (!Number.isInteger(session[field])
                    || session[field] < 0 || session[field] > 100000)) {
                throw new Error("Ski session " + session.id + " has an invalid " + field + " value.");
            }
        });
        if (session.notes !== undefined && (typeof session.notes !== "string" || session.notes.length > 2000)) {
            throw new Error("Ski session " + session.id + " has invalid notes.");
        }
    });

    input.bike_rides.forEach(function (ride) {
        if (typeof ride.date !== "string" || !isValidFlightDate(ride.date)
                || typeof ride.name !== "string" || !ride.name.trim() || ride.name.length > 160) {
            throw new Error("Bike ride " + ride.id + " needs a valid date and name.");
        }
        ["distance_km", "elevation_gain_m", "duration_min"].forEach(function (field) {
            if (ride[field] !== undefined && (!Number.isFinite(ride[field]) || ride[field] < 0
                    || ride[field] > 100000)) {
                throw new Error("Bike ride " + ride.id + " has an invalid " + field + " value.");
            }
        });
        if (ride.route_geometry !== undefined && ride.route_geometry !== null) {
            validateLine(ride.route_geometry, "Bike ride " + ride.id + " route", 2);
        }
        if (ride.notes !== undefined && (typeof ride.notes !== "string" || ride.notes.length > 2000)) {
            throw new Error("Bike ride " + ride.id + " has invalid notes.");
        }
    });

    return input;
}

function isValidFlightDate(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return false;
    }
    const parsedDate = new Date(date + "T00:00:00.000Z");
    return Number.isFinite(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === date;
}

function serializeFlightYaml(input) {
    const data = validateFlightData(input);
    const lines = [
        "# Personal flight routes. Coordinates are approximate airport locations.",
        "# Ticket numbers are intentionally not stored.",
        "airports:"
    ];
    Object.keys(data.airports).sort().forEach(function (code) {
        const airport = data.airports[code];
        lines.push("  " + code + ": {city: " + JSON.stringify(airport.city)
            + ", country: " + JSON.stringify(airport.country)
            + ", coordinates: [" + airport.coordinates.join(", ") + "]}");
    });
    lines.push("", "flights:");
    data.flights.slice().sort(function (a, b) {
        return b.date.localeCompare(a.date);
    }).forEach(function (flight) {
        lines.push(
            "  - date: " + JSON.stringify(flight.date),
            "    origin: " + flight.origin,
            "    destination: " + flight.destination
        );
        if (flight.airline) {
            lines.push("    airline: " + JSON.stringify(flight.airline));
        }
        if (flight.flight_number) {
            lines.push("    flight_number: " + JSON.stringify(flight.flight_number));
        }
    });
    return lines.join("\n") + "\n";
}

function normalizeTrip(trip) {
    const result = {
        date: trip.date,
        date_precision: "month",
        city: trip.city.trim(),
        country: trip.country.trim(),
        coordinates: trip.coordinates.map(function (coordinate) {
            return Math.round(coordinate * 100) / 100;
        }),
        stay_days: trip.stay_days
    };
    OPTIONAL_TRIP_KEYS.forEach(function (key) {
        if (trip[key] !== undefined && trip[key] !== "") {
            result[key] = trip[key].trim();
        }
    });
    if (trip.lived_here === true) {
        result.lived_here = true;
    }
    return result;
}

function validateTrips(input) {
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_TRIPS) {
        throw new Error("Travel data must contain between 1 and " + MAX_TRIPS + " stays.");
    }
    return input.map(function (trip, index) {
        const row = index + 1;
        if (!trip || typeof trip !== "object" || Array.isArray(trip)) {
            throw new Error("Record " + row + " must be an object.");
        }
        const allowed = new Set(TRIP_KEYS.concat(OPTIONAL_TRIP_KEYS, OPTIONAL_BOOLEAN_TRIP_KEYS));
        if (Object.keys(trip).some(function (key) { return !allowed.has(key); })) {
            throw new Error("Record " + row + " contains an unsupported field.");
        }
        if (typeof trip.date !== "string" || !/^\d{4}-(0[1-9]|1[0-2])-01$/.test(trip.date)) {
            throw new Error("Record " + row + " must use the first day of a month as its date.");
        }
        const monthDate = new Date(trip.date + "T00:00:00Z");
        if (!Number.isFinite(monthDate.getTime()) || monthDate.toISOString().slice(0, 10) !== trip.date) {
            throw new Error("Record " + row + " has an invalid month.");
        }
        if (trip.date_precision !== "month") {
            throw new Error("Record " + row + " must keep month-level date precision.");
        }
        if (typeof trip.city !== "string" || !trip.city.trim() || trip.city.length > 120
                || typeof trip.country !== "string" || !trip.country.trim() || trip.country.length > 120) {
            throw new Error("Record " + row + " needs a city and country / area (up to 120 characters each).");
        }
        if (!Array.isArray(trip.coordinates) || trip.coordinates.length !== 2
                || !trip.coordinates.every(Number.isFinite)
                || trip.coordinates[0] < -90 || trip.coordinates[0] > 90
                || trip.coordinates[1] < -180 || trip.coordinates[1] > 180
                || trip.coordinates.some(function (value) {
                    return Math.abs(value * 100 - Math.round(value * 100)) > 1e-7;
                })) {
            throw new Error("Record " + row + " coordinates must be valid and rounded to two decimal places.");
        }
        if (!Number.isInteger(trip.stay_days) || trip.stay_days < 0 || trip.stay_days > 3660) {
            throw new Error("Record " + row + " stay_days must be a whole number from 0 to 3660.");
        }
        if (trip.lived_here !== undefined && typeof trip.lived_here !== "boolean") {
            throw new Error("Record " + row + " lived_here must be a boolean.");
        }
        if (trip.title !== undefined && (typeof trip.title !== "string" || trip.title.length > 120)) {
            throw new Error("Record " + row + " has an invalid title.");
        }
        if (trip.description !== undefined
                && (typeof trip.description !== "string" || trip.description.length > 2000)) {
            throw new Error("Record " + row + " has an invalid description.");
        }
        if (trip.photo !== undefined) {
            let photoUrl;
            try {
                photoUrl = new URL(trip.photo);
            } catch (error) {
                throw new Error("Record " + row + " has an invalid photo URL.");
            }
            if (photoUrl.protocol !== "https:" || trip.photo.length > 2048) {
                throw new Error("Record " + row + " photo URLs must use HTTPS and be under 2048 characters.");
            }
        }
        return normalizeTrip(trip);
    });
}

function serializeTripYaml(input) {
    const trips = validateTrips(input).sort(function (a, b) {
        return a.date.localeCompare(b.date) || a.city.localeCompare(b.city) || a.country.localeCompare(b.country);
    });
    const lines = [YAML_HEADER];
    trips.forEach(function (trip) {
        lines.push(
            "- date: " + JSON.stringify(trip.date),
            "  date_precision: month",
            "  city: " + JSON.stringify(trip.city),
            "  country: " + JSON.stringify(trip.country),
            "  coordinates: [" + trip.coordinates.map(function (value) { return value.toFixed(2); }).join(", ") + "]",
            "  stay_days: " + trip.stay_days
        );
        OPTIONAL_TRIP_KEYS.forEach(function (key) {
            if (trip[key] !== undefined) {
                lines.push("  " + key + ": " + JSON.stringify(trip[key]));
            }
        });
        if (trip.lived_here === true) {
            lines.push("  lived_here: true");
        }
    });
    return lines.join("\n") + "\n";
}

function decodeBase64Utf8(value) {
    const binary = atob(value.replace(/\s/g, ""));
    const bytes = Uint8Array.from(binary, function (character) { return character.charCodeAt(0); });
    return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8(value) {
    const bytes = new TextEncoder().encode(value);
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
}

function githubHeaders(token) {
    return {
        "Accept": "application/vnd.github+json",
        "Authorization": "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "KhanLiu-travel-admin"
    };
}

function fileUrl(env, path) {
    if (typeof path !== "string" || !path) throw new Error("A GitHub data path is required.");
    return "https://api.github.com/repos/" + env.GITHUB_REPOSITORY
        + "/contents/" + path + "?ref=" + encodeURIComponent(env.GITHUB_BRANCH);
}

async function getTravelDatasetFromGithub(env) {
    const response = await fetch(fileUrl(env, "_data/travel_dataset.json"), {
        headers: githubHeaders(env.GITHUB_WRITE_TOKEN)
    });
    if (!response.ok) {
        console.error("Travel dataset read failed with GitHub status", response.status);
        throw new Error("GitHub could not read the travel dataset (HTTP " + response.status + ").");
    }
    const file = await response.json();
    if (file.encoding !== "base64" || typeof file.content !== "string") {
        throw new Error("GitHub returned an unsupported travel dataset file.");
    }
    let dataset;
    try {
        dataset = JSON.parse(decodeBase64Utf8(file.content));
    } catch (error) {
        throw new Error("The travel dataset is not valid JSON.");
    }
    return validateTravelDataset(dataset);
}

async function saveDataToGithub(env, path, content, message) {
    const url = fileUrl(env, path).replace(/\?ref=.*$/, "");
    const currentResponse = await fetch(url + "?ref=" + encodeURIComponent(env.GITHUB_BRANCH), {
        headers: githubHeaders(env.GITHUB_WRITE_TOKEN)
    });
    if (!currentResponse.ok) {
        console.error("Travel data version read failed with GitHub status", currentResponse.status);
        throw new Error("GitHub could not read the current data file before saving (HTTP "
            + currentResponse.status + ").");
    }
    const currentFile = await currentResponse.json();
    const updateResponse = await fetch(url, {
        method: "PUT",
        headers: Object.assign(githubHeaders(env.GITHUB_WRITE_TOKEN), {
            "Content-Type": "application/json"
        }),
        body: JSON.stringify({
            message: message,
            content: encodeBase64Utf8(content),
            sha: currentFile.sha,
            branch: env.GITHUB_BRANCH
        })
    });
    if (updateResponse.status === 409 || updateResponse.status === 422) {
        console.error("Travel data save conflict or validation failure from GitHub", updateResponse.status);
        throw new Error("GitHub rejected the save, possibly because the file changed. Reload and try again.");
    }
    if (!updateResponse.ok) {
        console.error("Travel data write failed with GitHub status", updateResponse.status);
        throw new Error("GitHub could not save the data file (HTTP " + updateResponse.status + ").");
    }
}

async function saveTravelDatasetToGithub(env, input) {
    const dataset = validateTravelDataset(input);
    const content = JSON.stringify(dataset, null, 2) + "\n";
    if (new TextEncoder().encode(content).length > MAX_REQUEST_BYTES) {
        throw new Error("The travel dataset is too large to save safely.");
    }
    await saveDataToGithub(env, "_data/travel_dataset.json", content,
        "Update normalized travel dataset from admin editor");
    return dataset;
}

function legacyCityKey(name, country) {
    return String(name || "").trim().toLocaleLowerCase()
        + "|" + String(country || "").trim().toLocaleLowerCase();
}

function nextDatasetId(prefix, usedIds) {
    let sequence = 1;
    let id;
    do {
        id = prefix + "-" + String(sequence++).padStart(5, "0");
    } while (usedIds.has(id));
    usedIds.add(id);
    return id;
}

function legacyTripsFromDataset(dataset) {
    const cities = new Map(dataset.cities.map(function (city) { return [city.id, city]; }));
    return dataset.city_visits.map(function (visit) {
        const city = cities.get(visit.city_id);
        const trip = {
            date: visit.date,
            date_precision: "month",
            city: city.name,
            country: city.country,
            coordinates: [Math.round(city.coordinates[1] * 100) / 100,
                Math.round(city.coordinates[0] * 100) / 100],
            stay_days: visit.stay_days
        };
        ["title", "description", "photo"].forEach(function (key) {
            if (visit[key] !== undefined) trip[key] = visit[key];
        });
        if (city.lived_here === true) trip.lived_here = true;
        return trip;
    });
}

function mergeLegacyTripsIntoDataset(dataset, legacyTrips) {
    const cityKeys = new Map();
    const cityIds = new Set();
    const visitedCityKeys = new Set();
    const livedCityKeys = new Set();
    legacyTrips.forEach(function (trip) {
        const key = legacyCityKey(trip.city, trip.country);
        visitedCityKeys.add(key);
        if (trip.lived_here === true) livedCityKeys.add(key);
    });
    dataset.cities.forEach(function (city) {
        cityKeys.set(legacyCityKey(city.name, city.country), city);
        cityIds.add(city.id);
    });
    const visitIds = new Set(dataset.city_visits.map(function (visit) { return visit.id; }));
    const visitQueues = new Map();
    dataset.city_visits.forEach(function (visit) {
        const signature = [visit.city_id, visit.date, visit.stay_days].join("|");
        if (!visitQueues.has(signature)) visitQueues.set(signature, []);
        visitQueues.get(signature).push(visit);
    });
    const claimedVisitIds = new Set();
    const nextVisits = legacyTrips.map(function (trip, index) {
        const key = legacyCityKey(trip.city, trip.country);
        let city = cityKeys.get(key);
        if (!city) {
            city = {
                id: nextDatasetId("city-legacy", cityIds),
                name: trip.city,
                country: trip.country,
                coordinates: [trip.coordinates[1], trip.coordinates[0]],
                lived_here: trip.lived_here === true
            };
            dataset.cities.push(city);
            cityKeys.set(key, city);
        } else if (trip.lived_here === true) {
            city.lived_here = true;
        }

        const signature = [city.id, trip.date, trip.stay_days].join("|");
        const queue = visitQueues.get(signature) || [];
        let previous = queue.find(function (visit) { return !claimedVisitIds.has(visit.id); }) || null;
        if (!previous && dataset.city_visits[index]
                && !claimedVisitIds.has(dataset.city_visits[index].id)) {
            previous = dataset.city_visits[index];
        }
        if (previous) claimedVisitIds.add(previous.id);
        const visit = {
            id: previous ? previous.id : nextDatasetId("visit-legacy", visitIds),
            city_id: city.id,
            date: trip.date,
            date_precision: "month",
            stay_days: trip.stay_days
        };
        ["title", "description", "photo"].forEach(function (field) {
            if (trip[field] !== undefined) visit[field] = trip[field];
        });
        if (previous && previous.trip_id && previous.city_id === city.id && previous.date === trip.date) {
            visit.trip_id = previous.trip_id;
        }
        return visit;
    });

    dataset.city_visits.forEach(function (visit) {
        if (visit.id.startsWith("visit-import-") && !claimedVisitIds.has(visit.id)) {
            nextVisits.push(visit);
        }
    });
    dataset.cities.forEach(function (city) {
        const key = legacyCityKey(city.name, city.country);
        if (visitedCityKeys.has(key)) city.lived_here = livedCityKeys.has(key);
    });
    dataset.city_visits = nextVisits;
    return validateTravelDataset(dataset);
}

function legacyFlightsFromDataset(dataset) {
    const cities = new Map(dataset.cities.map(function (city) { return [city.id, city]; }));
    const airports = Object.create(null);
    dataset.airports.forEach(function (airport) {
        const city = cities.get(airport.city_id);
        if (!city) return;
        airports[airport.code] = {
            city: city.name,
            country: city.country,
            coordinates: [airport.coordinates[1], airport.coordinates[0]]
        };
    });
    const flights = dataset.flights.filter(function (flight) {
        return typeof flight.date === "string";
    }).map(function (flight) {
        const result = {
            date: flight.date,
            origin: flight.origin,
            destination: flight.destination
        };
        if (flight.airline) result.airline = flight.airline;
        if (flight.flight_number) result.flight_number = flight.flight_number;
        return result;
    });
    return { airports: airports, flights: flights };
}

function mergeLegacyFlightsIntoDataset(dataset, legacyFlightData) {
    const cityKeys = new Map();
    const cityIds = new Set();
    dataset.cities.forEach(function (city) {
        cityKeys.set(legacyCityKey(city.name, city.country), city);
        cityIds.add(city.id);
    });
    const airportsByCode = new Map(dataset.airports.map(function (airport) { return [airport.code, airport]; }));
    Object.keys(legacyFlightData.airports).forEach(function (code) {
        const source = legacyFlightData.airports[code];
        const key = legacyCityKey(source.city, source.country);
        let city = cityKeys.get(key);
        if (!city) {
            city = {
                id: nextDatasetId("city-legacy", cityIds),
                name: source.city,
                country: source.country,
                coordinates: [source.coordinates[1], source.coordinates[0]],
                lived_here: false
            };
            dataset.cities.push(city);
            cityKeys.set(key, city);
        }
        const airport = {
            code: code,
            city_id: city.id,
            coordinates: [source.coordinates[1], source.coordinates[0]]
        };
        airportsByCode.set(code, airport);
    });
    dataset.airports = Array.from(airportsByCode.values());

    const existingFlights = dataset.flights.filter(function (flight) {
        return typeof flight.date === "string";
    });
    const retainedUndatedFlights = dataset.flights.filter(function (flight) {
        return typeof flight.date !== "string";
    });
    const flightIds = new Set(dataset.flights.map(function (flight) { return flight.id; }));
    const claimedIds = new Set();
    const nextFlights = legacyFlightData.flights.map(function (flight, index) {
        const signature = [flight.date, flight.origin, flight.destination,
            flight.airline || "", flight.flight_number || ""].join("|");
        let previous = existingFlights.find(function (candidate) {
            return !claimedIds.has(candidate.id)
                && [candidate.date, candidate.origin, candidate.destination,
                    candidate.airline || "", candidate.flight_number || ""].join("|") === signature;
        }) || null;
        if (!previous && existingFlights[index] && !claimedIds.has(existingFlights[index].id)) {
            previous = existingFlights[index];
        }
        if (previous) claimedIds.add(previous.id);
        const next = {
            id: previous ? previous.id : nextDatasetId("flight-legacy", flightIds),
            date: flight.date,
            origin: flight.origin,
            destination: flight.destination,
            schematic: previous ? previous.schematic : false
        };
        if (flight.airline) next.airline = flight.airline;
        if (flight.flight_number) next.flight_number = flight.flight_number;
        if (previous && previous.trip_id) next.trip_id = previous.trip_id;
        if (previous && previous.route_geometry
                && previous.origin === flight.origin && previous.destination === flight.destination) {
            next.route_geometry = previous.route_geometry;
        }
        return next;
    });
    dataset.flights = nextFlights.concat(retainedUndatedFlights);
    return validateTravelDataset(dataset);
}

async function getAuthorizedSession(request, env) {
    const authorization = request.headers.get("Authorization") || "";
    const match = /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(authorization);
    if (!match) {
        return null;
    }
    const key = "session:" + match[1];
    const value = await env.TRAVEL_ADMIN_AUTHy.get(key);
    if (!value) {
        return null;
    }
    let session;
    try {
        session = JSON.parse(value);
    } catch (error) {
        await env.TRAVEL_ADMIN_AUTHy.delete(key);
        return null;
    }
    if (!session || typeof session.login !== "string" || !Number.isFinite(session.expiresAt)
            || session.expiresAt <= Date.now()
            || session.login.toLowerCase() !== env.ADMIN_GITHUB_LOGIN.toLowerCase()) {
        await env.TRAVEL_ADMIN_AUTHy.delete(key);
        return null;
    }
    return { token: match[1], key: key, login: session.login };
}

function redirectResponse(url) {
    return new Response(null, {
        status: 302,
        headers: {
            "Location": url,
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff"
        }
    });
}

async function handleLogin(request, env, url) {
    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientIp));
    const rateLimitKey = "login-rate:" + encodeBase64Url(new Uint8Array(ipDigest));
    const attempts = Number(await env.TRAVEL_ADMIN_AUTHy.get(rateLimitKey) || 0);
    if (attempts >= MAX_LOGIN_ATTEMPTS) {
        return redirectResponse(env.SITE_ORIGIN + "/admin/#error=rate_limited");
    }
    await env.TRAVEL_ADMIN_AUTHy.put(rateLimitKey, String(attempts + 1), { expirationTtl: STATE_TTL_SECONDS });
    const state = randomToken();
    await env.TRAVEL_ADMIN_AUTHy.put("oauth-state:" + state, "1", { expirationTtl: STATE_TTL_SECONDS });
    const callback = new URL("/auth/callback", url.origin).toString();
    const authorize = new URL("https://github.com/login/oauth/authorize");
    authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
    authorize.searchParams.set("redirect_uri", callback);
    authorize.searchParams.set("scope", "read:user");
    authorize.searchParams.set("state", state);
    authorize.searchParams.set("allow_signup", "false");
    return redirectResponse(authorize.toString());
}

async function handleCallback(request, env, url) {
    const state = url.searchParams.get("state") || "";
    const stateKey = "oauth-state:" + state;
    const stateValue = /^[A-Za-z0-9_-]{40,64}$/.test(state)
        ? await env.TRAVEL_ADMIN_AUTHy.get(stateKey)
        : null;
    if (!stateValue) {
        return redirectResponse(env.SITE_ORIGIN + "/admin/#error=invalid_state");
    }
    await env.TRAVEL_ADMIN_AUTHy.delete(stateKey);
    const code = url.searchParams.get("code");
    if (!code || url.searchParams.has("error")) {
        return redirectResponse(env.SITE_ORIGIN + "/admin/#error=oauth_denied");
    }

    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { "Accept": "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
            client_id: env.GITHUB_CLIENT_ID,
            client_secret: env.GITHUB_CLIENT_SECRET,
            code: code,
            redirect_uri: new URL("/auth/callback", url.origin).toString()
        })
    });
    const tokenResult = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenResult || typeof tokenResult.access_token !== "string") {
        let errorCode = "oauth_exchange";
        if (tokenResult && tokenResult.error === "incorrect_client_credentials") {
            errorCode = "oauth_credentials";
        } else if (tokenResult && tokenResult.error === "redirect_uri_mismatch") {
            errorCode = "oauth_redirect_uri";
        } else if (tokenResult && tokenResult.error === "bad_verification_code") {
            errorCode = "oauth_code";
        }
        console.error("GitHub OAuth code exchange failed with status", tokenResponse.status, errorCode);
        return redirectResponse(env.SITE_ORIGIN + "/admin/#error=" + errorCode);
    }

    const userResponse = await fetch("https://api.github.com/user", {
        headers: githubHeaders(tokenResult.access_token)
    });
    const user = userResponse.ok ? await userResponse.json() : null;
    if (!user || typeof user.login !== "string"
            || user.login.toLowerCase() !== env.ADMIN_GITHUB_LOGIN.toLowerCase()) {
        return redirectResponse(env.SITE_ORIGIN + "/admin/#error=not_authorized");
    }

    const sessionToken = randomToken();
    await env.TRAVEL_ADMIN_AUTHy.put("session:" + sessionToken, JSON.stringify({
        login: user.login,
        expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000
    }), { expirationTtl: SESSION_TTL_SECONDS });
    return redirectResponse(env.SITE_ORIGIN + "/admin/#session=" + encodeURIComponent(sessionToken));
}

async function handleApi(request, env, url) {
    const origin = request.headers.get("Origin");
    if (origin !== env.SITE_ORIGIN) {
        return jsonResponse({ error: "origin_not_allowed" }, 403, corsHeaders(env.SITE_ORIGIN));
    }

    if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders(env.SITE_ORIGIN) });
    }

    const session = await getAuthorizedSession(request, env);
    if (!session) {
        return jsonResponse({ error: "Please sign in again." }, 401, corsHeaders(env.SITE_ORIGIN));
    }

    if (url.pathname === "/api/session" && request.method === "GET") {
        return jsonResponse({ login: session.login }, 200, corsHeaders(env.SITE_ORIGIN));
    }
    if (url.pathname === "/api/logout" && request.method === "POST") {
        await env.TRAVEL_ADMIN_AUTHy.delete(session.key);
        return jsonResponse({ signedOut: true }, 200, corsHeaders(env.SITE_ORIGIN));
    }
    // Keep older open admin tabs working, but translate their requests to the normalized dataset.
    if (url.pathname === "/api/trips" && request.method === "GET") {
        const dataset = await getTravelDatasetFromGithub(env);
        return jsonResponse({ login: session.login, trips: legacyTripsFromDataset(dataset) },
            200, corsHeaders(env.SITE_ORIGIN));
    }
    if (url.pathname === "/api/trips" && request.method === "PUT") {
        const bodyText = await request.text();
        if (new TextEncoder().encode(bodyText).length > MAX_REQUEST_BYTES) {
            return jsonResponse({ error: "The submitted data is too large." }, 413, corsHeaders(env.SITE_ORIGIN));
        }
        let body;
        let trips;
        try {
            body = JSON.parse(bodyText);
            trips = validateTrips(body.trips);
        } catch (error) {
            return jsonResponse({ error: error.message || "The submitted data is not valid JSON." },
                400, corsHeaders(env.SITE_ORIGIN));
        }
        const dataset = mergeLegacyTripsIntoDataset(await getTravelDatasetFromGithub(env), trips);
        const savedDataset = await saveTravelDatasetToGithub(env, dataset);
        return jsonResponse({ login: session.login, trips: legacyTripsFromDataset(savedDataset) },
            200, corsHeaders(env.SITE_ORIGIN));
    }
    if (url.pathname === "/api/flights" && request.method === "GET") {
        const dataset = await getTravelDatasetFromGithub(env);
        const legacyData = legacyFlightsFromDataset(dataset);
        return jsonResponse({ login: session.login, airports: legacyData.airports, flights: legacyData.flights },
            200, corsHeaders(env.SITE_ORIGIN));
    }
    if (url.pathname === "/api/flights" && request.method === "PUT") {
        const bodyText = await request.text();
        if (new TextEncoder().encode(bodyText).length > MAX_REQUEST_BYTES) {
            return jsonResponse({ error: "The submitted data is too large." }, 413, corsHeaders(env.SITE_ORIGIN));
        }
        let body;
        let legacyData;
        try {
            body = JSON.parse(bodyText);
            legacyData = validateFlightData(body);
        } catch (error) {
            return jsonResponse({ error: error.message || "The submitted data is not valid JSON." },
                400, corsHeaders(env.SITE_ORIGIN));
        }
        const dataset = mergeLegacyFlightsIntoDataset(await getTravelDatasetFromGithub(env), legacyData);
        const savedDataset = await saveTravelDatasetToGithub(env, dataset);
        const savedLegacyData = legacyFlightsFromDataset(savedDataset);
        return jsonResponse({ login: session.login, airports: savedLegacyData.airports,
            flights: savedLegacyData.flights }, 200, corsHeaders(env.SITE_ORIGIN));
    }
    if (url.pathname === "/api/dataset" && request.method === "GET") {
        const dataset = await getTravelDatasetFromGithub(env);
        return jsonResponse({ login: session.login, dataset: dataset }, 200, corsHeaders(env.SITE_ORIGIN));
    }
    if (url.pathname === "/api/dataset" && request.method === "PUT") {
        const bodyText = await request.text();
        if (new TextEncoder().encode(bodyText).length > MAX_REQUEST_BYTES) {
            return jsonResponse({ error: "The submitted data is too large." }, 413, corsHeaders(env.SITE_ORIGIN));
        }
        let body;
        try {
            body = JSON.parse(bodyText);
        } catch (error) {
            return jsonResponse({ error: "The submitted data is not valid JSON." }, 400, corsHeaders(env.SITE_ORIGIN));
        }
        let dataset;
        try {
            dataset = validateTravelDataset(body.dataset);
        } catch (error) {
            return jsonResponse({ error: error.message }, 400, corsHeaders(env.SITE_ORIGIN));
        }
        const savedDataset = await saveTravelDatasetToGithub(env, dataset);
        return jsonResponse({ login: session.login, dataset: savedDataset }, 200, corsHeaders(env.SITE_ORIGIN));
    }
    return jsonResponse({ error: "Not found." }, 404, corsHeaders(env.SITE_ORIGIN));
}

async function handleRequest(request, env) {
    const url = new URL(request.url);
    try {
        requireConfiguration(env);
        if (url.pathname === "/auth/login" && request.method === "GET") {
            return await handleLogin(request, env, url);
        }
        if (url.pathname === "/auth/callback" && request.method === "GET") {
            return await handleCallback(request, env, url);
        }
        if (url.pathname.startsWith("/api/")) {
            return await handleApi(request, env, url);
        }
        return jsonResponse({ error: "Not found." }, 404);
    } catch (error) {
        console.error("Travel admin request failed:", error.message);
        const headers = url.pathname.startsWith("/api/") && env.SITE_ORIGIN
            ? corsHeaders(env.SITE_ORIGIN)
            : {};
        return jsonResponse({
            error: error.message || "The admin service could not complete the request."
        }, 500, headers);
    }
}

export {
    decodeBase64Utf8,
    encodeBase64Utf8,
    handleRequest,
    parseTripYaml,
    parseFlightYaml,
    serializeTripYaml,
    serializeFlightYaml,
    validateTravelDataset,
    validateTrips,
    validateFlightData
};

export default {
    fetch: handleRequest
};
