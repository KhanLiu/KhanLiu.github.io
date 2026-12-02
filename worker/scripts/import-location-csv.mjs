import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const inputPath = process.argv[2];
const applyChanges = process.argv.includes("--apply");
const maxCityDistanceKm = 25;

if (!inputPath) {
    console.error("Usage: node worker/scripts/import-location-csv.mjs <local-csv-path> [--apply]");
    process.exit(2);
}

function parseCsvLine(line) {
    const values = [];
    let value = "";
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
        const character = line[index];
        if (character === '"') {
            if (quoted && line[index + 1] === '"') {
                value += '"';
                index += 1;
            } else {
                quoted = !quoted;
            }
        } else if (character === "," && !quoted) {
            values.push(value);
            value = "";
        } else if (character !== "\r") {
            value += character;
        }
    }
    values.push(value);
    return values;
}

function timeZoneForCity(city) {
    const country = city.country.toLocaleLowerCase();
    const name = city.name.toLocaleLowerCase();
    if (country === "china" || country === "hong kong" || country === "taiwan") return "Asia/Shanghai";
    if (country === "germany") return "Europe/Berlin";
    if (country === "austria") return "Europe/Vienna";
    if (country === "finland") return "Europe/Helsinki";
    if (country === "sweden") return "Europe/Stockholm";
    if (country === "malta") return "Europe/Malta";
    if (country === "italy") return "Europe/Rome";
    if (country === "spain") return "Europe/Madrid";
    if (country === "united kingdom") return "Europe/London";
    if (country === "south africa") return "Africa/Johannesburg";
    if (country === "japan") return "Asia/Tokyo";
    if (country === "singapore") return "Asia/Singapore";
    if (country === "canada") {
        if (name.includes("vancouver")) return "America/Vancouver";
        if (name.includes("calgary")) return "America/Edmonton";
        if (name.includes("toronto") || name.includes("ottawa") || name.includes("niagara")
                || name.includes("quebec") || name.includes("montreal")) return "America/Toronto";
        return "America/Toronto";
    }
    if (country === "india") return "Asia/Kolkata";
    if (country === "thailand") return "Asia/Bangkok";
    if (country === "malaysia") return "Asia/Kuala_Lumpur";
    return "UTC";
}

const formatters = new Map();
function localDateAndHour(timestamp, timeZone) {
    if (!formatters.has(timeZone)) {
        formatters.set(timeZone, new Intl.DateTimeFormat("en-CA", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            hourCycle: "h23"
        }));
    }
    const parts = formatters.get(timeZone).formatToParts(new Date(timestamp));
    const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return { date: value.year + "-" + value.month + "-" + value.day, hour: Number(value.hour) };
}

function haversineKm(a, b) {
    const radians = (value) => value * Math.PI / 180;
    const latitudeA = radians(a[1]);
    const latitudeB = radians(b[1]);
    const deltaLatitude = latitudeB - latitudeA;
    const deltaLongitude = radians(b[0] - a[0]);
    const h = Math.sin(deltaLatitude / 2) ** 2
        + Math.cos(latitudeA) * Math.cos(latitudeB) * Math.sin(deltaLongitude / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function findCity(point, cities) {
    let nearest = null;
    let distance = Infinity;
    cities.forEach((city) => {
        const candidate = haversineKm(point, city.coordinates);
        if (candidate < distance) {
            nearest = city;
            distance = candidate;
        }
    });
    return distance <= maxCityDistanceKm ? { city: nearest, distance } : null;
}

const datasetPath = path.join(root, "_data", "travel_dataset.json");
const dataset = JSON.parse(fs.readFileSync(datasetPath, "utf8"));
const raw = fs.readFileSync(inputPath);
let encoding = "utf-8";
let offset = 0;
if (raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) offset = 3;
else if (raw[0] === 0xff && raw[1] === 0xfe) { encoding = "utf-16le"; offset = 2; }
else if (raw[0] === 0xfe && raw[1] === 0xff) { encoding = "utf-16be"; offset = 2; }
const content = new TextDecoder(encoding).decode(raw.subarray(offset));
const lines = content.split("\n");
const header = parseCsvLine(lines.shift() || "").map((name) => name.trim());
const columns = Object.fromEntries(header.map((name, index) => [name, index]));
["geoTime", "horizontalAccuracy", "speed"].forEach((required) => {
    if (columns[required] === undefined) throw new Error("Missing required location column: " + required);
});
if (columns.wgsLatitude === undefined || columns.wgsLongitude === undefined) {
    if (columns.latitude === undefined || columns.longitude === undefined) {
        throw new Error("The CSV needs WGS84 coordinates or latitude/longitude columns.");
    }
}

const cities = dataset.cities.filter((city) => Array.isArray(city.coordinates));
const cityById = new Map(cities.map((city) => [city.id, city]));
const rowsByCityAndDate = new Map();
const totals = {
    rows: 0,
    malformedRows: 0,
    validFixes: 0,
    accuracyRejected: 0,
    speedRejected: 0,
    invalidCoordinates: 0,
    unmatchedFixes: 0,
    matchedFixes: 0
};
let minTimestamp = Infinity;
let maxTimestamp = -Infinity;

lines.forEach((line) => {
    if (!line) return;
    totals.rows += 1;
    const row = parseCsvLine(line);
    const timestamp = Number(row[columns.geoTime]);
    const accuracy = Number(row[columns.horizontalAccuracy]);
    const speed = Number(row[columns.speed]);
    if (!Number.isFinite(timestamp) || row.length < header.length) {
        totals.malformedRows += 1;
        return;
    }
    minTimestamp = Math.min(minTimestamp, timestamp);
    maxTimestamp = Math.max(maxTimestamp, timestamp);
    if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) {
        totals.accuracyRejected += 1;
        return;
    }
    if (!Number.isFinite(speed) || speed < 0 || speed > 2) {
        totals.speedRejected += 1;
        return;
    }
    const latitudeIndex = columns.wgsLatitude === undefined ? columns.latitude : columns.wgsLatitude;
    const longitudeIndex = columns.wgsLongitude === undefined ? columns.longitude : columns.wgsLongitude;
    const point = [Number(row[longitudeIndex]), Number(row[latitudeIndex])];
    if (!point.every(Number.isFinite) || Math.abs(point[0]) > 180 || Math.abs(point[1]) > 90) {
        totals.invalidCoordinates += 1;
        return;
    }
    totals.validFixes += 1;
    const match = findCity(point, cities);
    if (!match) {
        totals.unmatchedFixes += 1;
        return;
    }
    totals.matchedFixes += 1;
    const local = localDateAndHour(timestamp, timeZoneForCity(match.city));
    const key = match.city.id + "|" + local.date;
    if (!rowsByCityAndDate.has(key)) {
        rowsByCityAndDate.set(key, {
            cityId: match.city.id,
            date: local.date,
            timezone: timeZoneForCity(match.city),
            nightFixes: 0,
            dayFixes: 0,
            minTimestamp: timestamp,
            maxTimestamp: timestamp
        });
    }
    const bucket = rowsByCityAndDate.get(key);
    bucket.minTimestamp = Math.min(bucket.minTimestamp, timestamp);
    bucket.maxTimestamp = Math.max(bucket.maxTimestamp, timestamp);
    if (local.hour >= 20 || local.hour < 6) bucket.nightFixes += 1;
    else bucket.dayFixes += 1;
});

const cityDateRows = Array.from(rowsByCityAndDate.values());
const byDate = new Map();
cityDateRows.filter((row) => row.nightFixes > 0).forEach((row) => {
    if (!byDate.has(row.date)) byDate.set(row.date, []);
    byDate.get(row.date).push(row);
});
const nights = Array.from(byDate.entries()).map(([date, rows]) => {
    rows.sort((a, b) => b.nightFixes - a.nightFixes || a.cityId.localeCompare(b.cityId));
    return { date, cityId: rows[0].cityId };
}).sort((a, b) => a.date.localeCompare(b.date));

const generatedVisits = [];
const nightsByCityAndMonth = new Map();
nights.forEach((night) => {
    const month = night.date.slice(0, 7) + "-01";
    const key = night.cityId + "|" + month;
    nightsByCityAndMonth.set(key, (nightsByCityAndMonth.get(key) || 0) + 1);
});
nightsByCityAndMonth.forEach((stayDays, key) => {
    const [cityId, month] = key.split("|");
    generatedVisits.push({ city_id: cityId, date: month, date_precision: "month", stay_days: stayDays });
});

cityDateRows.filter((row) => row.nightFixes === 0 && row.dayFixes >= 3
        && row.maxTimestamp - row.minTimestamp >= 2 * 60 * 60 * 1000)
    .forEach((row) => generatedVisits.push({
        city_id: row.cityId,
        date: row.date.slice(0, 7) + "-01",
        date_precision: "month",
        stay_days: 0
    }));

const currentMonthlyTotals = new Map();
dataset.city_visits.forEach((visit) => {
    const monthKey = visit.city_id + "|" + visit.date;
    const month = currentMonthlyTotals.get(monthKey) || { nights: 0 };
    month.nights += visit.stay_days;
    currentMonthlyTotals.set(monthKey, month);
});
const generatedMonthlyTotals = new Map();
generatedVisits.forEach((visit) => {
    const monthKey = visit.city_id + "|" + visit.date;
    const month = generatedMonthlyTotals.get(monthKey) || { nights: 0 };
    month.nights += visit.stay_days;
    generatedMonthlyTotals.set(monthKey, month);
});
let matchingCityMonths = 0;
let changedCityMonths = 0;
let newCityMonths = 0;
let monthsWithMoreExistingNights = 0;
let totalNightDifference = 0;
let additionalNightsEligibleForImport = 0;
generatedMonthlyTotals.forEach((month, key) => {
    const current = currentMonthlyTotals.get(key);
    if (!current) {
        newCityMonths += 1;
        totalNightDifference += month.nights;
        additionalNightsEligibleForImport += month.nights;
    } else if (current.nights === month.nights) {
        matchingCityMonths += 1;
    } else {
        changedCityMonths += 1;
        totalNightDifference += month.nights - current.nights;
        if (current.nights > month.nights) monthsWithMoreExistingNights += 1;
    }
});

const report = {
    encoding,
    inputRows: totals.rows,
    malformedRows: totals.malformedRows,
    dateRange: [new Date(minTimestamp).toISOString().slice(0, 7), new Date(maxTimestamp).toISOString().slice(0, 7)],
    quality: totals,
    matchedCities: new Set(cityDateRows.map((row) => row.cityId)).size,
    maximumCityMatchDistanceKm: maxCityDistanceKm,
    detectedOvernightNights: nights.length,
    totalDetectedNights: generatedVisits.reduce((sum, visit) => sum + visit.stay_days, 0),
    generatedCityVisitRows: generatedVisits.length,
    currentCityVisitRows: dataset.city_visits.length,
    currentOvernightNights: dataset.city_visits.reduce((sum, visit) => sum + visit.stay_days, 0),
    cityMonthComparison: {
        matchingCityMonths,
        changedCityMonths,
        newCityMonths,
        monthsWithMoreExistingNights,
        totalNightDifference,
        additionalNightsEligibleForImport
    },
    generatedMonthRange: generatedVisits.length ? [
        generatedVisits.map((visit) => visit.date).sort()[0].slice(0, 7),
        generatedVisits.map((visit) => visit.date).sort().slice(-1)[0].slice(0, 7)
    ] : []
};

if (applyChanges) {
    const nextVisits = dataset.city_visits.slice();
    const usedIds = new Set(nextVisits.map((visit) => visit.id));
    let idSequence = 1;
    let rowsAdded = 0;
    let nightsAdded = 0;
    generatedMonthlyTotals.forEach((month, key) => {
        const existing = currentMonthlyTotals.get(key);
        if (existing) return;
        const split = key.split("|");
        let id;
        do {
            id = "visit-import-" + String(idSequence++).padStart(4, "0");
        } while (usedIds.has(id));
        usedIds.add(id);
        nextVisits.push({
            id: id,
            city_id: split[0],
            date: split[1],
            date_precision: "month",
            stay_days: month.nights
        });
        rowsAdded += 1;
        nightsAdded += month.nights;
    });
    dataset.city_visits = nextVisits;
    fs.writeFileSync(datasetPath, JSON.stringify(dataset, null, 2) + "\n", "utf8");
    report.applied = true;
    report.rowsAdded = rowsAdded;
    report.nightsAdded = nightsAdded;
    report.existingRowsReplaced = 0;
} else {
    report.applied = false;
    report.nextStep = "Review this aggregate report; rerun with --apply to add only city-months with no existing visit record. Conflicting months and existing rows are left untouched, and raw fixes are never copied to the dataset.";
}

console.log(JSON.stringify(report, null, 2));
