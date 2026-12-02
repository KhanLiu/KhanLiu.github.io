(function () {
    "use strict";

    var apiUrl = document.querySelector('meta[name="travel-admin-api"]').content.trim().replace(/\/+$/, "");
    var configured = /^https:\/\/khanliu-travel-admin\.[a-z0-9-]+\.workers\.dev$/i.test(apiUrl);
    var tokenKey = "travel-admin-session";
    var pageSize = 40;
    var dataset = null;
    var activeTable = "cities";
    var contextTripId = new URLSearchParams(window.location.search).get("trip") || "";
    var page = 0;
    var pendingDialogUpdate = null;
    var dirty = false;
    var busy = false;

    var tableConfigs = {
        cities: {
            label: "Cities",
            description: "Canonical city locations. Coordinates are stored as [longitude, latitude].",
            idField: "id",
            fields: [
                { key: "id", label: "City ID", type: "readonly" },
                { key: "name", label: "City", type: "text" },
                { key: "country", label: "Country / region", type: "text" },
                { key: "coordinates", label: "Coordinates", type: "json" },
                { key: "lived_here", label: "Lived here", type: "checkbox" }
            ],
            prefix: "city"
        },
        city_visits: {
            label: "City Visits",
            description: "A dated visit or stay. Repeated visits stay separate and point to one canonical city.",
            idField: "id",
            fields: [
                { key: "id", label: "Visit ID", type: "readonly" },
                { key: "city_id", label: "City", type: "relation", table: "cities" },
                { key: "date", label: "Month", type: "month" },
                { key: "stay_days", label: "Overnight nights", type: "number", min: 0, max: 3660 },
                { key: "trip_id", label: "Trip (optional)", type: "relation", table: "trips", optional: true },
                { key: "title", label: "Title", type: "text" },
                { key: "description", label: "Description", type: "longtext" }
            ],
            prefix: "visit"
        },
        trips: {
            label: "Trips",
            description: "Trip overview records. City membership is maintained in the Trip Cities table.",
            idField: "id",
            fields: [
                { key: "id", label: "Trip ID", type: "readonly" },
                { key: "title", label: "Title", type: "text" },
                { key: "start_date", label: "Start", type: "date" },
                { key: "end_date", label: "End", type: "date" },
                { key: "points", label: "Overview points", type: "json" },
                { key: "path", label: "Page path", type: "text" },
                { key: "show_rail_legend", label: "Show rail legend", type: "checkbox" }
            ],
            prefix: "trip"
        },
        trip_cities: {
            label: "Trip Cities",
            description: "Many-to-many links that define which canonical cities belong to each trip.",
            idField: "id",
            fields: [
                { key: "id", label: "Link ID", type: "readonly" },
                { key: "trip_id", label: "Trip", type: "relation", table: "trips" },
                { key: "city_id", label: "City", type: "relation", table: "cities" },
                { key: "sort_order", label: "Order", type: "number", min: 0, max: 999 }
            ],
            prefix: "trip-city"
        },
        trip_details: {
            label: "Trip Details",
            description: "POIs and optional map tracks associated with one trip.",
            idField: "id",
            fields: [
                { key: "id", label: "Detail ID", type: "readonly" },
                { key: "trip_id", label: "Trip", type: "relation", table: "trips" },
                { key: "type", label: "Type", type: "select", options: ["poi", "track"] },
                { key: "name", label: "Name", type: "text" },
                { key: "kind", label: "Category", type: "text" },
                { key: "label", label: "Map label", type: "text" },
                { key: "coordinates", label: "Coordinates / track", type: "json" },
                { key: "stay_days", label: "Stay days", type: "number", min: 0, max: 3660 },
                { key: "focus", label: "Focus map", type: "checkbox" }
            ],
            prefix: "detail"
        },
        flights: {
            label: "Flights",
            description: "One shared flight table powers Life Map, Traveling Flights and linked trip details.",
            idField: "id",
            fields: [
                { key: "id", label: "Flight ID", type: "readonly" },
                { key: "date", label: "Date", type: "date", optional: true },
                { key: "airline", label: "Airline", type: "text" },
                { key: "flight_number", label: "Flight number", type: "text" },
                { key: "origin", label: "From", type: "relation", table: "airports", valueKey: "code" },
                { key: "destination", label: "To", type: "relation", table: "airports", valueKey: "code" },
                { key: "trip_id", label: "Trip (optional)", type: "relation", table: "trips", optional: true },
                { key: "schematic", label: "Schematic", type: "checkbox" },
                { key: "route_geometry", label: "Trip route shape", type: "json", optional: true }
            ],
            prefix: "flight"
        },
        airports: {
            label: "Airports",
            description: "IATA airport directory. Airport coordinates are [longitude, latitude].",
            idField: "code",
            fields: [
                { key: "code", label: "IATA", type: "text", maxLength: 3 },
                { key: "city_id", label: "City", type: "relation", table: "cities" },
                { key: "coordinates", label: "Coordinates", type: "json" }
            ],
            prefix: "airport"
        },
        rail_trips: {
            label: "Rail",
            description: "Rail journeys and their route geometry, optionally linked to a trip.",
            idField: "id",
            fields: [
                { key: "id", label: "Rail ID", type: "readonly" },
                { key: "trip_id", label: "Trip (optional)", type: "relation", table: "trips", optional: true },
                { key: "name", label: "Route name", type: "text" },
                { key: "rail_type", label: "Rail type", type: "select", options: ["high_speed", "express", "local"] },
                { key: "coordinates", label: "Route geometry", type: "json" }
            ],
            prefix: "rail"
        },
        road_trips: {
            label: "Road",
            description: "Road routes and journeys, optionally linked to a trip.",
            idField: "id",
            fields: [
                { key: "id", label: "Road ID", type: "readonly" },
                { key: "trip_id", label: "Trip (optional)", type: "relation", table: "trips", optional: true },
                { key: "name", label: "Route name", type: "text" },
                { key: "mode", label: "Mode", type: "text" },
                { key: "date", label: "Date", type: "date", optional: true },
                { key: "coordinates", label: "Route geometry", type: "json" }
            ],
            prefix: "road"
        },
        ski_sessions: {
            label: "Skiing",
            description: "Ski days linked to resorts and optional canonical cities.",
            idField: "id",
            fields: [
                { key: "id", label: "Session ID", type: "readonly" },
                { key: "date", label: "Date", type: "date" },
                { key: "resort", label: "Resort", type: "text" },
                { key: "city_id", label: "Nearby city (optional)", type: "relation", table: "cities", optional: true },
                { key: "coordinates", label: "Resort coordinates", type: "json", optional: true },
                { key: "vertical_m", label: "Vertical descent (m)", type: "number", min: 0, optional: true },
                { key: "runs", label: "Runs", type: "number", min: 0, optional: true },
                { key: "notes", label: "Notes", type: "longtext" }
            ],
            prefix: "ski"
        },
        bike_rides: {
            label: "Biking",
            description: "Bike rides with optional distance, elevation, duration and route geometry.",
            idField: "id",
            fields: [
                { key: "id", label: "Ride ID", type: "readonly" },
                { key: "date", label: "Date", type: "date" },
                { key: "name", label: "Ride name", type: "text" },
                { key: "distance_km", label: "Distance (km)", type: "number", min: 0, optional: true },
                { key: "elevation_gain_m", label: "Elevation gain (m)", type: "number", min: 0, optional: true },
                { key: "duration_min", label: "Duration (min)", type: "number", min: 0, optional: true },
                { key: "route_geometry", label: "Route geometry", type: "json", optional: true },
                { key: "notes", label: "Notes", type: "longtext" }
            ],
            prefix: "bike"
        }
    };

    var tableOrder = ["cities", "city_visits", "trips", "trip_cities", "trip_details",
        "flights", "airports", "rail_trips", "road_trips", "ski_sessions", "bike_rides"];
    var elements = {
        status: document.getElementById("admin-status"),
        login: document.getElementById("admin-login"),
        logout: document.getElementById("admin-logout"),
        editor: document.getElementById("admin-editor"),
        nav: document.getElementById("admin-nav"),
        title: document.getElementById("admin-editor-title"),
        description: document.getElementById("admin-table-description"),
        count: document.getElementById("admin-count"),
        filter: document.getElementById("admin-filter"),
        head: document.getElementById("admin-table-head"),
        rows: document.getElementById("admin-records"),
        add: document.getElementById("admin-add"),
        reload: document.getElementById("admin-reload"),
        save: document.getElementById("admin-save"),
        previous: document.getElementById("admin-page-prev"),
        next: document.getElementById("admin-page-next"),
        pageInfo: document.getElementById("admin-page-info"),
        context: document.getElementById("admin-context"),
        dialog: document.getElementById("admin-field-dialog"),
        dialogTitle: document.getElementById("admin-dialog-title"),
        dialogLabel: document.getElementById("admin-dialog-label"),
        dialogValue: document.getElementById("admin-dialog-value"),
        dialogError: document.getElementById("admin-dialog-error"),
        dialogApply: document.getElementById("admin-dialog-apply")
    };

    function setStatus(message, isError) {
        elements.status.textContent = message;
        elements.status.classList.toggle("is-error", Boolean(isError));
    }

    function getToken() {
        return sessionStorage.getItem(tokenKey);
    }

    function setSignedIn(signedIn) {
        elements.editor.hidden = !signedIn;
        elements.logout.hidden = !signedIn;
        elements.login.hidden = signedIn;
    }

    function takeSessionFromFragment() {
        var fragment = new URLSearchParams(window.location.hash.slice(1));
        var session = fragment.get("session");
        var error = fragment.get("error");
        if (session) {
            sessionStorage.setItem(tokenKey, session);
            window.history.replaceState(null, "", window.location.pathname + window.location.search);
        }
        if (error) {
            window.history.replaceState(null, "", window.location.pathname + window.location.search);
            var messages = {
                rate_limited: "Too many sign-in attempts. Wait ten minutes before trying again.",
                invalid_state: "Sign-in expired or could not be verified. Start again and finish within ten minutes.",
                oauth_denied: "GitHub sign-in was cancelled or not approved.",
                oauth_credentials: "GitHub rejected the OAuth Client ID/Secret pair.",
                oauth_redirect_uri: "GitHub rejected the callback URL.",
                oauth_code: "GitHub rejected the one-time authorization code.",
                oauth_exchange: "GitHub could not complete sign-in.",
                not_authorized: "This GitHub account is not authorized to edit these travel records."
            };
            setStatus(messages[error] || "GitHub sign-in failed (" + error + ").", true);
        }
    }

    async function apiRequest(path, options) {
        options = options || {};
        var headers = Object.assign({}, options.headers, { Authorization: "Bearer " + getToken() });
        var response = await fetch(apiUrl + path, Object.assign({}, options, {
            headers: headers,
            cache: "no-store"
        }));
        var body = await response.json().catch(function () { return {}; });
        if (!response.ok) {
            if (response.status === 401) {
                sessionStorage.removeItem(tokenKey);
                setSignedIn(false);
            }
            throw new Error(body.error || "Request failed (" + response.status + ").");
        }
        return body;
    }

    function setBusy(value) {
        busy = value;
        [elements.login, elements.logout, elements.add, elements.reload, elements.save,
            elements.previous, elements.next].forEach(function (button) {
            if (button) button.disabled = value;
        });
        Array.from(elements.nav.querySelectorAll("button")).forEach(function (button) {
            button.disabled = value;
        });
    }

    function safeText(value) {
        return value === undefined || value === null ? "" : String(value);
    }

    function relationRows(table) {
        return dataset[table] || [];
    }

    function relationValue(table, row) {
        if (table === "airports") return row.code;
        if (table === "trips") return row.id;
        return row.id;
    }

    function relationLabel(table, row) {
        if (table === "cities") return row.name + " (" + row.country + ")";
        if (table === "trips") return row.title + " (" + row.id + ")";
        if (table === "airports") {
            var city = dataset.cities.find(function (item) { return item.id === row.city_id; });
            return row.code + " — " + (city ? city.name : "Unlinked city");
        }
        return safeText(relationValue(table, row));
    }

    function createRelationSelect(field, row) {
        var select = document.createElement("select");
        select.setAttribute("aria-label", field.label);
        if (field.optional) {
            var emptyOption = document.createElement("option");
            emptyOption.value = "";
            emptyOption.textContent = "Not linked";
            select.appendChild(emptyOption);
        }
        relationRows(field.table).forEach(function (related) {
            var option = document.createElement("option");
            option.value = relationValue(field.table, related);
            option.textContent = relationLabel(field.table, related);
            select.appendChild(option);
        });
        select.value = row[field.key] === undefined || row[field.key] === null ? "" : row[field.key];
        select.addEventListener("change", function () {
            row[field.key] = select.value || null;
            markDirty();
            if (activeTable === "airports" && field.key === "city_id") renderTable();
        });
        return select;
    }

    function createInput(field, row) {
        if (field.type === "readonly") {
            var readonly = document.createElement("span");
            readonly.className = "admin__id";
            readonly.textContent = safeText(row[field.key]);
            readonly.title = readonly.textContent;
            return readonly;
        }
        if (field.type === "relation") return createRelationSelect(field, row);
        if (field.type === "select") {
            var select = document.createElement("select");
            select.setAttribute("aria-label", field.label);
            field.options.forEach(function (optionValue) {
                var option = document.createElement("option");
                option.value = optionValue;
                option.textContent = optionValue;
                select.appendChild(option);
            });
            select.value = row[field.key] || field.options[0];
            select.addEventListener("change", function () {
                row[field.key] = select.value;
                markDirty();
            });
            return select;
        }
        if (field.type === "json" || field.type === "longtext") {
            var button = document.createElement("button");
            button.type = "button";
            button.className = "admin__edit-value";
            if (field.type === "json") {
                var value = row[field.key];
                var count = Array.isArray(value) ? value.length : "";
                button.textContent = value === undefined ? "Add value" :
                    (Array.isArray(value) ? count + (count === 2 ? " points" : " items") : "Edit value");
            } else {
                button.textContent = row[field.key] ? "Edit text" : "Add text";
            }
            button.addEventListener("click", function () { openValueDialog(field, row); });
            return button;
        }
        var input = document.createElement("input");
        if (field.type === "checkbox") {
            input.type = "checkbox";
            input.checked = row[field.key] === true;
            input.setAttribute("aria-label", field.label);
            input.addEventListener("change", function () {
                row[field.key] = input.checked;
                markDirty();
            });
            return input;
        }
        input.type = field.type === "month" ? "month" : field.type;
        input.value = safeText(row[field.key]);
        if (field.maxLength !== undefined) input.maxLength = field.maxLength;
        input.setAttribute("aria-label", field.label);
        if (field.min !== undefined) input.min = field.min;
        if (field.max !== undefined) input.max = field.max;
        if (field.optional) input.placeholder = "Optional";
        input.addEventListener("input", function () {
            var value = input.value;
            if (field.type === "month") row[field.key] = value ? value + "-01" : "";
            else if (field.type === "number" && value === "" && field.optional) delete row[field.key];
            else if (field.type === "number") row[field.key] = value === "" ? "" : Number(value);
            else if (field.type === "date" && field.optional && value === "") row[field.key] = null;
            else if (activeTable === "airports" && field.key === "code") {
                var oldCode = row.code;
                value = value.trim().toUpperCase().slice(0, 3);
                row.code = value;
                input.value = value;
                dataset.flights.forEach(function (flight) {
                    if (flight.origin === oldCode) flight.origin = value;
                    if (flight.destination === oldCode) flight.destination = value;
                });
            } else row[field.key] = value;
            markDirty();
        });
        return input;
    }

    function openValueDialog(field, row) {
        pendingDialogUpdate = function (value) {
            row[field.key] = value;
            markDirty();
            renderTable();
        };
        elements.dialogTitle.textContent = "Edit " + field.label.toLowerCase();
        elements.dialogLabel.textContent = field.label + (field.type === "json" ? " (valid JSON)" : "");
        elements.dialogValue.value = field.type === "json"
            ? JSON.stringify(row[field.key] === undefined ? null : row[field.key], null, 2)
            : safeText(row[field.key]);
        elements.dialogError.textContent = "";
        elements.dialog.showModal();
        elements.dialogValue.focus();
    }

    function applyValueDialog() {
        if (!pendingDialogUpdate) return;
        var value = elements.dialogValue.value;
        var fieldIsJson = elements.dialogLabel.textContent.indexOf("valid JSON") >= 0;
        if (fieldIsJson) {
            try {
                value = JSON.parse(value);
            } catch (error) {
                elements.dialogError.textContent = "Enter valid JSON before applying this value.";
                return;
            }
        }
        pendingDialogUpdate(value);
        pendingDialogUpdate = null;
        elements.dialog.close();
    }

    function markDirty() {
        dirty = true;
        elements.save.textContent = "Save dataset ·";
        setStatus("Unsaved changes. Save to validate and publish all linked tables.");
    }

    function visibleRows() {
        var query = elements.filter.value.trim().toLocaleLowerCase();
        var rows = relationRows(activeTable);
        if (contextTripId) {
            if (activeTable === "trips") rows = rows.filter(function (row) { return row.id === contextTripId; });
            else if (tableConfigs[activeTable].fields.some(function (field) { return field.key === "trip_id"; })) {
                rows = rows.filter(function (row) { return row.trip_id === contextTripId; });
            }
        }
        if (query) rows = rows.filter(function (row) {
            return JSON.stringify(row).toLocaleLowerCase().includes(query);
        });
        return rows;
    }

    function makeNav() {
        elements.nav.textContent = "";
        tableOrder.forEach(function (table) {
            var button = document.createElement("button");
            button.type = "button";
            button.className = "admin__nav-button";
            button.textContent = tableConfigs[table].label;
            button.dataset.table = table;
            button.setAttribute("aria-pressed", String(table === activeTable));
            button.addEventListener("click", function () {
                if (activeTable === table) return;
                activeTable = table;
                page = 0;
                renderTable();
                makeNav();
            });
            elements.nav.appendChild(button);
        });
    }

    function deleteBlockReason(table, row) {
        var id = row.id;
        if (table === "cities") {
            if (dataset.city_visits.some(function (item) { return item.city_id === id; })) return "city visits";
            if (dataset.trip_cities.some(function (item) { return item.city_id === id; })) return "trip-city links";
            if (dataset.airports.some(function (item) { return item.city_id === id; })) return "airports";
            if (dataset.ski_sessions.some(function (item) { return item.city_id === id; })) return "ski sessions";
        }
        if (table === "trips") {
            if (dataset.city_visits.some(function (item) { return item.trip_id === id; })) return "city visits";
            if (dataset.trip_cities.some(function (item) { return item.trip_id === id; })) return "trip-city links";
            if (dataset.trip_details.some(function (item) { return item.trip_id === id; })) return "trip details";
            if (dataset.flights.some(function (item) { return item.trip_id === id; })) return "flights";
            if (dataset.rail_trips.some(function (item) { return item.trip_id === id; })) return "rail routes";
            if (dataset.road_trips.some(function (item) { return item.trip_id === id; })) return "road routes";
        }
        if (table === "airports") {
            if (dataset.flights.some(function (item) { return item.origin === row.code || item.destination === row.code; })) {
                return "flights";
            }
        }
        return "";
    }

    function removeRow(table, row) {
        var reason = deleteBlockReason(table, row);
        if (reason) {
            setStatus("Cannot remove this record while it is referenced by " + reason + ".", true);
            return;
        }
        if (!window.confirm("Remove this " + tableConfigs[table].label.toLowerCase() + " record? Save the dataset to publish the change.")) {
            return;
        }
        var index = dataset[table].indexOf(row);
        if (index >= 0) dataset[table].splice(index, 1);
        markDirty();
        renderTable();
    }

    function renderTable() {
        if (!dataset) return;
        var config = tableConfigs[activeTable];
        var filtered = visibleRows();
        var totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
        page = Math.min(page, totalPages - 1);
        var start = page * pageSize;
        var shown = filtered.slice(start, start + pageSize);
        elements.title.firstChild.textContent = config.label + " ";
        elements.count.textContent = "(" + filtered.length + " shown / " + relationRows(activeTable).length + ")";
        elements.description.textContent = config.description;
        elements.context.hidden = !contextTripId;
        elements.context.textContent = contextTripId
            ? "Trip context: " + (dataset.trips.find(function (trip) { return trip.id === contextTripId; }) || {}).title
                + " · related tables are filtered to this trip where applicable."
            : "";
        elements.head.textContent = "";
        elements.rows.textContent = "";
        var header = document.createElement("tr");
        config.fields.forEach(function (field) {
            var th = document.createElement("th");
            th.scope = "col";
            th.textContent = field.label;
            header.appendChild(th);
        });
        var actionHeader = document.createElement("th");
        actionHeader.scope = "col";
        actionHeader.textContent = "Actions";
        header.appendChild(actionHeader);
        elements.head.appendChild(header);

        shown.forEach(function (record) {
            var row = document.createElement("tr");
            config.fields.forEach(function (field) {
                var cell = document.createElement("td");
                cell.appendChild(createInput(field, record));
                row.appendChild(cell);
            });
            var actionCell = document.createElement("td");
            var remove = document.createElement("button");
            remove.type = "button";
            remove.className = "admin__remove";
            remove.textContent = "Remove";
            remove.setAttribute("aria-label", "Remove " + config.label + " record");
            remove.addEventListener("click", function () { removeRow(activeTable, record); });
            actionCell.appendChild(remove);
            row.appendChild(actionCell);
            elements.rows.appendChild(row);
        });

        if (!shown.length) {
            var emptyRow = document.createElement("tr");
            var emptyCell = document.createElement("td");
            emptyCell.colSpan = config.fields.length + 1;
            emptyCell.className = "admin__empty";
            emptyCell.textContent = "No records match this view.";
            emptyRow.appendChild(emptyCell);
            elements.rows.appendChild(emptyRow);
        }
        elements.pageInfo.textContent = "Page " + (page + 1) + " of " + totalPages;
        elements.previous.disabled = busy || page === 0;
        elements.next.disabled = busy || page >= totalPages - 1;
        elements.add.disabled = busy;
        elements.save.disabled = busy || !dirty;
        elements.reload.disabled = busy;
        Array.from(elements.nav.querySelectorAll("button")).forEach(function (button) {
            button.setAttribute("aria-pressed", String(button.dataset.table === activeTable));
        });
    }

    function makeId(prefix) {
        var token = window.crypto && typeof window.crypto.randomUUID === "function"
            ? window.crypto.randomUUID().slice(0, 8)
            : Math.random().toString(36).slice(2, 10);
        return prefix + "-" + token;
    }

    function newRecord(table) {
        var firstCity = dataset.cities[0];
        var firstTrip = dataset.trips[0];
        var firstAirport = dataset.airports[0];
        var secondAirport = dataset.airports.find(function (airport) { return airport.code !== firstAirport.code; });
        var today = new Date().toISOString().slice(0, 10);
        var tripId = contextTripId || null;
        if (table === "cities") return { id: makeId("city"), name: "New city", country: "", coordinates: [0, 0], lived_here: false };
        if (table === "city_visits") return { id: makeId("visit"), city_id: firstCity ? firstCity.id : "", date: today.slice(0, 7) + "-01", date_precision: "month", stay_days: 0, trip_id: tripId };
        if (table === "trips") return { id: makeId("trip"), title: "New trip", start_date: "", end_date: "", points: [[0, 0]] };
        if (table === "trip_cities") return { id: makeId("trip-city"), trip_id: tripId || (firstTrip && firstTrip.id) || "", city_id: firstCity ? firstCity.id : "", sort_order: dataset.trip_cities.length + 1 };
        if (table === "trip_details") return { id: makeId("detail"), trip_id: tripId || (firstTrip && firstTrip.id) || "", type: "poi", name: "New place", coordinates: [0, 0] };
        if (table === "flights") return { id: makeId("flight"), date: today, airline: "", flight_number: "", origin: firstAirport ? firstAirport.code : "", destination: secondAirport ? secondAirport.code : "", trip_id: tripId, schematic: false };
        if (table === "airports") return { code: "", city_id: firstCity ? firstCity.id : "", coordinates: [0, 0] };
        if (table === "rail_trips") return { id: makeId("rail"), trip_id: tripId, name: "New rail route", rail_type: "express", coordinates: [[0, 0], [1, 1]] };
        if (table === "ski_sessions") return { id: makeId("ski"), date: today, resort: "New ski day" };
        if (table === "bike_rides") return { id: makeId("bike"), date: today, name: "New bike ride" };
        return { id: makeId("road"), trip_id: tripId, name: "New road route", mode: "car", coordinates: [[0, 0], [1, 1]] };
    }

    function addRecord() {
        dataset[activeTable].push(newRecord(activeTable));
        page = Math.floor((visibleRows().length - 1) / pageSize);
        markDirty();
        renderTable();
    }

    function setDataset(value) {
        dataset = value;
        dirty = false;
        elements.save.textContent = "Save dataset";
        renderTable();
    }

    async function loadDataset() {
        setBusy(true);
        setStatus("Loading the connected travel tables…");
        try {
            var response = await apiRequest("/api/dataset", { method: "GET" });
            setDataset(response.dataset);
            setSignedIn(true);
            setStatus("Signed in as " + response.login + ". Changes save as one GitHub dataset commit.");
        } catch (error) {
            if (getToken()) setStatus(error.message, true);
            else setStatus(configured ? "Sign in with the authorized GitHub account to edit travel data." :
                "Admin API is not configured.", !configured);
        } finally {
            setBusy(false);
            renderTable();
        }
    }

    async function saveDataset() {
        if (!dirty || busy) return;
        setBusy(true);
        setStatus("Validating relationships and saving the connected dataset…");
        try {
            var response = await apiRequest("/api/dataset", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ dataset: dataset })
            });
            setDataset(response.dataset);
            setStatus("Saved to GitHub. The public pages will update after the Pages build completes.");
        } catch (error) {
            setStatus(error.message, true);
        } finally {
            setBusy(false);
            renderTable();
        }
    }

    function initialTable() {
        var requested = new URLSearchParams(window.location.search).get("table");
        if (requested && tableConfigs[requested]) return requested;
        return contextTripId ? "trip_details" : "cities";
    }

    elements.filter.addEventListener("input", function () { page = 0; renderTable(); });
    elements.add.addEventListener("click", addRecord);
    elements.save.addEventListener("click", saveDataset);
    elements.reload.addEventListener("click", function () {
        if (dirty && !window.confirm("Discard unsaved changes and reload the dataset from GitHub?")) return;
        dirty = false;
        loadDataset();
    });
    elements.previous.addEventListener("click", function () { page = Math.max(0, page - 1); renderTable(); });
    elements.next.addEventListener("click", function () { page += 1; renderTable(); });
    elements.dialogApply.addEventListener("click", applyValueDialog);
    elements.dialog.addEventListener("close", function () { pendingDialogUpdate = null; });
    elements.login.addEventListener("click", function () {
        if (configured && !busy) window.location.href = apiUrl + "/auth/login";
    });
    elements.logout.addEventListener("click", async function () {
        if (dirty && !window.confirm("Sign out and discard unsaved changes?")) return;
        setBusy(true);
        try {
            await apiRequest("/api/logout", { method: "POST" });
        } catch (error) {
            setStatus(error.message, true);
        } finally {
            sessionStorage.removeItem(tokenKey);
            setDataset(null);
            setSignedIn(false);
            dirty = false;
            setBusy(false);
            setStatus("Signed out.");
        }
    });

    takeSessionFromFragment();
    activeTable = initialTable();
    makeNav();
    elements.login.disabled = !configured;
    if (getToken()) {
        setSignedIn(true);
        loadDataset();
    } else {
        setSignedIn(false);
        setStatus(configured ? "Sign in with the authorized GitHub account to edit travel data." :
            "Admin API is not configured.", !configured);
    }
}());
