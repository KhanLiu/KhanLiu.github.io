(function () {
    "use strict";
    var status = document.getElementById("globe-status");
    var description = document.getElementById("journey-description");
    var note = document.getElementById("journey-note");
    var layerNames = ["flights", "trains", "roads", "tracks", "pois"];
    var labels = { pois: "POI", flights: "Flight", trains: "Train", roads: "Road", tracks: "Track" };
    var colors = { pois: "#e87722", flights: "#7c3aed", trains: "#00856a", roads: "#a65f3f", tracks: "#c75d61" };
    var map;
    var journey;

    function showStatus(message, error) {
        console.error(message, error);
        status.textContent = message;
        status.hidden = false;
    }

    function validPoint(point) {
        return Array.isArray(point) && point.length === 2 &&
            point.every(function (value) { return typeof value === "number" && Number.isFinite(value); }) &&
            Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90;
    }

    function itemLabel(name, item) {
        if (name === "trains" && item.rail_type === "high_speed") return "High-speed rail";
        if (name === "trains" && item.rail_type === "express") return "Express rail";
        if (name === "trains" && item.rail_type === "local") return "Local rail";
        if (name === "roads" && item.mode) return item.mode + " route";
        return labels[name];
    }

    function itemDescription(name, item) {
        var days = item.stay_days;
        var extra = typeof days === "number" && days > 0 ? " · " + days + (days === 1 ? " day" : " days") : "";
        if (name === "flights") {
            if (item.flight_number) extra += " · " + item.flight_number;
            if (item.date) extra += " · " + item.date.replace(/-/g, ".");
        }
        return itemLabel(name, item) + ": " + item.name + extra;
    }

    function buildTripView(dataset, id) {
        var trip = dataset.trips.find(function (item) { return item.id === id; });
        if (!trip) return null;
        var cities = Object.create(null);
        dataset.cities.forEach(function (city) { cities[city.id] = city; });
        var airports = Object.create(null);
        dataset.airports.forEach(function (airport) {
            var city = cities[airport.city_id];
            airports[airport.code] = Object.assign({}, airport, {
                city: city ? city.name : "",
                country: city ? city.country : ""
            });
        });
        var flights = dataset.flights.filter(function (flight) { return flight.trip_id === id; })
            .map(function (flight) {
                var origin = airports[flight.origin];
                var destination = airports[flight.destination];
                if (!origin || !destination) return null;
                return Object.assign({}, flight, {
                    name: flight.name || origin.city + " (" + origin.code + ") -> "
                        + destination.city + " (" + destination.code + ")",
                    coordinates: flight.route_geometry || [origin.coordinates, destination.coordinates]
                });
            }).filter(Boolean);
        var details = dataset.trip_details.filter(function (item) { return item.trip_id === id; });
        return Object.assign({}, trip, {
            flights: flights,
            trains: dataset.rail_trips.filter(function (item) { return item.trip_id === id; }),
            roads: dataset.road_trips.filter(function (item) { return item.trip_id === id; }),
            tracks: details.filter(function (item) { return item.type === "track"; }),
            pois: details.filter(function (item) { return item.type === "poi"; })
        });
    }

    function bindFeatureLayer(layerId, name) {
        map.on("click", layerId, function (event) {
            var item = event.features[0].properties;
            note.textContent = itemDescription(name, item);
        });
        map.on("mouseenter", layerId, function () { map.getCanvas().style.cursor = "pointer"; });
        map.on("mouseleave", layerId, function () { map.getCanvas().style.cursor = ""; });
    }

    try {
        var dataset = JSON.parse(document.getElementById("journeys-data").textContent);
        var id = new URLSearchParams(window.location.search).get("trip");
        journey = buildTripView(dataset, id);
        if (!journey) {
            description.textContent = "Journey not found. Return to the overview to choose one.";
            return;
        }
    } catch (error) {
        description.textContent = "Journey data could not be loaded.";
        showStatus("Journey data could not be read.", error);
        return;
    }

    document.title = journey.title + " · Traveling";
    document.getElementById("journey-title").textContent = journey.title;
    var editLink = document.getElementById("journey-edit");
    if (editLink) editLink.href = editLink.dataset.editUrl + "?trip=" + encodeURIComponent(journey.id);
    description.textContent = (journey.start_date && journey.end_date ?
        journey.start_date.replace(/-/g, ".") + " – " + journey.end_date.replace(/-/g, ".") :
        "Dates not specified");

    var layers = {};
    var invalid = 0;
    var total = 0;
    layerNames.forEach(function (name) {
        var items = journey[name] || [];
        if (!Array.isArray(items)) {
            invalid++;
            items = [];
        }
        layers[name] = items.filter(function (item) {
            var coordinates = item && item.coordinates;
            var valid = item && typeof item.name === "string" && item.name.trim() &&
                (name === "pois" ? validPoint(coordinates) :
                    Array.isArray(coordinates) && coordinates.length >= 2 && coordinates.every(validPoint));
            if (valid && item.stay_days !== undefined) {
                valid = typeof item.stay_days === "number" && Number.isFinite(item.stay_days) && item.stay_days > 0;
            }
            if (!valid) invalid++;
            return valid;
        });
        total += layers[name].length;
    });

    if (invalid) {
        showStatus(invalid + " invalid layer item(s) could not be shown. Check journey data.");
    }
    var railLegend = document.getElementById("rail-legend");
    if (journey.show_rail_legend !== false) {
        ["high_speed", "express", "local"].forEach(function (type) {
            var exists = layers.trains.some(function (item) { return item.rail_type === type; });
            document.getElementById("rail-legend-" + type).hidden = !exists;
            if (exists) railLegend.hidden = false;
        });
    }

    var itemList = document.getElementById("journey-items-list");
    if (total) document.getElementById("journey-items").hidden = false;
    layerNames.forEach(function (name) {
        layers[name].forEach(function (item) {
            var li = document.createElement("li");
            var button = document.createElement("button");
            button.type = "button";
            button.className = "journey-item";
            button.textContent = itemDescription(name, item);
            button.addEventListener("click", function () {
                note.textContent = itemDescription(name, item);
                if (!map) return;
                if (name === "pois") {
                    map.flyTo({ center: item.coordinates, zoom: 10 });
                } else {
                    var bounds = new window.maplibregl.LngLatBounds();
                    item.coordinates.forEach(function (point) { bounds.extend(point); });
                    map.fitBounds(bounds, { padding: initialPadding(), maxZoom: 5 });
                }
            });
            li.appendChild(button);
            itemList.appendChild(li);
        });
    });

    if (!window.maplibregl || typeof window.maplibregl.Map !== "function") {
        showStatus("The globe could not load. Check your connection.");
        return;
    }
    var points = Array.isArray(journey.points) ? journey.points.filter(validPoint) : [];
    if (!points.length) {
        showStatus("This journey has no valid overview location.");
        return;
    }

    function initialPadding() {
        var canvas = document.getElementById("journey-globe").getBoundingClientRect();
        var panel = document.querySelector(".journey-panel").getBoundingClientRect();
        if (canvas.width <= 600) {
            return { top: Math.min(panel.bottom - canvas.top + 16, canvas.height * 0.48),
                right: 20, bottom: 90, left: 20 };
        }
        return { top: 24, right: 32, bottom: 90, left: Math.min(panel.right - canvas.left + 24, canvas.width * 0.4) };
    }

    try {
        map = new window.maplibregl.Map({
            container: "journey-globe",
            style: "https://tiles.openfreemap.org/styles/positron",
            center: points[0],
            zoom: 7.3,
            minZoom: 0.8,
            maxZoom: 12,
            projection: { type: "globe" },
            attributionControl: false,
            renderWorldCopies: false,
            cooperativeGestures: true
        });
        map.addControl(new window.maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
        map.addControl(new window.maplibregl.AttributionControl({
            compact: true,
            customAttribution: 'Map and railway data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a> (ODbL) · OpenFreeMap'
        }), "bottom-right");
        map.on("error", function (event) {
            showStatus("The globe is having trouble loading map data. Check your connection.", event.error);
        });
        map.on("load", function () {
            map.setProjection({ type: "globe" });
            var padding = initialPadding();
            var focusPoints = points.concat(layers.pois.filter(function (item) {
                return item.focus !== false;
            }).map(function (item) { return item.coordinates; }));
            layers.trains.forEach(function (item) {
                focusPoints = focusPoints.concat(item.coordinates);
            });
            layers.roads.forEach(function (item) {
                focusPoints = focusPoints.concat(item.coordinates);
            });
            if (focusPoints.length === 1) {
                map.jumpTo({ center: focusPoints[0], zoom: 7.3, padding: padding });
            } else {
                var bounds = new window.maplibregl.LngLatBounds();
                focusPoints.forEach(function (point) { bounds.extend(point); });
                map.fitBounds(bounds, { padding: padding, maxZoom: 7, duration: 0 });
            }
            layerNames.forEach(function (name) {
                var features = layers[name].map(function (item) {
                    return {
                        type: "Feature",
                        properties: { name: item.name, kind: item.kind || "", label: item.label || "",
                            rail_type: item.rail_type || "", stay_days: item.stay_days || null },
                        geometry: { type: name === "pois" ? "Point" : "LineString", coordinates: item.coordinates }
                    };
                });
                map.addSource("journey-" + name, { type: "geojson", data: { type: "FeatureCollection", features: features } });
                if (name !== "pois") {
                    map.addLayer({
                        id: "journey-" + name + "-casing", type: "line", source: "journey-" + name,
                        layout: { "line-join": "round", "line-cap": "round" },
                        paint: { "line-color": "#ffffff", "line-width": 6, "line-opacity": 0.8 }
                    });
                }
                var layer = {
                    id: "journey-" + name,
                    type: name === "pois" ? "circle" : "line",
                    source: "journey-" + name,
                    layout: { visibility: "visible" },
                    paint: name === "pois" ?
                        {
                            "circle-radius": ["match", ["get", "kind"], "airport", 6, "station",
                                ["interpolate", ["linear"], ["coalesce", ["get", "stay_days"], 1], 1, 5, 5, 8], 3],
                            "circle-color": ["match", ["get", "kind"], "airport", "#7045b5", "station", "#006e5b", colors[name]],
                            "circle-stroke-width": 1.5,
                            "circle-stroke-color": "#fff"
                        } :
                        { "line-color": colors[name], "line-width": 3, "line-opacity": 0.85 }
                };
                if (name === "pois") {
                    layer.filter = ["in", ["get", "kind"], ["literal", ["airport", "station"]]];
                } else {
                    layer.layout["line-join"] = "round";
                    layer.layout["line-cap"] = "round";
                    if (name === "trains") {
                        layer.paint["line-color"] = ["match", ["get", "rail_type"],
                            "high_speed", "#14513b", "express", "#398365", "local", "#83b896", colors.trains];
                        layer.paint["line-opacity"] = 1;
                    }
                }
                map.addLayer(layer);
                bindFeatureLayer("journey-" + name, name);
                if (name === "pois") {
                    map.addLayer({
                        id: "journey-places", type: "circle", source: "journey-pois", minzoom: 9,
                        filter: ["!", ["in", ["get", "kind"], ["literal", ["airport", "station"]]]],
                        paint: {
                            "circle-radius": 3, "circle-color": colors.pois,
                            "circle-stroke-width": 1.5, "circle-stroke-color": "#fff"
                        }
                    });
                    bindFeatureLayer("journey-places", name);
                    ["station", "airport"].forEach(function (kind) {
                        map.addLayer({
                            id: "journey-" + kind + "-labels", type: "symbol", source: "journey-pois",
                            filter: ["==", ["get", "kind"], kind],
                            layout: {
                                "text-field": ["get", "label"],
                                "text-font": ["Noto Sans Bold"],
                                "text-size": 11,
                                "text-anchor": kind === "airport" ? "bottom" : "top",
                                "text-offset": kind === "airport" ? [0, -0.8] : [0, 0.8],
                                "text-allow-overlap": kind === "airport"
                            },
                            paint: {
                                "text-color": kind === "airport" ? "#57328f" : "#005b4c",
                                "text-halo-color": "#fff",
                                "text-halo-width": 1.5
                            }
                        });
                    });
                }
            });
        });
    } catch (error) {
        showStatus("The globe could not start. Check that WebGL is enabled.", error);
    }
}());
