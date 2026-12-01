(function () {
    "use strict";
    var status = document.getElementById("globe-status");
    var description = document.getElementById("journey-description");
    var note = document.getElementById("journey-note");
    var layerControls = document.getElementById("journey-layers");
    var layerNames = ["pois", "flights", "trains", "tracks"];
    var labels = { pois: "POI", flights: "Flight", trains: "Train", tracks: "Track" };
    var colors = { pois: "#e87722", flights: "#7c3aed", trains: "#00856a", tracks: "#c75d61" };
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

    try {
        var journeys = JSON.parse(document.getElementById("journeys-data").textContent);
        var id = new URLSearchParams(window.location.search).get("trip");
        journey = journeys.find(function (item) { return item.id === id; });
        if (!journey) {
            description.textContent = "Journey not found. Return to the overview to choose one.";
            return;
        }
    } catch (error) {
        description.textContent = "Journey data could not be loaded.";
        showStatus("Journey data could not be read.", error);
        return;
    }

    document.title = journey.title + " · My Trips";
    document.getElementById("journey-title").textContent = journey.title;
    description.textContent = (journey.start_date && journey.end_date ?
        journey.start_date.replace(/-/g, ".") + " – " + journey.end_date.replace(/-/g, ".") :
        "Dates not specified") + " · overview locations are approximate.";
    layerControls.hidden = false;

    if (journey.id === "taiwan") {
        var example = document.getElementById("journey-example");
        example.href = JSON.parse(document.getElementById("example-url").textContent);
        example.hidden = false;
    }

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
            if (!valid) invalid++;
            return valid;
        });
        total += layers[name].length;
        document.getElementById("count-" + name).textContent = layers[name].length;
    });

    note.textContent = total ? "Select a map item for its name." : "No POI, flights, trains or tracks have been added yet.";
    if (invalid) {
        showStatus(invalid + " invalid layer item(s) could not be shown. Check journey data.");
    }

    var itemList = document.getElementById("journey-items-list");
    if (total) document.getElementById("journey-items").hidden = false;
    layerNames.forEach(function (name) {
        layers[name].forEach(function (item) {
            var li = document.createElement("li");
            var button = document.createElement("button");
            button.type = "button";
            button.className = "journey-item";
            button.textContent = labels[name] + ": " + item.name;
            button.addEventListener("click", function () {
                note.textContent = labels[name] + ": " + item.name;
                if (map) map.flyTo({ center: name === "pois" ? item.coordinates : item.coordinates[0], zoom: 5 });
            });
            li.appendChild(button);
            itemList.appendChild(li);
        });
    });

    layerControls.addEventListener("change", function (event) {
        var name = event.target.dataset.layer;
        if (map && map.getLayer("journey-" + name)) {
            map.setLayoutProperty("journey-" + name, "visibility", event.target.checked ? "visible" : "none");
        }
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
                right: 20, bottom: 40, left: 20 };
        }
        return { top: 24, right: 32, bottom: 40, left: Math.min(panel.right - canvas.left + 24, canvas.width * 0.4) };
    }

    try {
        map = new window.maplibregl.Map({
            container: "journey-globe",
            style: "https://tiles.openfreemap.org/styles/positron",
            center: points[0],
            zoom: 4.5,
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
            customAttribution: "Map data © OpenStreetMap contributors · OpenFreeMap"
        }), "bottom-right");
        map.on("error", function (event) {
            showStatus("The globe is having trouble loading map data. Check your connection.", event.error);
        });
        map.on("load", function () {
            map.setProjection({ type: "globe" });
            var padding = initialPadding();
            if (points.length === 1) {
                map.jumpTo({ center: points[0], zoom: 4.5, padding: padding });
            } else {
                var bounds = new window.maplibregl.LngLatBounds();
                points.forEach(function (point) { bounds.extend(point); });
                map.fitBounds(bounds, { padding: padding, maxZoom: 5, duration: 0 });
            }
            map.addSource("journey-locations", {
                type: "geojson",
                data: { type: "FeatureCollection", features: points.map(function (point) {
                    return { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: point } };
                }) }
            });
            map.addLayer({
                id: "journey-locations", type: "circle", source: "journey-locations",
                paint: { "circle-radius": 5, "circle-color": "#0065bd", "circle-stroke-width": 1.5, "circle-stroke-color": "#fff" }
            });

            layerNames.forEach(function (name) {
                var features = layers[name].map(function (item) {
                    return {
                        type: "Feature",
                        properties: { name: item.name },
                        geometry: { type: name === "pois" ? "Point" : "LineString", coordinates: item.coordinates }
                    };
                });
                map.addSource("journey-" + name, { type: "geojson", data: { type: "FeatureCollection", features: features } });
                var visible = document.querySelector('[data-layer="' + name + '"]').checked;
                var layer = {
                    id: "journey-" + name,
                    type: name === "pois" ? "circle" : "line",
                    source: "journey-" + name,
                    layout: { visibility: visible ? "visible" : "none" },
                    paint: name === "pois" ?
                        { "circle-radius": 6, "circle-color": colors[name], "circle-stroke-width": 2, "circle-stroke-color": "#fff" } :
                        { "line-color": colors[name], "line-width": 3, "line-opacity": 0.85 }
                };
                if (name !== "pois") {
                    layer.layout["line-join"] = "round";
                    layer.layout["line-cap"] = "round";
                    if (name === "flights") layer.paint["line-dasharray"] = [2, 2];
                }
                map.addLayer(layer);
                map.on("click", "journey-" + name, function (event) {
                    note.textContent = labels[name] + ": " + event.features[0].properties.name;
                });
                map.on("mouseenter", "journey-" + name, function () { map.getCanvas().style.cursor = "pointer"; });
                map.on("mouseleave", "journey-" + name, function () { map.getCanvas().style.cursor = ""; });
            });
        });
    } catch (error) {
        showStatus("The globe could not start. Check that WebGL is enabled.", error);
    }
}());
